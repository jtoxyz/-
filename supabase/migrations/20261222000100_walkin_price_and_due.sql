-- 当日券（支払いが必要な企画）の修正
-- 1. 券種が1つだけの企画では、当日券にもその券種を付ける。
--    付けないと係の支払い画面で請求額が0円になり、受領記録も0円になる。
-- 2. 当日券の支払い期限を「当日券の利用終了時刻」にする。
--    これまでは予約と同じ「発行から30分」だったため、受け取りの列に並んでいる間に
--    自動キャンセルされ、支払い不履行として数えられるおそれがあった。
-- 引数・戻り値は変えない。

CREATE OR REPLACE FUNCTION public.create_walkin_reservation(p_event_id uuid, p_event_slot_id uuid, p_student_name text, p_student_number text, p_university_email text, p_department text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_event public.events%ROWTYPE;
  v_slot public.event_slots%ROWTYPE;
  v_reservation public.reservations%ROWTYPE;
  v_student_number text;
  v_email text;
  v_domain text;
  v_reserved_count bigint;
  v_walkin_count bigint;
  v_pre_reserved_count bigint;
  v_pre_walkin_count bigint;
  v_option_id uuid;
  v_due_at timestamptz;
BEGIN
  IF p_student_name IS NULL OR btrim(p_student_name) = '' THEN
    RAISE EXCEPTION '氏名を入力してください。';
  END IF;

  v_student_number := upper(regexp_replace(btrim(COALESCE(p_student_number, '')), '\s+', '', 'g'));
  IF v_student_number LIKE 'S%' THEN
    v_student_number := substr(v_student_number, 2);
  END IF;
  v_email := lower(btrim(COALESCE(p_university_email, '')));

  IF v_student_number !~ '^[0-9]{2}[A-Z][0-9]{3}$' THEN
    RAISE EXCEPTION '学籍番号の形式が正しくありません。';
  END IF;
  IF split_part(v_email, '@', 1) <> 's' || lower(v_student_number) THEN
    RAISE EXCEPTION 'メールアドレスが学籍番号と一致しません。';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_event_id::text || ':' || v_student_number, 0));

  SELECT * INTO v_event FROM public.events WHERE id = p_event_id;
  IF NOT FOUND OR v_event.is_public IS DISTINCT FROM true THEN
    RAISE EXCEPTION '企画が見つからないか、公開されていません。';
  END IF;
  IF v_event.is_walkin_suspended IS TRUE
     OR (v_event.auto_suspend_at IS NOT NULL AND now() >= v_event.auto_suspend_at) THEN
    RAISE EXCEPTION '現在、当日券の発行を停止しています。';
  END IF;

  v_domain := split_part(v_email, '@', 2);
  IF v_event.allowed_email_domains IS NOT NULL
     AND NOT (v_domain = ANY(SELECT lower(d) FROM unnest(v_event.allowed_email_domains) AS d)) THEN
    RAISE EXCEPTION '許可されていないメールアドレスのドメインです。';
  END IF;

  SELECT * INTO v_slot FROM public.event_slots
  WHERE id = p_event_slot_id AND event_id = p_event_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '開催枠が見つかりません。';
  END IF;
  IF NOT v_slot.is_enabled OR NOT v_slot.is_walkin_enabled THEN
    RAISE EXCEPTION 'この枠の当日券発行は現在停止しています。';
  END IF;
  IF v_slot.walkin_starts_at IS NOT NULL AND now() < v_slot.walkin_starts_at THEN
    RAISE EXCEPTION '当日券発行開始日時前です。';
  END IF;
  IF v_slot.walkin_ends_at IS NOT NULL AND now() > v_slot.walkin_ends_at THEN
    RAISE EXCEPTION '当日券発行終了日時を過ぎています。';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.reservations r
    WHERE r.event_slot_id = p_event_slot_id
      AND (r.student_number = v_student_number OR r.university_email = v_email)
      AND r.status IN ('reserved','used')
      AND r.ticket_type IN ('reservation','walkin')
  ) THEN
    RAISE EXCEPTION 'この開催枠の予約券または当日券をすでに取得しています。';
  END IF;

  SELECT count(*) INTO v_reserved_count FROM public.reservations
   WHERE event_slot_id = p_event_slot_id AND status IN ('reserved','used') AND ticket_type = 'reservation';
  SELECT count(*) INTO v_walkin_count FROM public.reservations
   WHERE event_slot_id = p_event_slot_id AND status IN ('reserved','used') AND ticket_type = 'walkin';
  SELECT count(*) INTO v_pre_reserved_count FROM public.admin_pre_registrations
   WHERE event_slot_id = p_event_slot_id AND status = 'reserved' AND ticket_type = 'reservation';
  SELECT count(*) INTO v_pre_walkin_count FROM public.admin_pre_registrations
   WHERE event_slot_id = p_event_slot_id AND status = 'reserved' AND ticket_type = 'walkin';

  IF v_walkin_count + v_pre_walkin_count >= COALESCE(v_slot.walkin_limit, v_slot.total_capacity) THEN
    RAISE EXCEPTION '当日券の発行上限に達しました。';
  END IF;
  IF v_reserved_count + v_pre_reserved_count + v_walkin_count + v_pre_walkin_count >= v_slot.total_capacity THEN
    RAISE EXCEPTION '開催枠の総参加上限に達しました。';
  END IF;

  -- 有効な券種がちょうど1つなら、その券種（料金）を当日券にも付ける
  IF (SELECT count(*) FROM public.event_ticket_options o WHERE o.event_id = p_event_id AND o.is_enabled) = 1 THEN
    SELECT o.id INTO v_option_id FROM public.event_ticket_options o WHERE o.event_id = p_event_id AND o.is_enabled;
  END IF;

  -- 支払いが必要な企画では、当日券の支払い期限を当日券の利用終了時刻にする
  -- （NULL のときはトリガーの既定＝発行から payment_deadline_minutes 分）
  IF v_event.payment_required IS TRUE THEN
    v_due_at := COALESCE(v_slot.walkin_use_ends_at, v_slot.walkin_ends_at, v_slot.ticket_use_ends_at, v_slot.ends_at);
    IF v_due_at IS NOT NULL AND v_due_at < now() THEN
      v_due_at := NULL;
    END IF;
  END IF;

  INSERT INTO public.reservations (
    event_id, event_slot_id, student_name, student_number,
    university_email, department, ticket_type, status,
    ticket_option_id, payment_due_at
  ) VALUES (
    p_event_id, p_event_slot_id, btrim(p_student_name), v_student_number,
    v_email, NULLIF(btrim(p_department), ''), 'walkin', 'reserved',
    v_option_id, v_due_at
  ) RETURNING * INTO v_reservation;

  RETURN jsonb_build_object(
    'id', v_reservation.id,
    'event_id', v_reservation.event_id,
    'event_slot_id', v_reservation.event_slot_id,
    'ticket_code', v_reservation.ticket_code,
    'public_token', v_reservation.public_token,
    'publicToken', v_reservation.public_token,
    'status', v_reservation.status,
    'created_at', v_reservation.created_at
  );
END;
$function$;

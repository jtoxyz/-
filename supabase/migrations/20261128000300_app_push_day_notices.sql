-- アプリ通知:支払いの受付時間(当日朝8:00・1時間前)と開催日の朝8:00に送る相手を選ぶ関数。
-- 二重送信は app_push_sent(kind, ref_id) で防ぐ(送る処理は Edge Function app-push)。
-- 日付・時刻の判定はすべて日本時間(Asia/Tokyo)。p_now はテスト用(本番は引数なしで呼ぶ)。
-- app_push_sent.kind の check は元のマイグレーションで名前なしの列制約として書かれたので、
-- Postgres が付けた名前 app_push_sent_kind_check を作り直し、新しい3種類を許す。
alter table public.app_push_sent drop constraint if exists app_push_sent_kind_check;
alter table public.app_push_sent add constraint app_push_sent_kind_check
  check (kind in ('new_event', 'reminder_24h', 'reminder_1h',
                  'payment_visit_morning', 'payment_visit_1h', 'event_day_morning'));

create or replace function public.app_push_due_day_notices(p_now timestamptz default now())
returns table (
  kind text, reservation_id uuid, user_id uuid, event_title text, slot_label text,
  starts_at timestamptz, ends_at timestamptz, place text
)
language sql
security definer
set search_path to 'public'
as $$
  with pay as (
    -- 支払いがまだの予約と、予約時に選んだ支払いの受付時間
    select r.id, r.user_id, e.title, es.label, v.starts_at, v.ends_at,
           nullif(btrim(v.location), '') as place
    from public.reservations r
    join public.events e on e.id = r.event_id
    left join public.event_slots es on es.id = r.event_slot_id
    join public.payment_visit_slots v on v.id = r.payment_visit_slot_id
    where r.status in ('reserved', 'pending') and r.user_id is not null
      and r.payment_status = 'pending'
  ),
  ev as (
    select r.id, r.user_id, e.title, es.label, coalesce(es.starts_at, e.starts_at) as starts_at
    from public.reservations r
    join public.events e on e.id = r.event_id
    left join public.event_slots es on es.id = r.event_slot_id
    where r.status in ('reserved', 'pending') and r.user_id is not null
  ),
  c as (
    select 'payment_visit_morning'::text as kind, pay.id, pay.user_id, pay.title, pay.label,
           pay.starts_at, pay.ends_at, pay.place
    from pay
    where pay.starts_at > p_now
      and (pay.starts_at at time zone 'Asia/Tokyo')::date = (p_now at time zone 'Asia/Tokyo')::date
      and (p_now at time zone 'Asia/Tokyo')::time >= time '08:00'
    union all
    select 'payment_visit_1h', pay.id, pay.user_id, pay.title, pay.label,
           pay.starts_at, pay.ends_at, pay.place
    from pay
    where pay.starts_at > p_now and pay.starts_at <= p_now + interval '60 minutes'
    union all
    select 'event_day_morning', ev.id, ev.user_id, ev.title, ev.label,
           ev.starts_at, null::timestamptz, null::text
    from ev
    where ev.starts_at > p_now
      and (ev.starts_at at time zone 'Asia/Tokyo')::date = (p_now at time zone 'Asia/Tokyo')::date
      and (p_now at time zone 'Asia/Tokyo')::time >= time '08:00'
  )
  select c.kind, c.id, c.user_id, c.title, c.label, c.starts_at, c.ends_at, c.place
  from c
  where not exists (select 1 from public.app_push_sent s where s.kind = c.kind and s.ref_id = c.id)
  order by c.starts_at
  limit 500;
$$;

revoke all on function public.app_push_due_day_notices(timestamptz) from public, anon, authenticated;
grant execute on function public.app_push_due_day_notices(timestamptz) to service_role;

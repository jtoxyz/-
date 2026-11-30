-- 受取を係が確認する方式（staff_use_ticket / staff_undo_ticket_use / use_ticket の制限 / 集計 / get_my_ticket）
-- 呼び出し者: a1=管理者 / a2=係A / a3=係B / a4=担当外の学生 / a5=予約者の学生
-- E1 を受取係方式にし、受取を始めた状態にする。R1・R3 は支払い済み、R2 は未払い、R6 はキャンセル。
update public.events
   set ticket_use_confirm_mode = 'staff', ticket_enabled = true, use_button_enabled = true,
       is_ticket_use_suspended = false, auto_suspend_at = null
 where id = '00000000-0000-4000-8000-0000000000e1';
update public.event_slots
   set is_ticket_use_enabled = true, ticket_use_starts_at = now() - interval '1 hour', ticket_use_ends_at = now() + interval '1 hour',
       reservation_use_starts_at = null, reservation_use_ends_at = null
 where event_id = '00000000-0000-4000-8000-0000000000e1';
update public.reservations set payment_status = 'paid', paid_at = now()
 where id in ('00000000-0000-4000-8000-0000000000b1','00000000-0000-4000-8000-0000000000b3');

-- 方式の既定値と制約
do $$ declare ok boolean := false; begin
  assert (select ticket_use_confirm_mode from public.events where id = '00000000-0000-4000-8000-0000000000e2') = 'student', '既定は student';
  begin update public.events set ticket_use_confirm_mode = 'other' where id = '00000000-0000-4000-8000-0000000000e2';
  exception when check_violation then ok := true; end;
  assert ok, '不正な方式は入らない';
end $$;

-- 匿名には公開しない
do $$ begin
  assert not has_function_privilege('anon', 'public.staff_use_ticket(uuid, text)', 'execute'), 'anon は staff_use_ticket を呼べない';
  assert not has_function_privilege('anon', 'public.staff_undo_ticket_use(uuid)', 'execute'), 'anon は staff_undo_ticket_use を呼べない';
  assert not has_function_privilege('anon', 'public.staff_get_ticket_use_summary(uuid)', 'execute'), 'anon は集計を呼べない';
  assert not has_function_privilege('authenticated', 'public.operator_name_of(uuid)', 'execute'), 'operator_name_of は内部用';
end $$;

-- 予約者本人は、係方式の企画では自分で使用済みにできない
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a5","role":"authenticated"}',true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  begin perform public.use_my_ticket('00000000-0000-4000-8000-0000000000b1');
  exception when others then ok := sqlerrm like '%受取の係%'; end;
  assert ok, '係方式では本人の use_my_ticket は拒否される';
  assert (select ticket_use_confirm_mode from public.get_my_ticket('00000000-0000-4000-8000-0000000000b1')) = 'staff', 'get_my_ticket が方式を返す';
end $$;
reset role;

-- 担当外の学生は係の受取を呼べない
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a4","role":"authenticated"}',true);
set local role authenticated;
do $$ declare ok boolean := false; begin
  begin perform public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'f0000001-0000-4000-8000-000000000000');
  exception when others then ok := sqlerrm like '%権限%'; end;
  assert ok, '担当外は受け付けられない';
  ok := false;
  begin perform public.staff_use_ticket(null, 'f0000001-0000-4000-8000-000000000000');
  exception when others then ok := sqlerrm like '%権限%'; end;
  assert ok, '企画指定なしでも担当外は受け付けられない';
end $$;
reset role;

-- 係A：読み取りの各結果
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated"}',true);
set local role authenticated;
do $$ declare j jsonb; ok boolean; begin
  j := public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'https://example.com/staff?u=F0000001-0000-4000-8000-000000000000');
  assert j->>'status' = 'used_now', 'URL・大文字でも読めて使用済みになる: ' || j::text;
  assert j->>'student_name' = '学生5' and j->>'student_number' = 's99z005' and j->>'ticket_option_label' = 'O1', '氏名・学籍番号・券種を返す';

  j := public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'f0000001-0000-4000-8000-000000000000');
  assert j->>'status' = 'already_used' and (j->>'used_by_me')::boolean and j->>'used_by_name' = '係A', '2回目は使用済み（自分）: ' || j::text;

  j := public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'f0000002-0000-4000-8000-000000000000');
  assert j->>'status' = 'unpaid', '未払いは渡さない';
  j := public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'f0000006-0000-4000-8000-000000000000');
  assert j->>'status' = 'cancelled', 'キャンセルは渡さない';
  j := public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'f0000004-0000-4000-8000-000000000000');
  assert j->>'status' = 'other_event', '別企画の予約';
  j := public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'f0000005-0000-4000-8000-000000000000');
  assert j->>'status' = 'not_found', '担当外の企画の予約は見つからない扱い';
  j := public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'hello');
  assert j->>'status' = 'not_found', 'QRでない文字列';

  ok := false;
  begin perform public.staff_use_ticket('00000000-0000-4000-8000-0000000000e2', 'f0000004-0000-4000-8000-000000000000');
  exception when others then ok := sqlerrm like '%自分で使用する方式%'; end;
  assert ok, 'student 方式の企画では受け付けない';

  j := public.staff_get_ticket_use_summary('00000000-0000-4000-8000-0000000000e1');
  assert (j->>'used_count')::int = 1 and (j->>'used_today_by_me')::int = 1 and jsonb_array_length(j->'recent') = 1, '集計: ' || j::text;
end $$;
reset role;

-- 係B：係Aの分は取り消せず、一覧にも出ない。係Bが読むと「係Aさんが受付済み」
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a3","role":"authenticated"}',true);
set local role authenticated;
do $$ declare j jsonb; ok boolean := false; begin
  j := public.staff_use_ticket(null, 'f0000001-0000-4000-8000-000000000000');
  assert j->>'status' = 'already_used' and not (j->>'used_by_me')::boolean and j->>'used_by_name' = '係A', '他の係が受付済み';
  begin perform public.staff_undo_ticket_use('00000000-0000-4000-8000-0000000000b1');
  exception when others then ok := sqlerrm like '%自分が今日%'; end;
  assert ok, '他の係の分は取り消せない';
  j := public.staff_get_ticket_use_summary('00000000-0000-4000-8000-0000000000e1');
  assert jsonb_array_length(j->'recent') = 0 and (j->>'used_count')::int = 1, '係Bの一覧は自分の分だけ';
end $$;
reset role;

-- 係A：取り消すと未使用に戻り、もう一度読める
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated"}',true);
set local role authenticated;
do $$ declare j jsonb; ok boolean := false; begin
  j := public.staff_undo_ticket_use('00000000-0000-4000-8000-0000000000b1');
  assert j->>'reservation_id' = '00000000-0000-4000-8000-0000000000b1', '取消の戻り値';
  begin perform public.staff_undo_ticket_use('00000000-0000-4000-8000-0000000000b1');
  exception when others then ok := sqlerrm like '%使用済みではありません%'; end;
  assert ok, '未使用は取り消せない';
end $$;
reset role;
do $$ begin
  assert (select status from public.reservations where id = '00000000-0000-4000-8000-0000000000b1') = 'reserved', '取消で未使用に戻る';
  assert (select used_by from public.reservations where id = '00000000-0000-4000-8000-0000000000b1') is null, '取消で used_by も消える';
end $$;

-- 時間前・停止中
update public.event_slots set ticket_use_starts_at = now() + interval '1 hour'
 where id = '00000000-0000-4000-8000-0000000000d1';
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated"}',true);
set local role authenticated;
do $$ declare j jsonb; begin
  j := public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'f0000003-0000-4000-8000-000000000000');
  assert j->>'status' = 'not_yet', '受取時間前: ' || j::text;
end $$;
reset role;
update public.event_slots set ticket_use_starts_at = now() - interval '1 hour'
 where id = '00000000-0000-4000-8000-0000000000d1';
update public.events set is_ticket_use_suspended = true where id = '00000000-0000-4000-8000-0000000000e1';
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a2","role":"authenticated"}',true);
set local role authenticated;
do $$ declare j jsonb; begin
  j := public.staff_use_ticket('00000000-0000-4000-8000-0000000000e1', 'f0000003-0000-4000-8000-000000000000');
  assert j->>'status' = 'not_ready', '停止中: ' || j::text;
end $$;
reset role;
update public.events set is_ticket_use_suspended = false where id = '00000000-0000-4000-8000-0000000000e1';

-- student 方式に戻すと、本人のボタンがまた使える（当日の予備）
update public.events set ticket_use_confirm_mode = 'student' where id = '00000000-0000-4000-8000-0000000000e1';
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a5","role":"authenticated"}',true);
set local role authenticated;
do $$ declare j jsonb; begin
  j := public.use_my_ticket('00000000-0000-4000-8000-0000000000b1');
  assert j->>'status' = 'used', 'student 方式では本人が使用済みにできる';
end $$;
reset role;
update public.events set ticket_use_confirm_mode = 'staff' where id = '00000000-0000-4000-8000-0000000000e1';

-- 本人が押した分を係が読むと「本人が使用済み」
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}',true);
set local role authenticated;
do $$ declare j jsonb; ok boolean := false; begin
  j := public.staff_use_ticket(null, 'f0000001-0000-4000-8000-000000000000');
  assert j->>'status' = 'already_used' and (j->>'used_by_self')::boolean and j->>'used_by_name' is null, '本人が使用済み: ' || j::text;
  -- 管理者は他人の分も取り消せる
  j := public.staff_undo_ticket_use('00000000-0000-4000-8000-0000000000b1');
  assert j->>'reservation_id' is not null, '管理者は取り消せる';
end $$;
reset role;

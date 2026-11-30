-- 支払いの確認は、今後「受付の係が予約者のQRを読む」方式を標準にする。
-- 新しい企画の既定値を staff にし、既存の支払いあり企画（未払いの予約が残っていないもの）も staff に揃える。
-- 学生がQRを読む方式（student_scan）は、企画の編集画面から選べば今まで通り使える。
alter table public.events alter column payment_confirm_mode set default 'staff';

update public.events e
   set payment_confirm_mode = 'staff', updated_at = now()
 where e.payment_required
   and e.payment_confirm_mode = 'student_scan'
   and not exists (
     select 1 from public.reservations r
      where r.event_id = e.id and r.status = 'reserved' and r.payment_status = 'pending'
   );

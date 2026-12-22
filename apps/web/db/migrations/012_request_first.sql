-- v7.2 request first, pay after yes. A request is a booking row with no payment_info yet: the founder asks,
-- the creator accepts (with a date and a payout wallet) or counters once or declines, and only after a yes
-- does the founder pay into the v7.1 escrow. Additive: old columns stay (go_code, clicks, change,
-- change_used, reauth, stale_payment_info and kit.go_clicks are left unused).

-- The v7.1 states pending, abandoned and change_requested are gone. Prod has none (checked 2026-12-21).
do $$ begin
  if exists (select 1 from kit.bookings where state in ('pending', 'abandoned', 'change_requested')) then
    raise exception 'v7.2 needs no v7.1 rows in old states';
  end if;
end $$;

-- Drop the state check whatever name it was generated with, then add it back with the v7.2 states.
do $$
declare c record;
begin
  for c in
    select con.conname from pg_constraint con
    where con.conrelid = 'kit.bookings'::regclass and con.contype = 'c' and pg_get_constraintdef(con.oid) like '%state%pending%'
  loop
    execute format('alter table kit.bookings drop constraint %I', c.conname);
  end loop;
end $$;
alter table kit.bookings drop constraint if exists bookings_state_check;
alter table kit.bookings add constraint bookings_state_check check (state in (
  'requested', 'countered', 'accepted', 'funded', 'live', 'flagged', 'released',
  'declined', 'expired', 'lapsed', 'cancelled', 'missed', 'refunded'));
alter table kit.bookings alter column state set default 'requested';
-- The salt is made at pay time, with the PaymentInfo.
alter table kit.bookings alter column salt drop not null;

-- The founder's preferred post date and the must-have tag (link, the must-have link, already exists).
alter table kit.bookings add column if not exists preferred_at timestamptz;
alter table kit.bookings add column if not exists must_tag text;
-- The creator's one counter: {priceCents, dueAt, note, at, answer}.
alter table kit.bookings add column if not exists counter jsonb;
-- The payout wallet fixed at the yes; the PaymentInfo receiver, never read again from creators.payout_address.
alter table kit.bookings add column if not exists receiver text;
alter table kit.bookings add column if not exists payment_built_at timestamptz;
alter table kit.bookings add column if not exists flag_reason text
  check (flag_reason in ('deleted', 'missing_must_have', 'wrong_account', 'broke_must_have'));
-- The payout re-read of a live post (present captures, gone twice refunds).
alter table kit.bookings add column if not exists post_rechecked_at timestamptz;
alter table kit.bookings add column if not exists post_gone_at timestamptz;

-- v8.0 calls: a founder pays for a 15 minute video call with a person. Same booking, same escrow, format 'call'.
-- Additive and idempotent. 'call' is never in creators.formats_on: call_on is the switch.

-- The person who takes calls. call_price is whole dollars; call_link is private (its owner, and a founder who paid).
alter table kit.creators add column if not exists call_price int;
alter table kit.creators add column if not exists call_on boolean not null default false;
alter table kit.creators add column if not exists call_roles text[];
alter table kit.creators add column if not exists call_for text[];
alter table kit.creators add column if not exists call_not_for text[];
alter table kit.creators add column if not exists call_link text;
alter table kit.creators drop constraint if exists creators_call_price_check;
alter table kit.creators add constraint creators_call_price_check check (call_price between 50 and 100000);
alter table kit.creators drop constraint if exists creators_call_on_check;
alter table kit.creators add constraint creators_call_on_check check (not call_on or call_price is not null);
alter table kit.creators drop constraint if exists creators_call_roles_check;
alter table kit.creators add constraint creators_call_roles_check check (
  cardinality(call_roles) between 1 and 2
  and call_roles <@ '{founder,operator,investor,engineer,designer,marketer,creator}'::text[]);
alter table kit.creators drop constraint if exists creators_call_for_check;
alter table kit.creators add constraint creators_call_for_check check (
  cardinality(call_for) >= 1 and call_for <@ '{pitch,feedback,advice,hiring,partnerships}'::text[]);
alter table kit.creators drop constraint if exists creators_call_not_for_check;
alter table kit.creators add constraint creators_call_not_for_check check (
  call_not_for <@ '{fundraising,jobs,agency,tokens,intros}'::text[]);

-- The booking. due_at is the last moment to pick a time (paid + 14 days), flag_by the payout (call_at + 15 min + 24h).
alter table kit.bookings add column if not exists call_topic text;
alter table kit.bookings add column if not exists call_at timestamptz;
-- The founder may call it off until then: 24h before a time they picked, or the start of a time the other person picked.
alter table kit.bookings add column if not exists call_off_by timestamptz;
-- {by, reason, note, at, answerBy, answer, answeredAt, answerNote}: a report or a claim, and the other side's answer.
alter table kit.bookings add column if not exists call_report jsonb;
-- The founder entered or agreed to call_at. Without it silence never pays: the owner decides.
alter table kit.bookings add column if not exists call_agreed boolean not null default false;
-- {to, why, by, at, dueAt}: a refund or payout that is decided, committed before anything is sent to the chain, and how
-- often moving the money failed since.
alter table kit.bookings add column if not exists call_decision jsonb;
-- Until when the founder may correct the first time they entered, once.
alter table kit.bookings add column if not exists call_fix_by timestamptz;
-- Every time entered for the call that has not passed, moved ones too (ISO strings): a late cancel waits for them.
alter table kit.bookings add column if not exists call_times jsonb;
-- How often each side moved the call: {creator, founder}. The first time and the founder's correction of it are not moves.
alter table kit.bookings add column if not exists call_moves jsonb;
-- When a dispute became the owner's to decide: 7 days, then a refund. And {creator, founder: {note, at}}, one more note
-- from each side meanwhile.
alter table kit.bookings add column if not exists call_owner_since timestamptz;
alter table kit.bookings add column if not exists call_notes jsonb;
alter table kit.bookings add column if not exists call_tries int not null default 0;
alter table kit.bookings add column if not exists call_retry_at timestamptz;

-- The format check gains 'call', whatever name it has.
do $$
declare c record;
begin
  for c in
    select con.conname from pg_constraint con
    where con.conrelid = 'kit.bookings'::regclass and con.contype = 'c' and pg_get_constraintdef(con.oid) like '%format%podcast%'
  loop
    execute format('alter table kit.bookings drop constraint %I', c.conname);
  end loop;
end $$;
alter table kit.bookings add constraint bookings_format_check check (format in ('post', 'video', 'podcast', 'reply', 'quote', 'call'));

-- The flag reasons gain the four a call has (012 left the check unnamed).
do $$
declare c record;
begin
  for c in
    select con.conname from pg_constraint con
    where con.conrelid = 'kit.bookings'::regclass and con.contype = 'c' and pg_get_constraintdef(con.oid) like '%flag_reason%'
  loop
    execute format('alter table kit.bookings drop constraint %I', c.conname);
  end loop;
end $$;
alter table kit.bookings add constraint bookings_flag_reason_check check (flag_reason in (
  'deleted', 'missing_must_have', 'wrong_account', 'broke_must_have', 'no_show', 'other', 'had_call', 'time_not_agreed'));

-- A call has a topic, a short brief, and is never the free first booking. Nothing else has a topic.
alter table kit.bookings drop constraint if exists bookings_call_check;
alter table kit.bookings add constraint bookings_call_check check (case when format = 'call' then
  call_topic is not null and call_topic in ('pitch', 'feedback', 'advice', 'hiring', 'partnerships')
  and char_length(brief) <= 280 and not fee_waived
  else call_topic is null end);

-- What founders typed in the box on /people, and an email if they left one.
create table if not exists kit.call_wants (
  id bigserial primary key,
  wants text not null check (char_length(wants) <= 140),
  email text,
  x_user_id text,
  at timestamptz not null default now()
);

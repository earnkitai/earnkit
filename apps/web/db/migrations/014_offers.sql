-- v7.3 Task 2: offers to people not on EarnKit. A request to a creator who isn't live is marked at request
-- time (7 days to reply, the 5-offer cap); it never changes when the creator goes live.
alter table kit.bookings add column if not exists unclaimed boolean not null default false;
create index if not exists bookings_unclaimed_open_idx on kit.bookings (chain_id, founder_id) where unclaimed and state in ('requested','countered','accepted');
-- A creators row an offer made (never signed in). Only such a row may lose its handle to another offer; sign-in clears it.
alter table kit.creators add column if not exists placeholder boolean not null default false;

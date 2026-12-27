-- v8.0 calls, Task 3: a call's emails say when money moves, so a failed one is tried again for a day (posts: once).
-- email_tried_at is when the last try started, so two sweeps never send the same row at the same time.
alter table kit.notifications add column if not exists email_tried_at timestamptz;
create index if not exists notifications_booking_idx on kit.notifications (booking_code);
-- email_to is the address a call's email went to or is going to (as it is counted: addressKey in lib/notify), set when it takes its place in that
-- address's daily limit and cleared when nothing went out. The account's address can change; what was sent to the old one can't.
alter table kit.notifications add column if not exists email_to text;
create index if not exists notifications_email_to_idx on kit.notifications (email_to, email_tried_at) where email_to is not null;
-- email_after: a changed time waits a few minutes, so that only the latest one is emailed.
alter table kit.notifications add column if not exists email_after timestamptz;

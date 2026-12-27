-- v8.0 calls, Task 3: a call's emails say when money moves, so a failed one is tried again for a day (posts: once).
-- email_tried_at is when the last try started, so two sweeps never send the same row at the same time.
alter table kit.notifications add column if not exists email_tried_at timestamptz;
create index if not exists notifications_booking_idx on kit.notifications (booking_code);

-- v7.1 Task 9: notifications. One row per person per event: the bell reads these rows, and the email (if any)
-- is tracked on the same row. email_error: 'no key' (RESEND_API_KEY unset), 'off' (booking emails turned off),
-- 'no email' (no address), 'bell only' (an owner's bell copy; the owner's one email is the '~owner' row), or
-- 'failed: <status>' (retried once by the daily sweep, email_tries counts sends). dedupe_key makes each event
-- notify a person once (for example '<code>:booked', '<code>:reminder:<deadline>', '<code>:owner_alert').
-- email holds the rendered message ({subject, html, text}) for that retry; the address is read at send time.
create table if not exists kit.notifications (
  id bigserial primary key,
  user_x_id text not null,
  kind text not null,
  booking_code text not null,
  title text not null,
  body text not null,
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  emailed_at timestamptz,
  email_error text,
  email_tries int not null default 0,
  dedupe_key text,
  email jsonb
);
create index if not exists notifications_user_idx on kit.notifications (user_x_id, id desc);
create unique index if not exists notifications_dedupe_uniq on kit.notifications (user_x_id, dedupe_key) where dedupe_key is not null;

-- "Turn off booking emails" (the footer link and List-Unsubscribe). The bell keeps every item either way.
alter table kit.creators add column if not exists email_bookings boolean not null default true;

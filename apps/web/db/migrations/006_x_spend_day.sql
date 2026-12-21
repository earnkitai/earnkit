-- Public X spend per UTC day. Public lookups get a daily slice of their monthly share
-- (cap * 0.7 / days in the month), so one busy day can't use up the month.
create table if not exists kit.x_spend_day (
  day date primary key,
  usd numeric(10,4) not null default 0
);

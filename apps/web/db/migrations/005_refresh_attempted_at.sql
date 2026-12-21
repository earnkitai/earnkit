-- When the creator last pressed "Refresh my numbers" (success or not). Claimed atomically, so a
-- refresh is at most once per 24h even with parallel presses. x_profiles.fetched_at stays "data age".
alter table kit.creators add column if not exists refresh_attempted_at timestamptz;

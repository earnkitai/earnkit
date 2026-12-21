-- Real audience line: the 90th percentile of impressions over the posts the lookup already read (no extra X calls).
-- Old rows stay null (the line shows nothing) until their next refresh.
alter table kit.x_profiles add column if not exists reach_p90 int;

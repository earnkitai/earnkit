-- The handle as X writes it (Maya_Builds), for display. handle_lc stays the match key.
alter table kit.x_profiles add column if not exists handle text;

-- v7.2 Task 2: who may request a creator, what they will not do, which formats are on, and what X said at sign-in.
alter table kit.creators add column if not exists request_rule text not null default 'anyone';
alter table kit.creators drop constraint if exists creators_request_rule_check;
alter table kit.creators add constraint creators_request_rule_check check (request_rule in ('anyone','verified','min_followers'));
alter table kit.creators add column if not exists request_min_followers int;
alter table kit.creators drop constraint if exists creators_request_min_followers_check;
alter table kit.creators add constraint creators_request_min_followers_check check (request_min_followers between 1 and 10000000);
alter table kit.creators add column if not exists wont_do text;
alter table kit.creators drop constraint if exists creators_wont_do_check;
alter table kit.creators add constraint creators_wont_do_check check (char_length(wont_do) <= 280);
alter table kit.creators add column if not exists formats_on text[] not null default '{post,video}';
alter table kit.creators add column if not exists x_followers int;
alter table kit.creators add column if not exists x_verified boolean;
alter table kit.creators add column if not exists x_seen_at timestamptz;

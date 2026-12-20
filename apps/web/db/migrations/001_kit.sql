create schema if not exists kit;

create table if not exists kit.creators (
  id bigserial primary key,
  x_user_id text unique not null,
  handle text not null,
  handle_lc text unique not null,
  name text,
  avatar_url text,
  bio text,
  topics text[] not null default '{}',
  price_post int,
  price_video int,
  price_podcast int,
  payout_address text,
  email text,
  live boolean not null default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists kit.x_profiles (
  x_user_id text primary key,
  handle_lc text not null,
  name text,
  avatar_url text,
  bio text,
  followers int,
  protected boolean,
  typical_reach int,
  engagement numeric(6,4),
  posts_counted int,
  topics text[],
  fetched_at timestamptz not null
);
create index if not exists x_profiles_handle_lc_idx on kit.x_profiles (handle_lc);

create table if not exists kit.x_spend (
  month text primary key,
  usd numeric(10,4) not null default 0
);

create table if not exists kit.events (
  id bigserial primary key,
  name text not null,
  props jsonb,
  at timestamptz default now()
);

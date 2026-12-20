create table if not exists kit.x_misses (
  handle_lc text primary key,
  kind text not null,
  at timestamptz not null default now()
);

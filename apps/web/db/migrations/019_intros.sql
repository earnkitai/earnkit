-- v8.1 intros: what a founder builds, who they would love to meet and what they need now. The keys are in lib/intro-terms.ts;
-- builds and needs share one list, so one founder's need can be matched with what another builds.
create table if not exists kit.intro_requests (
  id bigserial primary key,
  meets text[] not null check (cardinality(meets) between 1 and 3),
  builds text not null,
  needs text[] not null default '{}' check (cardinality(needs) <= 3),
  other jsonb not null default '{}', -- their own words where they picked other: meets, builds, needs
  site text not null check (char_length(site) <= 200),
  email text not null check (char_length(email) <= 254),
  via text not null default 'web' check (via in ('web', 'agent')),
  x_user_id text,
  at timestamptz not null default now()
);
create index if not exists intro_requests_at_idx on kit.intro_requests (at desc);
create index if not exists intro_requests_needs_idx on kit.intro_requests using gin (needs);

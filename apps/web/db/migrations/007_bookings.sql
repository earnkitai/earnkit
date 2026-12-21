-- Edited in place before release (v7.1 review rounds); it has never run on a real database.
-- v7.1 bookings: a founder pays for a creator's format through the Commerce Payments escrow on Base.
-- Money is in whole cents. payment_info holds the escrow PaymentInfo with bigints as decimal strings.
create table if not exists kit.bookings (
  id bigserial primary key,
  -- The chain the booking pays on (8453 Base, 84532 Base Sepolia). Every read filters by the running chain
  -- (chainConfig().chainId), so Sepolia bookings never reach a mainnet sweep, list or free-first check.
  chain_id int not null,
  code text unique not null,
  creator_id bigint not null references kit.creators(id),
  founder_id bigint not null references kit.creators(id),
  format text not null check (format in ('post', 'video', 'podcast')),
  brief text not null,
  link text,
  go_code text unique,
  price_cents int not null check (price_cents > 0),
  fee_cents int not null check (fee_cents >= 0),
  total_cents int not null check (total_cents = price_cents + fee_cents),
  -- The founder's first booking to reach funded has no fee (decided at creation; the escrow fee bps is 0 too).
  fee_waived boolean not null default false,
  state text not null default 'pending' check (state in (
    'pending', 'funded', 'change_requested', 'accepted', 'live', 'flagged', 'released',
    'declined', 'expired', 'cancelled', 'missed', 'refunded', 'abandoned')),
  funded_at timestamptz,
  reply_by timestamptz,
  due_at timestamptz,
  accepted_at timestamptz,
  live_at timestamptz,
  flag_by timestamptz,
  released_at timestamptz,
  closed_at timestamptz,
  live_url text,
  post_id text,
  -- The post as the check read it (text and time), for the founder's post card. Never an X embed.
  post_text text,
  posted_at timestamptz,
  -- Post checks run for this booking (each may read X once); the paste action refuses after 30.
  post_checks int not null default 0,
  -- A pasted link that could not be checked then (X unreachable, the spend cap, or no X credentials). The
  -- daily sweep checks it. Submitted before due_at, it holds the missed clock. post_reject_reason: why X
  -- refused the last one (the creator sees it; a refusal after due_at gives 24h from then).
  post_submitted_url text,
  post_submitted_at timestamptz,
  post_reject_reason text,
  -- The due date before the one rejection grace moved it (null: unused). The grace is given once and never
  -- moves due_at past this + 24h.
  due_before_grace timestamptz,
  payer text,
  payment_info jsonb,
  salt text not null,
  auth_tx text,
  capture_tx text,
  void_tx text,
  -- The transition waiting on an escrow write: {op, effect, to, kind, patch, data, attempts}.
  -- pending_nonce is its tx in kit.operator_txs (008); null for a hash-less retry (nothing was signed).
  pending_tx jsonb,
  pending_nonce bigint,
  -- A higher approved price: the new PaymentInfo the founder signs ({paymentInfo, createdAt, price/fee/total}).
  -- It becomes payment_info only once its authorization is on chain.
  reauth jsonb,
  -- An authorization this booking holds but will never capture (the one a higher price replaced, or a
  -- re-authorization that landed too late). Voided through the outbox; cleared once nothing is capturable.
  stale_payment_info jsonb,
  change jsonb,
  change_used boolean not null default false,
  decline_reason text,
  flag_note text,
  impressions int,
  impressions_d7 int,
  clicks int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (creator_id <> founder_id)
);
create index if not exists bookings_state_idx on kit.bookings (chain_id, state);
create index if not exists bookings_creator_idx on kit.bookings (chain_id, creator_id);
create index if not exists bookings_founder_idx on kit.bookings (chain_id, founder_id);
-- One post pays out one booking per chain: two pastes of the same post can't both go live.
create unique index if not exists bookings_post_id_uniq on kit.bookings (chain_id, post_id) where post_id is not null;

-- Every transition, plus effect_failed and escrow_expired, for the record and for retries.
create table if not exists kit.booking_events (
  id bigserial primary key,
  booking_id bigint not null references kit.bookings(id) on delete cascade,
  kind text not null,
  at timestamptz not null default now(),
  data jsonb
);
create index if not exists booking_events_booking_idx on kit.booking_events (booking_id, id);

-- Unique clicks on earnkit.com/go/<code> per UTC day. ip_hash is sha256(ip + secret), never the raw IP.
create table if not exists kit.go_clicks (
  go_code text not null,
  day date not null,
  ip_hash text not null,
  primary key (go_code, day, ip_hash)
);

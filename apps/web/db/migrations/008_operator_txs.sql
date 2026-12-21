-- v7.1 operator transaction outbox. Every escrow write the operator key sends is signed, recorded here
-- (hash and raw) and committed BEFORE it is broadcast, so a write that fails after broadcast is never
-- lost. Nonces are allocated only here, one at a time (advisory lock), and never reused.
-- Nonces are per chain: the key is (chain_id, nonce), and every query filters by the running chain, so
-- Sepolia rows never move a mainnet nonce (8453 Base, 84532 Base Sepolia).
-- status: signed (recorded, broadcast not yet confirmed), sent (the node took it), landed, reverted,
-- needs_owner (stopped: fee cap, 3 replacements, a replacement that could not be sent, or the slot used
-- with no receipt; nothing more is sent and the booking waits), dropped (set by the owner after checking
-- a needs_owner row: nothing of ours landed, so the booking may run again from chain state).
-- No foreign key to kit.bookings on purpose: rows are written on a separate connection while the booking
-- row is locked FOR UPDATE, and a key check would wait on that lock.
create table if not exists kit.operator_txs (
  chain_id int not null,
  nonce bigint not null,
  booking_id bigint not null,
  op text not null check (op in ('authorize', 'capture', 'void')),
  -- The exact contract call: {fn, args}, bigints as {"$n": "<decimal>"}. Same call for every replacement.
  call jsonb not null,
  -- Every hash signed for this nonce: the original first, then replacements. Any of them may land.
  hashes text[] not null,
  raw_last text not null,
  max_fee numeric not null,
  prio_fee numeric not null,
  gas numeric not null,
  replacements int not null default 0,
  status text not null default 'signed' check (status in ('signed', 'sent', 'landed', 'reverted', 'dropped', 'needs_owner')),
  -- Why a row needs the owner: dropped, fee_cap, max_replacements, replace_failed.
  note text,
  -- The booking transition this write completes (Task 6a): {effect, to, kind, patch, data}, as pending_tx
  -- holds it. Kept here so a landed write can still be completed from chain state if the booking lost its
  -- own pending_tx (store.ts reconcileLanded). Null for rows written before it existed.
  intent jsonb,
  -- Failed broadcasts of the latest replacement (raw_last). A transient failure is retried on the next
  -- reads, at most 3 times, then needs_owner; reset once the node takes it.
  broadcast_fails int not null default 0,
  landed_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz not null,
  primary key (chain_id, nonce)
);
create index if not exists operator_txs_booking_idx on kit.operator_txs (chain_id, booking_id, nonce);
create index if not exists operator_txs_open_idx on kit.operator_txs (chain_id, status) where status in ('signed', 'sent', 'needs_owner');

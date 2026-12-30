-- v8.1 intros: a founder says who they would love to meet, EarnKit asks that person first, and introduces the two once the
-- founder has paid. The keys (kind, meets, builds, needs, team, timing) are in lib/intro-terms.ts. Additive and idempotent.

-- One row per X account, and one per confirmed address: whoever holds an address is one person. Someone without an X account
-- first has a row for each form they sent, until one is confirmed.
-- email is only ever an address its owner confirmed, by typing the code sent to it where the form was sent: without one nobody is
-- matched or written to. pending_email is what was typed and waits for that. code_nonce makes its code (codeFor in
-- lib/intros/people.ts; the code itself is stored nowhere): null when there is none, or it was used.
create table if not exists kit.intro_people (
  id bigserial primary key,
  x_user_id text unique,
  name text not null check (char_length(name) between 1 and 60),
  photo_url text,
  handle text,
  kind text not null check (kind in ('founders', 'crypto', 'developers', 'ai', 'marketing', 'shops', 'other')),
  meets text[] not null check (cardinality(meets) between 1 and 3
    and meets <@ '{founders,crypto,developers,ai,marketing,shops,other}'::text[]),
  builds text not null check (builds in ('devtools', 'ai', 'security', 'finance', 'growth', 'hiring', 'design', 'other')),
  needs text[] not null default '{}' check (cardinality(needs) <= 3
    and needs <@ '{devtools,ai,security,finance,growth,hiring,design,other}'::text[]),
  other jsonb not null default '{}' check (jsonb_typeof(other) = 'object' and char_length(other::text) <= 2000), -- their own words where they picked other: kind, meets, builds, needs
  site text not null check (char_length(site) between 1 and 200),
  -- One line that completes "[Name] makes ...". makes is what they confirmed. makes_draft is what we wrote from their website (lib/intros/makes.ts),
  -- shown to them alone. makes_at: when we last tried this website. Another website clears all three.
  makes text check (char_length(makes) between 1 and 120),
  makes_draft text check (char_length(makes_draft) between 1 and 120),
  makes_at timestamptz,
  email text check (char_length(email) between 3 and 254),
  pending_email text check (char_length(pending_email) between 3 and 254),
  code_nonce text check (char_length(code_nonce) <= 40),
  code_at timestamptz,
  code_tries int not null default 0 check (code_tries between 0 and 5),
  approved text, -- what the owner last let others see of them, as lookOf in lib/intros/people.ts writes it: the person sees this, whatever changed since
  look_again boolean not null default false, -- the owner has to look again, also when it is all back as it was approved
  turned_away_at timestamptz, -- the owner wants no new intros for them (turnAway in lib/intros/match.ts); they are not told
  shown boolean not null default false, -- they want to be on the home page; they are once the owner said yes to how they look there
  front_look text, -- the look on the home page the owner last decided about, as lib/intros/shown.ts writes it, and what they said:
  front_ok boolean not null default false,
  logo bytea check (octet_length(logo) <= 262144),
  logo_type text check (char_length(logo_type) <= 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (email is not null or pending_email is not null),
  check (code_nonce is null or (pending_email is not null and code_at is not null)),
  check (not shown or email is not null or x_user_id is not null)
);
create unique index if not exists intro_people_email_idx on kit.intro_people (lower(email));
create index if not exists intro_people_waiting_idx on kit.intro_people (lower(pending_email)) where x_user_id is null and email is null;
create index if not exists intro_people_waiting_since_idx on kit.intro_people (created_at) where x_user_id is null and email is null;

-- What belongs to an address, whoever typed it: "Stop these emails", and when we last mailed it a code (three a day at most).
-- address: a hash of it in lowercase (addressKey in lib/intros/links.ts).
create table if not exists kit.intro_addresses (
  address text primary key check (char_length(address) = 22),
  stopped_at timestamptz,
  confirms timestamptz[] not null default '{}' check (cardinality(confirms) <= 3)
);

-- Every time we asked the model, for the limits of a day (lib/intros/ai.ts). Not what about.
create table if not exists kit.intro_ai (
  id bigserial primary key,
  what text not null check (what in ('makes', 'suggest')),
  at timestamptz not null,
  person_id bigint references kit.intro_people (id) on delete set null, -- makes: whose, whatever website they have by now
  done boolean not null default false -- suggest: it answered, so who joined or changed until then has been looked at
);
create index if not exists intro_ai_idx on kit.intro_ai (what, at);
create index if not exists intro_ai_person_idx on kit.intro_ai (person_id);

-- One pair, once, whichever of the two is the founder. The states and who moves them are in lib/intros/intro.ts.
create table if not exists kit.intros (
  id bigserial primary key,
  code text not null unique check (code ~ '^[a-z2-7]{10}$'),
  founder_id bigint not null references kit.intro_people (id),
  person_id bigint not null references kit.intro_people (id),
  by_hand boolean not null default false,
  state text not null default 'found' check (state in (
    'found', 'asked', 'yes', 'paid', 'introduced', 'met', 'dropped', 'no', 'expired', 'passed', 'refund_asked', 'refunding', 'refunded')),
  -- What the person said they need and the founder builds. Null when the owner paired two and the person never said so.
  need text check (need in ('devtools', 'ai', 'security', 'finance', 'growth', 'hiring', 'design', 'other')),
  -- What the person was, and said, at their yes: what the founder decides on does not change afterwards.
  kind text check (kind in ('founders', 'crypto', 'developers', 'ai', 'marketing', 'shops', 'other')),
  team text check (team in ('solo', 'small', 'medium', 'large')),
  timing text check (timing in ('month', 'soon', 'looking')),
  price_cents int not null check (price_cents > 0),
  booking_link text check (char_length(booking_link) <= 300),
  checkout_id text unique check (char_length(checkout_id) <= 255), -- on a yes: an open Stripe page, until it is settled (cleared)
  checkout_key text check (char_length(checkout_key) <= 60), -- the idempotency key of the page being made; none once it is saved
  payment_id text unique check (char_length(payment_id) <= 255),
  -- Who paid, however their row changes later: a hash of the founder's address, and Stripe's fingerprint of the card.
  founder_address text check (char_length(founder_address) = 22),
  card_fingerprint text check (char_length(card_fingerprint) <= 255),
  refund_id text unique check (char_length(refund_id) <= 255), -- once Stripe has accepted it, on its way or arrived
  refund_why text check (refund_why in ('not_right', 'not_met', 'stopped', 'late')),
  found_at timestamptz not null default now(),
  asked_at timestamptz,
  answered_at timestamptz,
  paid_at timestamptz,
  introduced_at timestamptz,
  met_at timestamptz,
  ended_at timestamptz, -- dropped, expired or passed
  refund_asked_at timestamptz,
  -- Whose word a refund that was asked for waits for: the person's (whether they met) or the owner's.
  refund_by text check (refund_by in ('person', 'owner')),
  person_asked_at timestamptz, -- when the person was asked whether they met
  person_says text check (person_says in ('met', 'not_met')),
  refunding_at timestamptz,
  refunded_at timestamptz,
  refund_checked_at timestamptz, -- when we last looked whether a refund that had arrived failed after all (checkRefunds in lib/intros/pay.ts)
  -- What only the owner can solve about this payment, and since when; null once it is solved (OwnerWhy in lib/intros/base.ts).
  owner_why text check (owner_why in ('page_unknown', 'page_other', 'page_stuck', 'unreadable', 'refused', 'failed', 'disputed', 'balance')),
  owner_since timestamptz,
  -- The problem the owner closed as solved outside Stripe (settleByHand).
  by_hand_why text,
  by_hand_at timestamptz,
  check ((owner_why is null) = (owner_since is null)),
  check ((by_hand_why is null) = (by_hand_at is null)),
  check (founder_id <> person_id),
  check (need is not null or by_hand),
  check (state not in ('asked', 'yes', 'paid', 'introduced', 'met') or asked_at is not null),
  check (state not in ('yes', 'paid', 'introduced', 'met') or (answered_at is not null and kind is not null and team is not null and timing is not null)),
  check (state not in ('introduced', 'met') or introduced_at is not null),
  check ((state in ('paid', 'introduced', 'met', 'refund_asked', 'refunding', 'refunded')) = (payment_id is not null and paid_at is not null and founder_address is not null)),
  check ((state in ('refund_asked', 'refunding', 'refunded')) = (refund_why is not null)),
  check ((state = 'refund_asked') = (refund_by is not null)),
  check (person_asked_at is not null or (person_says is null and refund_by is distinct from 'person')),
  check (state <> 'refunded' or refund_id is not null or by_hand_at is not null),
  check (refund_id is null or state in ('refunding', 'refunded'))
);
create unique index if not exists intros_pair_idx on kit.intros (least(founder_id, person_id), greatest(founder_id, person_id));
create index if not exists intros_founder_idx on kit.intros (founder_id);
create index if not exists intros_person_idx on kit.intros (person_id, asked_at);
create index if not exists intros_state_idx on kit.intros (state);
create index if not exists intros_founder_address_idx on kit.intros (founder_address) where refund_why is not null;
create index if not exists intros_card_idx on kit.intros (card_fingerprint) where refund_why is not null;

-- Two people the model thinks should meet (lib/intros/suggest.ts), for the owner alone: nobody is asked, and there is no intro, before
-- they say so. why: the reason it gave. One for each pair, ever, whichever of the two is the founder. It is over once the two are paired, or skipped.
create table if not exists kit.intro_suggestions (
  id bigserial primary key,
  founder_id bigint not null references kit.intro_people (id) on delete cascade,
  person_id bigint not null references kit.intro_people (id) on delete cascade,
  why text not null check (char_length(why) between 1 and 200),
  created_at timestamptz not null default now(),
  skipped_at timestamptz,
  check (founder_id <> person_id)
);
create unique index if not exists intro_suggestions_pair_idx on kit.intro_suggestions (least(founder_id, person_id), greatest(founder_id, person_id));
create index if not exists intro_suggestions_founder_idx on kit.intro_suggestions (founder_id);
create index if not exists intro_suggestions_person_idx on kit.intro_suggestions (person_id);

-- Payments we never counted, so all of it goes back (lib/intros/pay.ts): amount, not the price of the intro; second, it was paid
-- already; undone, refunded or disputed before we counted it. Written before Stripe is asked; refund_id once Stripe accepted the
-- refund, done_at once the money is back or the owner settled it by hand. owner_why and by_hand_why: as on an intro.
create table if not exists kit.intro_returns (
  payment_id text primary key check (char_length(payment_id) <= 255),
  intro_id bigint not null references kit.intros (id),
  why text not null check (why in ('amount', 'second', 'undone')),
  cents int not null check (cents > 0),
  refund_id text check (char_length(refund_id) <= 255),
  created_at timestamptz not null default now(),
  done_at timestamptz,
  refund_checked_at timestamptz,
  owner_why text check (owner_why in ('unreadable', 'refused', 'failed', 'disputed', 'balance')),
  owner_since timestamptz,
  by_hand_why text,
  by_hand_at timestamptz,
  check ((owner_why is null) = (owner_since is null)),
  check ((by_hand_why is null) = (by_hand_at is null)),
  check (done_at is null or refund_id is not null or by_hand_at is not null)
);

-- The emails to send, each once: written with the move that makes it due, in the same transaction. Whom it goes to and what it
-- says is read from the rows when it is sent. address (a hash, as above) and nonce: what a confirm email is for;
-- once that person's row waits for another address or code, it is not sent (confirmToSend in lib/intros/people.ts).
-- A row ends in one of three ways (lib/intros/mail.ts): sent_at; closed_at, when its moment had passed; gave_up_at, for the owner.
-- next_at: not before then; also how a run keeps a row to itself while it sends. maybe_at: the first try that may have gone out
-- without us knowing. error: what went wrong, or why it was closed.
create table if not exists kit.intro_emails (
  dedupe_key text primary key check (char_length(dedupe_key) <= 100),
  kind text not null check (kind in ('confirm', 'ask', 'yes', 'meet', 'remind_1', 'remind_5', 'did_you_meet', 'did_you_too', 'refund', 'returned', 'owner')),
  intro_id bigint references kit.intros (id),
  person_id bigint references kit.intro_people (id) on delete cascade,
  address text check (char_length(address) = 22),
  nonce text check (char_length(nonce) <= 40),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  closed_at timestamptz,
  gave_up_at timestamptz,
  tries int not null default 0,
  next_at timestamptz,
  maybe_at timestamptz,
  error text check (char_length(error) <= 300),
  check (num_nonnulls(sent_at, closed_at, gave_up_at) <= 1),
  check (case when kind = 'confirm' then person_id is not null and address is not null and nonce is not null and intro_id is null
    else (intro_id is null) = (kind = 'owner') and person_id is null and address is null and nonce is null end)
);
create index if not exists intro_emails_intro_idx on kit.intro_emails (intro_id);
create index if not exists intro_emails_person_idx on kit.intro_emails (person_id);
create index if not exists intro_emails_unsent_idx on kit.intro_emails (coalesce(next_at, created_at)) where sent_at is null and closed_at is null and gave_up_at is null;

-- What the owner was told, each thing once (lib/intros/owner-mail.ts). email: the one that says it; when that one is given up, these go
-- too, so that the next one says it.
create table if not exists kit.intro_told (
  what text primary key check (char_length(what) <= 400),
  email text not null references kit.intro_emails (dedupe_key) on delete cascade
);
create index if not exists intro_told_email_idx on kit.intro_told (email);

-- EarnKit schema. Idempotent: runs before every deploy (`pnpm predeploy`) and twice in tests.
-- Additive only: tables from earlier versions stay in production untouched and unread.

-- Programs. `file` is the whole record (lib/v5/program-file.ts); the other columns mirror it for queries.
CREATE TABLE IF NOT EXISTS programs (
  id            text PRIMARY KEY,                    -- slug, e.g. "arc-microgrants"
  file          jsonb,
  source        text NOT NULL DEFAULT 'file',        -- 'file' | 'api'
  category      text,                                -- grant | hackathon | investment | bounty
  status        text NOT NULL CHECK (status IN ('active', 'upcoming', 'closed')),
  ends_at       timestamptz,                         -- NULL = rolling
  max_award_usd numeric,
  verified_at   date,                                -- facts last checked against the source
  stale_since   timestamptz,                         -- set by the freshness probe
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE programs ADD COLUMN IF NOT EXISTS file jsonb;
ALTER TABLE programs ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'file';
ALTER TABLE programs ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE programs ADD COLUMN IF NOT EXISTS ends_at timestamptz;
ALTER TABLE programs ADD COLUMN IF NOT EXISTS max_award_usd numeric;
ALTER TABLE programs ADD COLUMN IF NOT EXISTS verified_at date;
ALTER TABLE programs ADD COLUMN IF NOT EXISTS stale_since timestamptz;
ALTER TABLE programs ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE programs ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- An existing table carries older columns, some NOT NULL; new rows write only the columns above.
DO $$
DECLARE c text;
BEGIN
  FOR c IN
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'programs' AND is_nullable = 'NO'
      AND column_name NOT IN ('id', 'source', 'status', 'created_at', 'updated_at')
  LOOP
    EXECUTE format('ALTER TABLE programs ALTER COLUMN %I DROP NOT NULL', c);
  END LOOP;
END $$;

-- Statuses outside the three are closed; then rows without a record get one from their own columns
-- (nulls dropped, the dates kept in UTC; an older `form` shape is left out). A row that still does not parse is skipped by readers.
UPDATE programs SET status = 'closed' WHERE status NOT IN ('active', 'upcoming', 'closed');
UPDATE programs SET file =
  jsonb_strip_nulls(
    to_jsonb(programs) - ARRAY['file', 'source', 'created_at', 'updated_at', 'stale_since', 'opened_at', 'match_floor', 'match_precision', 'form']
  ) || jsonb_build_object(
    'starts_at', to_char((to_jsonb(programs) ->> 'starts_at')::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'ends_at', to_char((to_jsonb(programs) ->> 'ends_at')::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
WHERE file IS NULL;
ALTER TABLE programs DROP CONSTRAINT IF EXISTS programs_status_check;
ALTER TABLE programs ADD CONSTRAINT programs_status_check CHECK (status IN ('active', 'upcoming', 'closed'));

-- One row per update that changed a field builders act on (lib/v5/programs.ts CHANGE_FIELDS).
CREATE TABLE IF NOT EXISTS program_changes (
  id         serial PRIMARY KEY,
  program_id text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  fields     text[] NOT NULL
);
CREATE INDEX IF NOT EXISTS program_changes_program ON program_changes (program_id, at DESC);

-- Every programs write API call, for the owner's audit: the action, the result and why. body is the
-- program as sent, never a secret.
CREATE TABLE IF NOT EXISTS program_writes (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  program_id text,
  action     text,
  result     text,
  reason     text,
  body       jsonb
);
CREATE INDEX IF NOT EXISTS program_writes_at ON program_writes (at DESC);

-- The daily freshness probe: each program's last check, and the days in a row it failed.
CREATE TABLE IF NOT EXISTS program_health (
  program_id text PRIMARY KEY,
  checked_at timestamptz NOT NULL,
  source_ok  boolean NOT NULL,
  submit_ok  boolean NOT NULL,
  body_hash  text,
  changed_at timestamptz,
  fail_days  int NOT NULL DEFAULT 0
);
-- The source page's normalized text (up to 64 KB): a change is under 80% of its words shared.
ALTER TABLE program_health ADD COLUMN IF NOT EXISTS body_text text;
-- v6.1.17 Task 3 (L30-9): when the current run of failures began (null while the links load); stale at 20 hours of
-- failing, never by counting UTC dates.
ALTER TABLE program_health ADD COLUMN IF NOT EXISTS first_failed_at timestamptz;
-- v6.1.18 (L39-5): the submission page answered but its text says it is closed; the owner's digest lists it.
ALTER TABLE program_health ADD COLUMN IF NOT EXISTS submit_closed boolean NOT NULL DEFAULT false;
-- v6.1.19 (L44-7, L44-8, L44-19): only a round or a region is closed while the page says something is open
-- (`closed_round`); which page said it, 'form' or 'source' (`closed_on`); since when it has said the same (`closed_since`),
-- for the digest's age and the round line's one day.
ALTER TABLE program_health ADD COLUMN IF NOT EXISTS closed_round boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS closed_on text, ADD COLUMN IF NOT EXISTS closed_since timestamptz;
-- v6.1.17 Task 3 (L30-14): one row, the last daily run that finished (answered 200); /api/stats shows it and the
-- owner's digest names a gap over 26 hours.
CREATE TABLE IF NOT EXISTS cron_state (
  id          boolean PRIMARY KEY DEFAULT true CHECK (id),
  last_run_at timestamptz NOT NULL
);
-- Fix round 1 (M2): the gap belongs to the UTC day. When a run crosses into a new day, `prev_run_at` keeps the last
-- run before it and `day_first_at` this day's first run, so a second run that day measures the same gap.
ALTER TABLE cron_state ADD COLUMN IF NOT EXISTS prev_run_at timestamptz, ADD COLUMN IF NOT EXISTS day_first_at timestamptz;
-- v6.1.19 (L44-3, L44-10): a run whose link check failed mails nothing and stores only `last_check_failed_at`
-- (/api/stats `last_check_ok`, the next digest's opening line); `last_run_at` stays the last run that finished its check,
-- so it is null while every run so far failed its check.
ALTER TABLE cron_state ADD COLUMN IF NOT EXISTS last_check_failed_at timestamptz;
ALTER TABLE cron_state ALTER COLUMN last_run_at DROP NOT NULL;

-- One row per installed agent (its bearer token's hash).
CREATE TABLE IF NOT EXISTS installations (
  id           serial PRIMARY KEY,
  token_hash   text NOT NULL UNIQUE,
  client_key   text,
  client_name  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_find_at timestamptz
);
ALTER TABLE installations ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE installations ADD COLUMN IF NOT EXISTS client_name text;
ALTER TABLE installations ADD COLUMN IF NOT EXISTS last_find_at timestamptz;
-- The last find's gaps: program_id to the first gap's what; track started reads it.
ALTER TABLE installations ADD COLUMN IF NOT EXISTS last_gaps jsonb;
-- The find before the last one: an agent's send under standing approval puts last_find_at back to it, so the night
-- routine's own find never takes the overnight report from the builder (v6.1.9).
ALTER TABLE installations ADD COLUMN IF NOT EXISTS prev_find_at timestamptz;
-- v6.1.16 (Task 5, L19-5): the resource the token was issued for (EARNKIT_URL + /mcp; NULL before v6.1.16, accepted),
-- and when a reused authorization code revoked it (L19-4; /mcp refuses a revoked installation).
ALTER TABLE installations ADD COLUMN IF NOT EXISTS audience text;
ALTER TABLE installations ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
-- v6.1.16 (Task 9, L23-1): the programs a find's standing-approval line named and when, so the next find a day later
-- says which were not sent. L23-16: the hash of the last project find's program ids and when, for "Nothing new since".
ALTER TABLE installations ADD COLUMN IF NOT EXISTS promised jsonb, ADD COLUMN IF NOT EXISTS promised_at timestamptz, ADD COLUMN IF NOT EXISTS last_list_hash text, ADD COLUMN IF NOT EXISTS last_list_at timestamptz;
-- v6.1.16 (Task 9, L23-4): the day each installation last showed a program's results question (at most once a day each).
CREATE TABLE IF NOT EXISTS outcome_asks (installation_id bigint NOT NULL, owner text NOT NULL, program_id text NOT NULL, asked_on date NOT NULL, PRIMARY KEY (installation_id, program_id));
-- v6.1.18 Task 4 (L18-4, L36-1): which installation asked whether a builder-sent form went out, and on which day; asked
-- again after SENT_ASK_EVERY_DAYS.
CREATE TABLE IF NOT EXISTS sent_asks (installation_id bigint NOT NULL, owner text NOT NULL, program_id text NOT NULL, asked_on date NOT NULL, PRIMARY KEY (installation_id, program_id));
-- v6.1.22 (L47-4): the ask is per project, so one program started on two projects is asked once on each. A row from
-- before keeps project_id '' and counts for every project of its program.
ALTER TABLE sent_asks ADD COLUMN IF NOT EXISTS project_id text NOT NULL DEFAULT '';
ALTER TABLE sent_asks DROP CONSTRAINT IF EXISTS sent_asks_pkey;
CREATE UNIQUE INDEX IF NOT EXISTS sent_asks_installation_program_project ON sent_asks (installation_id, program_id, project_id);
-- v6.1.16 (Task 5, L19-8): registered OAuth clients; the client_id is 128 random bits, never derived from metadata.
-- Task 16: `used_at` is its first code exchange; the daily run sweeps one registered over 30 days ago that never exchanged one.
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id     text PRIMARY KEY,
  redirect_uris text[] NOT NULL,
  client_name   text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS used_at timestamptz;
-- v6.1.16 (Task 5, L19-4): each exchanged authorization code (its nonce) and the token it gave; a second exchange
-- revokes that token. The daily cron sweeps rows over a day old (codes live 5 minutes).
CREATE TABLE IF NOT EXISTS oauth_codes_spent (
  nonce      text PRIMARY KEY,
  token_hash text NOT NULL,
  at         timestamptz NOT NULL
);

-- Fixed-window request counters. Old windows are deleted as new ones start.
CREATE TABLE IF NOT EXISTS rate_windows (
  key          text NOT NULL,
  window_start timestamptz NOT NULL,
  count        integer NOT NULL,
  PRIMARY KEY (key, window_start)
);

-- Public repo facts, kept 7 days.
CREATE TABLE IF NOT EXISTS repo_cache (
  repo       text PRIMARY KEY,                       -- "owner/name"
  facts      jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE repo_cache ADD COLUMN IF NOT EXISTS pushed_at timestamptz;
-- v3.8 G-B B: the public signal tying a builder (GitHub login, or x:<handle>) to a repo (lib/v5/repo-public-tie.ts):
-- commits by the login, public org membership, the owner's profile linking them. tie is null when none was found.
CREATE TABLE IF NOT EXISTS repo_ties (
  repo       text NOT NULL,                          -- "owner/name", lower-case
  who        text NOT NULL,
  tie        text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repo, who)
);

-- The builder's ledger: where each application stands, and every change to it.
CREATE TABLE IF NOT EXISTS applications (
  installation_id int NOT NULL,
  program_id      text NOT NULL,
  status          text NOT NULL,
  amount_usd      numeric,
  note            text,
  at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (installation_id, program_id)
);
ALTER TABLE applications ADD COLUMN IF NOT EXISTS asked_outcome_at timestamptz;
CREATE TABLE IF NOT EXISTS application_history (
  id              serial PRIMARY KEY,
  installation_id int NOT NULL,
  program_id      text NOT NULL,
  status          text NOT NULL,
  amount_usd      numeric,
  note            text,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS application_history_by ON application_history (installation_id, program_id, at DESC);

-- Gap items the builder has closed for a program.
CREATE TABLE IF NOT EXISTS gaps_done (
  installation_id int NOT NULL,
  program_id      text NOT NULL,
  item            text NOT NULL,
  at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (installation_id, program_id, item)
);

-- v6.1: a builder is a GitHub account; installations link to one through a one-time code, and a
-- browser session (its token's hash) signs them in to /me.
CREATE TABLE IF NOT EXISTS builders (
  id                serial PRIMARY KEY,
  github_id         bigint NOT NULL UNIQUE,
  login             text NOT NULL,
  name              text,
  avatar_url        text,
  record            jsonb NOT NULL DEFAULT '{}',
  record_updated_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now()
);
-- v3.8 E5: a builder who signed in with X only (lib/v6/builders.ts upsertXBuilder) has no GitHub id or login. Both
-- columns lose NOT NULL (a no-op once dropped); every builder still has one account (builders_one_account), and a
-- GitHub id always comes with its login. x_user_id is X's stable id, unique; x_handle can change.
ALTER TABLE builders ALTER COLUMN github_id DROP NOT NULL;
ALTER TABLE builders ALTER COLUMN login DROP NOT NULL;
ALTER TABLE builders ADD COLUMN IF NOT EXISTS x_user_id text, ADD COLUMN IF NOT EXISTS x_handle text;
CREATE UNIQUE INDEX IF NOT EXISTS builders_x_user_id ON builders (x_user_id);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'builders_one_account') THEN
    ALTER TABLE builders ADD CONSTRAINT builders_one_account CHECK (
      (github_id IS NOT NULL OR x_user_id IS NOT NULL) AND ((github_id IS NULL) = (login IS NULL)) AND ((x_user_id IS NULL) = (x_handle IS NULL)));
  END IF;
END $$;
ALTER TABLE installations ADD COLUMN IF NOT EXISTS builder_id int;
ALTER TABLE installations ADD COLUMN IF NOT EXISTS linked_at timestamptz;
-- v6.1.7 B10: set when the builder unlinks it on /me; the next find says so once and clears it.
ALTER TABLE installations ADD COLUMN IF NOT EXISTS unlinked_at timestamptz;
-- v6.1.8 C51: why it was unlinked: 'unlinked' on /me, 'deleted' with the account; cleared with unlinked_at.
ALTER TABLE installations ADD COLUMN IF NOT EXISTS unlinked_reason text;
CREATE TABLE IF NOT EXISTS link_codes (
  code            text PRIMARY KEY,
  installation_id int NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz
);
CREATE INDEX IF NOT EXISTS link_codes_installation ON link_codes (installation_id);
-- The live code is recomputed from its nonce (with EARNKIT_AUTH_SECRET), so a link shown once keeps working.
ALTER TABLE link_codes ADD COLUMN IF NOT EXISTS nonce text;
CREATE TABLE IF NOT EXISTS sessions (
  token_hash   text PRIMARY KEY,
  builder_id   int NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
-- v6.1.19 L43-4: what the builder typed into a /me form that was refused, kept 15 minutes so the page shows it again.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS draft jsonb, ADD COLUMN IF NOT EXISTS draft_at timestamptz;

-- The ledger's owner: 'b:<builder>' once linked, else 'i:<installation>'. installation_id stays the
-- writing installation. Duplicates per owner are merged (the newest kept) before the unique indexes.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS owner text;
ALTER TABLE application_history ADD COLUMN IF NOT EXISTS owner text;
ALTER TABLE gaps_done ADD COLUMN IF NOT EXISTS owner text;
UPDATE applications SET owner = 'i:' || installation_id WHERE owner IS NULL;
UPDATE application_history SET owner = 'i:' || installation_id WHERE owner IS NULL;
UPDATE gaps_done SET owner = 'i:' || installation_id WHERE owner IS NULL;
DO $$
DECLARE t text; has_null boolean;
BEGIN
  FOREACH t IN ARRAY ARRAY['applications', 'application_history', 'gaps_done'] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE owner IS NULL)', t) INTO has_null;
    IF NOT has_null THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN owner SET NOT NULL', t);
    END IF;
  END LOOP;
END $$;
-- v6.1.16 Task 14 (L28-4): an application is keyed by (owner, program, project key), no longer (owner, program). The
-- project column comes first so a fresh database and one with the old index both dedupe and index the same way: only
-- true repeats of one project are merged, and the old index (one row per owner and program) is dropped for good.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS project_id text;
DELETE FROM applications a USING applications b
WHERE a.owner = b.owner AND a.program_id = b.program_id AND COALESCE(a.project_id, '') = COALESCE(b.project_id, '')
  AND (a.at < b.at OR (a.at = b.at AND a.ctid < b.ctid));
DROP INDEX IF EXISTS applications_owner_program;
CREATE UNIQUE INDEX IF NOT EXISTS applications_owner_program_project ON applications (owner, program_id, (COALESCE(project_id, '')));
CREATE INDEX IF NOT EXISTS application_history_owner ON application_history (owner, program_id, at DESC);
-- v6.1.10 (L1c-1): a done step belongs to one project, keyed by projectKeyOf (repo link, else name:, else ''). Rows from
-- before stay at '' (the old global step). The project's index replaces the owner's, so a rerun merges only true repeats.
ALTER TABLE gaps_done ADD COLUMN IF NOT EXISTS project_key text NOT NULL DEFAULT '';
DELETE FROM gaps_done a USING gaps_done b
WHERE a.owner = b.owner AND a.project_key = b.project_key AND a.program_id = b.program_id AND a.item = b.item
  AND (a.at < b.at OR (a.at = b.at AND a.ctid < b.ctid));
CREATE UNIQUE INDEX IF NOT EXISTS gaps_done_owner_project_item ON gaps_done (owner, project_key, program_id, item);
DROP INDEX IF EXISTS gaps_done_owner_item;
-- The owner indexes replace the per-installation keys (an installation's stray i: row and its b: row may share a program).
ALTER TABLE applications DROP CONSTRAINT IF EXISTS applications_pkey;
ALTER TABLE gaps_done DROP CONSTRAINT IF EXISTS gaps_done_pkey;
-- The last find's project, so a track without one keeps its steps with it.
ALTER TABLE installations ADD COLUMN IF NOT EXISTS last_project_key text;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS project_id text;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS submitted_by text;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS fields_used text[];
ALTER TABLE applications ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS claimed_by int;
-- Sent under the builder's standing approval (policy.auto_apply on when it was tracked).
ALTER TABLE applications ADD COLUMN IF NOT EXISTS auto_applied boolean NOT NULL DEFAULT false;
-- The program's title when it was sent, so a result still reads once the program leaves the catalog (v6.1.7).
ALTER TABLE applications ADD COLUMN IF NOT EXISTS title text;
-- When the application was sent: set on applied, never rewritten by a result; the nightly limit counts it (v6.1.9).
ALTER TABLE applications ADD COLUMN IF NOT EXISTS sent_at timestamptz;
-- Auto rows from before v6.1.9: the send's own time, from the history's last applied row, else `at` while still applied.
UPDATE applications a SET sent_at = COALESCE(
  (SELECT max(h.at) FROM application_history h WHERE h.owner = a.owner AND h.program_id = a.program_id AND h.status = 'applied'),
  CASE WHEN a.status = 'applied' THEN a.at END)
WHERE a.sent_at IS NULL AND a.auto_applied;
-- v6.1.19 Task 1 (L42-6): the installation that recorded the send; a result, a skip or a correction moves
-- installation_id (the last toucher), never this. Filled once at the end of this file (it reads application_history.project_id).
ALTER TABLE applications ADD COLUMN IF NOT EXISTS sent_by_installation_id bigint;

-- The owner's daily digest: the day it covered and when it was sent; the next digest starts there.
CREATE TABLE IF NOT EXISTS owner_digests (
  day     text PRIMARY KEY,
  sent_at timestamptz NOT NULL
);
-- v6.1.16 (Task 16): the hash of the last body sent that day, so the same body is never mailed twice and a changed one
-- goes under a new idempotency key.
ALTER TABLE owner_digests ADD COLUMN IF NOT EXISTS body_hash text;

-- v6 evidence read once per repo (code, team, depth with its pushed_at) and per contract (onchain rows);
-- used for 7 days, a repo only while pushed_at is unchanged. Partial reads are never stored.
CREATE TABLE IF NOT EXISTS evidence_cache (
  key       text PRIMARY KEY,                        -- "repo:<owner/name>" or "contract:<chain>:<address>"
  kind      text NOT NULL,                           -- repo | contract
  rows      jsonb NOT NULL,
  pushed_at text,
  read_at   timestamptz NOT NULL
);

-- v6.1 screen: the builders the owner marked as a program's reviewers, their jobs, each applicant's
-- placement and public rows, and the program's outcomes. No pitch is stored: it is compared at job
-- creation and dropped. `deployers` holds the contracts' deployer addresses for the counts across programs.
CREATE TABLE IF NOT EXISTS program_reviewers (
  program_id text NOT NULL,
  builder_id int NOT NULL,
  added_at   timestamptz NOT NULL DEFAULT now(),
  contact    text,
  PRIMARY KEY (program_id, builder_id)
);
CREATE TABLE IF NOT EXISTS screen_jobs (
  id              text PRIMARY KEY,
  program_id      text NOT NULL,
  builder_id      int NOT NULL,
  installation_id int NOT NULL,
  created_at      timestamptz NOT NULL,
  thresholds      jsonb,
  total           int NOT NULL,
  done            int NOT NULL DEFAULT 0,
  finished_at     timestamptz,
  expires_at      timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS screen_applicants (
  job_id              text NOT NULL,
  ref                 text NOT NULL,
  name                text NOT NULL,
  repo_key            text,
  repo_url            text,
  live_url            text,
  contracts           jsonb NOT NULL DEFAULT '[]',
  applied_at          timestamptz,
  identical_pitch     int NOT NULL DEFAULT 0,
  shared_contributors int NOT NULL DEFAULT 0,
  status              text NOT NULL DEFAULT 'queued',
  tier                text,
  flags               jsonb,
  because             jsonb,
  line                text,
  rows                jsonb,
  deployers           text[] NOT NULL DEFAULT '{}',
  read_at             timestamptz,
  error               text,
  PRIMARY KEY (job_id, ref)
);
-- A worker takes an applicant ('reading', taken_at) before reading it; one taken over 30 minutes ago is free again.
ALTER TABLE screen_applicants ADD COLUMN IF NOT EXISTS taken_at timestamptz;
-- Reads worth a retry (a timeout, a rate limit) go back to the queue; the third is final.
ALTER TABLE screen_applicants ADD COLUMN IF NOT EXISTS attempts int NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS screen_jobs_created ON screen_jobs (created_at);
-- v6.1.16 (Task 16): what the last run that reached the job read of it, and how many of its rows that run left for
-- the next when it stopped at its deadline (the results reply then says "{n} of {m} read today; the rest tomorrow.").
ALTER TABLE screen_jobs ADD COLUMN IF NOT EXISTS last_run_read int NOT NULL DEFAULT 0;
ALTER TABLE screen_jobs ADD COLUMN IF NOT EXISTS last_run_left int NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS screen_applicants_repo ON screen_applicants (repo_key, read_at);
CREATE INDEX IF NOT EXISTS screen_applicants_status ON screen_applicants (status, job_id);
CREATE INDEX IF NOT EXISTS screen_applicants_deployers ON screen_applicants USING gin (deployers);
CREATE TABLE IF NOT EXISTS screen_outcomes (
  job_id     text NOT NULL,
  ref        text NOT NULL,
  outcome    text NOT NULL,
  amount_usd numeric,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, ref)
);
-- v6.1.14 (L13-1): the application's own id, given to the builder's agent when it tracked the send. A screen outcome
-- reaches a ledger only through it (never by repo): the applicant row carries it, the outcome goes to that row's owner.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS application_id text;
CREATE UNIQUE INDEX IF NOT EXISTS applications_application_id ON applications (application_id) WHERE application_id IS NOT NULL;
ALTER TABLE screen_applicants ADD COLUMN IF NOT EXISTS application_id text;
-- v6.1.14 (Task 8, the round 3 security follow-up): a requeued row names the exact earlier row it supersedes, a row of
-- a screen of the same program carrying the same application id (checked when queued). The blind flag is gone.
ALTER TABLE screen_applicants ADD COLUMN IF NOT EXISTS requeue_job_id text;
ALTER TABLE screen_applicants ADD COLUMN IF NOT EXISTS requeue_ref text;
-- v6.1.14 (L15-18): a program's screens and outcomes belong to the program; a reviewer's delete leaves them, unowned.
ALTER TABLE screen_jobs ALTER COLUMN builder_id DROP NOT NULL;
-- v6.1.14 (T8-F1): a further payment of a win carries its caller's key, kept once per application (a repeat is a no-op).
ALTER TABLE application_history ADD COLUMN IF NOT EXISTS payment_key text;
CREATE INDEX IF NOT EXISTS application_history_payment ON application_history (owner, program_id, payment_key) WHERE payment_key IS NOT NULL;
-- v6.1.16 (L16-1, L16-2): a won or rejected over a different result replaces it as a correction; its history row says so.
ALTER TABLE application_history ADD COLUMN IF NOT EXISTS corrected boolean NOT NULL DEFAULT false;
-- v6.1.16 (L17-2): who wrote the history row, 'screen' (a program's outcome) or 'builder' (an agent's track); NULL before.
ALTER TABLE application_history ADD COLUMN IF NOT EXISTS source text;
-- T8-F2: a stable order for paging a screen's results (the order the rows were queued in).
ALTER TABLE screen_applicants ADD COLUMN IF NOT EXISTS seq bigserial;
-- T8-F1: the further-payment keys a screen outcome has added, so a retried one adds nothing.
ALTER TABLE screen_outcomes ADD COLUMN IF NOT EXISTS payment_keys text[] NOT NULL DEFAULT '{}';
-- v6.1.14 (L15-15): a win's amount as the program gave it (cents, another currency) beside the whole US dollars kept in
-- amount_usd (rounded down; NULL for another currency, which is never converted).
ALTER TABLE screen_outcomes ADD COLUMN IF NOT EXISTS amount_given numeric;
ALTER TABLE screen_outcomes ADD COLUMN IF NOT EXISTS currency text;
-- v6.1.13 (Task 1 review I1): the project as the agent reported it at its last find, per owner and project key
-- (projectKeyOf), so a send under standing approval is never judged on less than the find was.
CREATE TABLE IF NOT EXISTS project_reports (
  owner       text NOT NULL,
  project_key text NOT NULL,
  report      jsonb NOT NULL,
  at          timestamptz NOT NULL,
  PRIMARY KEY (owner, project_key)
);
-- v6.1.14 (L13-7): whether standing approval was on at this installation's last find with a project, so an agent's
-- send after the builder turned it off says so.
ALTER TABLE installations ADD COLUMN IF NOT EXISTS last_find_auto boolean;
-- v6.1.16 (L22-1 to L22-3): a win's money by currency ({"USD": 3500.5, "EUR": 2000}), cents kept, never converted;
-- amount_usd keeps the US dollar part for the readers that sum dollars (stats, the cap). Backfilled from amount_usd.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS amounts jsonb;
UPDATE applications SET amounts = jsonb_build_object('USD', amount_usd) WHERE amounts IS NULL AND amount_usd IS NOT NULL;
ALTER TABLE application_history ADD COLUMN IF NOT EXISTS amount numeric, ADD COLUMN IF NOT EXISTS currency text;
-- v6.1.16 (L22-3): a screen outcome's money by currency, in place of the single amount_given/currency pair (kept
-- readable for one release, dropped in v6.1.17).
ALTER TABLE screen_outcomes ADD COLUMN IF NOT EXISTS amounts jsonb;
-- v6.1.16 Task 11 (L24-2): the kind of the last Say this installation's find offered (apply, look_again, draft, rule,
-- do, stop), so "Your yes stands" is said only after an apply offer.
ALTER TABLE installations ADD COLUMN IF NOT EXISTS last_offer text, ADD COLUMN IF NOT EXISTS last_offer_at timestamptz;
-- v6.1.16 Task 11 (L24-4): a builder's hold on a started claim; the agent must not send while it is set.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS held_at timestamptz;
-- v6.1.16 Task 15 (L29-15): the last project find's program ids by the number the builder sees, so track takes "3".
ALTER TABLE installations ADD COLUMN IF NOT EXISTS last_list jsonb;
-- v6.1.16 Task 15 (L29-11): what the next send needs from the builder (at most two), from the last linked project find.
ALTER TABLE installations ADD COLUMN IF NOT EXISTS next_needs jsonb;
-- v6.1.16 Task 12 (L26-10): the lookups that grow with installations and applications use an index: a builder's agents
-- (/me, deleteBuilder, an outcome's own-application check) and a program's applications; a program's screens (Task 4).
CREATE INDEX IF NOT EXISTS installations_builder ON installations (builder_id) WHERE builder_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS applications_program ON applications (program_id);
CREATE INDEX IF NOT EXISTS screen_jobs_program ON screen_jobs (program_id);
-- v6.1.16 Task 14 (L28-1, L28-6): an application's repo (the canonical repo key, `canonicalRepoLink`) and GitHub's repo
-- id, so one application exists per repo key per program across builders and a renamed repo keeps its application.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS repo_key text, ADD COLUMN IF NOT EXISTS repo_id bigint;
CREATE INDEX IF NOT EXISTS applications_program_repo ON applications (program_id, repo_key) WHERE repo_key IS NOT NULL;
-- A row keyed by a record project id ('mono-web', before v6.1.16) is keyed by that project's repo key when it has one
-- (record repo links are github.com links, so lower case without a trailing slash or .git is canonicalRepoLink's form).
UPDATE applications a SET project_id = k.key
FROM (
  -- Fix round 1 (N2): one row per owner, program and key (the newest), so two record ids on one repo never collide.
  SELECT DISTINCT ON (a2.owner, a2.program_id, lower(regexp_replace(regexp_replace(p->>'repo_url', '/+$', ''), '(\.git)+$', '', 'i')))
    a2.ctid AS row_id, lower(regexp_replace(regexp_replace(p->>'repo_url', '/+$', ''), '(\.git)+$', '', 'i')) AS key
  FROM applications a2 JOIN builders b ON a2.owner = 'b:' || b.id, jsonb_array_elements(COALESCE(b.record->'projects', '[]'::jsonb)) p
  WHERE a2.project_id IS NOT NULL AND a2.project_id NOT LIKE 'https://%' AND a2.project_id NOT LIKE 'name:%'
    AND p->>'id' = a2.project_id AND COALESCE(p->>'repo_url', '') LIKE 'https://github.com/%'
  ORDER BY a2.owner, a2.program_id, lower(regexp_replace(regexp_replace(p->>'repo_url', '/+$', ''), '(\.git)+$', '', 'i')), a2.at DESC
) k
WHERE a.ctid = k.row_id AND NOT EXISTS (
  SELECT 1 FROM applications c WHERE c.owner = a.owner AND c.program_id = a.program_id AND COALESCE(c.project_id, '') = k.key);
-- The backfill: a row keyed by a repo link (projectKeyOf writes it canonical) carries it as its repo key.
UPDATE applications SET repo_key = project_id WHERE repo_key IS NULL AND project_id LIKE 'https://%';
-- v6.1.16 Task 14 (L28-3, L28-1): a builder-submitted send kept under the project's name only names the repo it was
-- kept off (not theirs, or another account's application), so a screen row for that repo never reaches it.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS off_repo text;
-- v6.1.16 Task 14 (L28-10): the builder an installation was unlinked from, so its later calls still see what that
-- builder sent (read only) and never send it twice. Cleared when it links again.
ALTER TABLE installations ADD COLUMN IF NOT EXISTS former_builder_id int;
-- v6.1.16 Task 14 fix round 1 (FR-5): a history row names its application's project key, so two projects of one builder
-- on one program never share a further payment's key or the /me paid-more flag. Backfilled where the owner holds one
-- application for the program (the only one it can be); a rerun changes nothing.
ALTER TABLE application_history ADD COLUMN IF NOT EXISTS project_id text;
UPDATE application_history h SET project_id = a.project_id
FROM applications a
WHERE h.project_id IS NULL AND a.project_id IS NOT NULL AND a.owner = h.owner AND a.program_id = h.program_id
  AND NOT EXISTS (SELECT 1 FROM applications b WHERE b.owner = a.owner AND b.program_id = a.program_id AND b.ctid <> a.ctid);
-- v6.1.16.1 Task 2 (L35-2): an application's project identity: GitHub's repo id when known ('gh:{id}'), else the repo
-- key, else the folded name key; one row per owner, program and identity. Backfilled from repo_id, repo_key, else
-- project_id. Of two rows of one owner and program that would share an identity, only the one that went furthest
-- (a result, then a send, then the earliest) takes it; the other keeps NULL. A rerun changes nothing. The old
-- (owner, program, project key) index stays for one release.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS identity text;
UPDATE applications a SET identity = k.identity
FROM (
  SELECT ctid AS row_id, owner, program_id, COALESCE('gh:' || repo_id::text, repo_key, project_id) AS identity,
    row_number() OVER (PARTITION BY owner, program_id, COALESCE('gh:' || repo_id::text, repo_key, project_id)
      ORDER BY (CASE status WHEN 'won' THEN 5 WHEN 'rejected' THEN 4 WHEN 'no_result' THEN 3 WHEN 'applied' THEN 2 ELSE 1 END) DESC, at) AS n
  FROM applications WHERE identity IS NULL AND COALESCE('gh:' || repo_id::text, repo_key, project_id) IS NOT NULL
) k
WHERE a.ctid = k.row_id AND k.n = 1
  AND NOT EXISTS (SELECT 1 FROM applications c WHERE c.owner = a.owner AND c.program_id = a.program_id AND c.identity = k.identity);
CREATE UNIQUE INDEX IF NOT EXISTS applications_owner_program_identity ON applications (owner, program_id, identity) WHERE identity IS NOT NULL;
-- v6.1.16.1 Task 2 (L35-5): a client ID metadata document read good, so a fresh process or another instance serves it
-- without a fetch (the in-process cache stays the fast path).
CREATE TABLE IF NOT EXISTS cimd_documents (url text PRIMARY KEY, document jsonb NOT NULL, fetched_at timestamptz NOT NULL);
-- v6.1.19 Task 1 (L42-6, L42-1): the one-time fills, idempotent (only NULLs). The send's installation is the newest
-- applied history row's for the same owner, program and project. A sent row with no send time takes the newest applied
-- history row's time, unless that row is a send made outside EarnKit (an outside win keeps no send date). Fix round 1:
-- only rows with a matching applied history row are touched, so a rerun never writes an unmatched row at all.
UPDATE applications a SET sent_by_installation_id = (
  SELECT h.installation_id FROM application_history h
  WHERE h.owner = a.owner AND h.program_id = a.program_id AND COALESCE(h.project_id, '') = COALESCE(a.project_id, '') AND h.status = 'applied'
  ORDER BY h.at DESC, h.id DESC LIMIT 1)
WHERE a.sent_by_installation_id IS NULL AND EXISTS (
  SELECT 1 FROM application_history h
  WHERE h.owner = a.owner AND h.program_id = a.program_id AND COALESCE(h.project_id, '') = COALESCE(a.project_id, '') AND h.status = 'applied')
  -- Final fix round (M1): a send the builder recorded with no agent linked keeps none (ledger.ts BUILDER_OWN_NOTE).
  AND (SELECT h.note FROM application_history h
    WHERE h.owner = a.owner AND h.program_id = a.program_id AND COALESCE(h.project_id, '') = COALESCE(a.project_id, '') AND h.status = 'applied'
    ORDER BY h.at DESC, h.id DESC LIMIT 1) IS DISTINCT FROM 'sent by the builder, no agent linked';
UPDATE applications a SET sent_at = (
  SELECT h.at FROM application_history h
  WHERE h.owner = a.owner AND h.program_id = a.program_id AND COALESCE(h.project_id, '') = COALESCE(a.project_id, '') AND h.status = 'applied'
  ORDER BY h.at DESC, h.id DESC LIMIT 1)
WHERE a.sent_at IS NULL AND a.status IN ('applied', 'won', 'rejected', 'no_result')
  AND EXISTS (
    SELECT 1 FROM application_history h
    WHERE h.owner = a.owner AND h.program_id = a.program_id AND COALESCE(h.project_id, '') = COALESCE(a.project_id, '') AND h.status = 'applied')
  AND COALESCE((
    SELECT h.note FROM application_history h
    WHERE h.owner = a.owner AND h.program_id = a.program_id AND COALESCE(h.project_id, '') = COALESCE(a.project_id, '') AND h.status = 'applied'
    ORDER BY h.at DESC, h.id DESC LIMIT 1), '') <> 'sent by the builder outside EarnKit';
-- v6.1.22 (L47-6): a win from an earlier round of the program (recorded outside EarnKit before the program opened):
-- { amount_usd, amounts, at, moved? }. Until the new round is started it never blocks it; a start moves the row to the
-- new round and marks the earlier win moved (it then counts as one more win). One column, no second row.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS earlier_win jsonb;
-- Once, idempotent (only rows with none): an outside win dated before the program's start.
UPDATE applications a SET earlier_win = jsonb_build_object('amount_usd', a.amount_usd, 'amounts', a.amounts, 'at', a.at)
FROM programs p
WHERE p.id = a.program_id AND a.status = 'won' AND a.sent_at IS NULL AND a.submitted_by = 'builder' AND a.earlier_win IS NULL
  AND (p.file->>'starts_at') IS NOT NULL AND (p.file->>'starts_at')::timestamptz > a.at;

-- v6.1.21: people. One row per person behind one or more installations, so the owner's tracker (the `owner_people`
-- view, read as role earnkit_ro) counts installs that never linked a GitHub account. `builder_id` is the v6 builder once
-- known; `x_*` and `legacy_profile_id` come from the v4 builder_profiles table (backfill only); `github_login` is an
-- unproven claim (a repo owner), kept only while there is no builder. `test_reason` NULL is a real person; else one of
-- owner, dogfood, persona, repro, test (lib/v6/people.ts). The app never deletes a row (repro cleanups remove theirs).
CREATE TABLE IF NOT EXISTS people (
  id                serial PRIMARY KEY,
  builder_id        int UNIQUE,
  x_handle          text,
  x_user_id         text,
  x_name            text,
  x_avatar_url      text,
  x_created_at      timestamptz,
  x_followers       int,
  github_login      text,
  legacy_profile_id int,
  test_reason       text,
  test_reason_source text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE installations ADD COLUMN IF NOT EXISTS person_id int;
-- v3.8 E3: verified sign-in. `verified_by` ('github', or 'x' since E5) and `verified_at` are set only on a fresh OAuth callback
-- (lib/v6/people.ts markVerified), never by a backfill: a legacy X sign-in (x_user_id) stays unverified.
-- `account_created_at` is the verified account's own creation date (the provider's), for the age band. `review_mark`
-- is the owner's hand mark on a person (set by SQL; NULL is unreviewed). Cleared when the builder is deleted.
ALTER TABLE people ADD COLUMN IF NOT EXISTS verified_by text, ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS account_created_at timestamptz, ADD COLUMN IF NOT EXISTS review_mark text;
CREATE INDEX IF NOT EXISTS installations_person ON installations (person_id);

-- The tracker reads this view by column name (see the architecture guide): one row per person with an installation or a
-- builder. Owner-only: no token, email or IP. Columns the v5/v6 data cannot fill (wallet, points, referrals, streak,
-- coin, score, accepted, check-in, email opt-in) are typed NULLs, never 0 or false: unavailable, not none.
DROP VIEW IF EXISTS owner_people;
CREATE VIEW owner_people AS
SELECT
  p.id AS builder_id,
  COALESCE(b.login, b.x_handle, p.x_handle, 'i-' || min(i.id)::text) AS slug,
  false AS hidden,
  COALESCE(array_agg(i.id ORDER BY i.id) FILTER (WHERE i.id IS NOT NULL), ARRAY[]::int[]) AS installation_ids,
  COALESCE(b.x_handle, p.x_handle) AS x_handle,
  (b.x_user_id IS NOT NULL OR p.x_user_id IS NOT NULL) AS x_proven,
  p.x_created_at,
  p.x_followers,
  COALESCE(b.login, p.github_login) AS github_login,
  NULL::timestamptz AS gh_created_at,
  NULL::text AS wallet,
  NULL::boolean AS wallet_recipient,
  NULL::timestamptz AS wallet_proven_at,
  NULL::timestamptz AS wallet_first_tx_at,
  NULL::text AS wallet_funder,
  NULL::text AS funded_by_slug,
  NULL::int AS points_total,
  NULL::int AS points_weeks,
  NULL::date AS last_points_week,
  COALESCE(min(i.created_at), p.created_at) AS joined_at,
  max(i.last_seen_at) AS last_seen_at,
  NULL::int AS referred_installs,
  p.x_name,
  p.x_avatar_url,
  NULL::text AS main_project_key,
  NULL::text AS project_name,
  -- last_project_key is the canonical repo link (https://github.com/owner/repo); owner/repo when it is one.
  (array_agg(substring(i.last_project_key from '^https://github\.com/([^/]+/[^/]+)$') ORDER BY i.last_find_at DESC NULLS LAST)
    FILTER (WHERE i.last_project_key ~ '^https://github\.com/[^/]+/[^/]+$'))[1] AS main_repo,
  NULL::boolean AS repo_private,
  NULL::text AS site_url,
  NULL::numeric AS shipping_score,
  NULL::int AS shipping_rank,
  NULL::int AS rank_total,
  NULL::int AS streak_weeks,
  NULL::int AS commit_weeks_12,
  NULL::date AS last_commit_week,
  NULL::date AS last_approved_week,
  max(i.last_seen_at) AS last_activity_at,
  NULL::text AS coin_symbol,
  NULL::text AS coin_url,
  NULL::text AS coin_address,
  NULL::int AS coin_backers,
  NULL::numeric AS creator_fees_eth,
  (SELECT count(*)::int FROM applications a WHERE a.owner = ANY(k.keys) AND a.status IN ('applied', 'won', 'rejected', 'no_result')) AS programs_applied,
  NULL::int AS programs_accepted,
  (SELECT count(*)::int FROM applications a WHERE a.owner = ANY(k.keys) AND a.status = 'won') AS programs_won,
  NULL::boolean AS checkin_on,
  NULL::boolean AS email_opted_in,
  CASE WHEN p.builder_id IS NOT NULL THEN 'b:' || p.builder_id::text ELSE 'i:' || min(i.id)::text END AS person_key,
  p.builder_id AS earnkit_builder_id,
  -- v3.8 E5: an X-only builder is 'x_signin' (a fresh X OAuth sign-in), apart from the legacy X rows.
  CASE WHEN b.github_id IS NOT NULL THEN 'github_signin' WHEN b.x_user_id IS NOT NULL THEN 'x_signin' WHEN p.x_user_id IS NOT NULL THEN 'x_signin_legacy'
       WHEN p.github_login IS NOT NULL THEN 'github_claimed' END AS identity_source,
  (b.id IS NOT NULL OR p.x_user_id IS NOT NULL) AS identity_proven,
  (p.test_reason IS NOT NULL) AS is_test,
  p.test_reason,
  -- v3.8 E3: appended only (the tracker reads SELECT *). Verified by a fresh OAuth sign-in; the latest-seen install's
  -- client name; the record's filled blocks of six (lib/v6/record.ts completeness), NULL with no builder; the verified
  -- (else legacy X) account's age band; the owner's review mark.
  p.verified_by,
  p.verified_at,
  (array_agg(i.client_name ORDER BY i.last_seen_at DESC, i.id DESC) FILTER (WHERE i.client_name IS NOT NULL))[1] AS client_name,
  CASE WHEN b.id IS NOT NULL THEN (
    (SELECT count(*)::int FROM (VALUES (b.record->'person'), (b.record->'company'), (b.record->'docs'), (b.record->'traction')) v(o)
      WHERE jsonb_typeof(v.o) = 'object' AND EXISTS (SELECT 1 FROM jsonb_each(v.o) e WHERE e.value NOT IN ('null'::jsonb, '[]'::jsonb)))
    + (CASE WHEN jsonb_typeof(b.record->'projects') = 'array' AND jsonb_array_length(b.record->'projects') > 0 THEN 1 ELSE 0 END)
    + (CASE WHEN EXISTS (
        SELECT 1 FROM (SELECT b.record->'answers' AS o UNION ALL
                       SELECT pr->'answers' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(b.record->'projects') = 'array' THEN b.record->'projects' ELSE '[]'::jsonb END) pr) x
        WHERE jsonb_typeof(x.o) = 'object' AND EXISTS (SELECT 1 FROM jsonb_each(x.o) e WHERE e.value NOT IN ('null'::jsonb, '[]'::jsonb)))
      THEN 1 ELSE 0 END)) END AS record_blocks_filled,
  CASE WHEN COALESCE(p.account_created_at, p.x_created_at) IS NULL THEN NULL
       WHEN COALESCE(p.account_created_at, p.x_created_at) > now() - interval '30 days' THEN 'under_30d'
       WHEN COALESCE(p.account_created_at, p.x_created_at) > now() - interval '1 year' THEN '30d_to_1y'
       WHEN COALESCE(p.account_created_at, p.x_created_at) > now() - interval '3 years' THEN '1y_to_3y'
       ELSE '3y_plus' END AS account_age_band,
  p.review_mark
FROM people p
LEFT JOIN builders b ON b.id = p.builder_id
LEFT JOIN installations i ON i.person_id = p.id
CROSS JOIN LATERAL (
  SELECT array_remove(ARRAY['b:' || p.builder_id::text] || COALESCE(array_agg('i:' || i2.id::text), ARRAY[]::text[]), NULL) AS keys
  FROM installations i2 WHERE i2.person_id = p.id
) k
GROUP BY p.id, b.id, k.keys
HAVING count(i.id) > 0 OR p.builder_id IS NOT NULL;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'earnkit_ro') THEN GRANT SELECT ON owner_people TO earnkit_ro; END IF;
END $$;

-- v3.8 E9 (plan item 6, cutover A6, A9): the track state machine (lib/v6/track-states.ts). The stored status is
-- unchanged; `stage` (found, registered, needs_build on a held row; interview on an applied one; delivered on a won
-- one), `held_reason`, `proof` (applied: confirmation page or link, or message reference) and `round` sit beside it.
-- Additive and idempotent: four nullable columns, no backfill.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS stage text;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS held_reason text;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS proof jsonb;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS round text;

-- v3.8 E11 (plan item 7, cutover A8): the draft check's storage on the track row (lib/v6/drafts.ts): the checked
-- draft's fields, the check's result (with the draft's hash), and the hash of the text finally sent. Additive and
-- idempotent: three nullable columns, no backfill.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS draft_text jsonb;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS draft_check jsonb;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS final_hash text;

-- v3.8 E17 (plan item 12, section 18): the backtest's private dataset (lib/v6/backtest.ts, scripts/backtest.mts). A
-- past round (program, round, the evidence cutoff), its entries from public winner lists and galleries (`builder_id`
-- only for an EarnKit user; deleteBuilder removes their entries and scores), and one score per entry per method
-- version: the tier, flags and reasons as placed on evidence cut at `until`, hit or miss against the outcome, and the
-- blocks that could not be cut. A score is never rewritten under the same method version. Nothing here is read by the
-- app. Additive and idempotent: three new tables, no backfill. The foreign keys carry no ON DELETE action (the schema
-- guard rejects DELETE anywhere in a statement); every delete is explicit, children first.
CREATE TABLE IF NOT EXISTS backtest_rounds (
  id          bigserial PRIMARY KEY,
  program_id  text NOT NULL,
  round       text NOT NULL,
  until       timestamptz NOT NULL,
  source_url  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (program_id, round)
);
CREATE TABLE IF NOT EXISTS backtest_entries (
  id          bigserial PRIMARY KEY,
  round_id    bigint NOT NULL REFERENCES backtest_rounds(id),
  ref         text NOT NULL,
  name        text NOT NULL,
  subject     jsonb NOT NULL,
  won         boolean NOT NULL,
  builder_id  int REFERENCES builders(id),
  source_url  text,
  UNIQUE (round_id, ref)
);
CREATE TABLE IF NOT EXISTS backtest_scores (
  id              bigserial PRIMARY KEY,
  entry_id        bigint NOT NULL REFERENCES backtest_entries(id),
  method_version  text NOT NULL,
  tier            text,
  flags           jsonb NOT NULL DEFAULT '[]'::jsonb,
  because         jsonb NOT NULL DEFAULT '[]'::jsonb,
  verdict         text NOT NULL CHECK (verdict IN ('hit', 'miss')),
  leaked          text[] NOT NULL DEFAULT '{}',
  evidence        jsonb,
  scored_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entry_id, method_version)
);

-- v3.8 E6 (decision 21): which search and source found each program write, and the X handles Growth tracks with the
-- domain in each handle's own profile (the official-page check confirms an organizer whose page is on that domain).
-- Additive and idempotent: two nullable columns and one new table.
ALTER TABLE program_writes ADD COLUMN IF NOT EXISTS found_by_query text;
ALTER TABLE program_writes ADD COLUMN IF NOT EXISTS found_by_source text;
CREATE TABLE IF NOT EXISTS tracked_handles (
  handle         text PRIMARY KEY,
  profile_domain text NOT NULL,
  at             timestamptz NOT NULL DEFAULT now()
);

-- v3.8 E8 (plan item 5, cutover A3): private program rows, visible only to the owner who saved them (lib/v6/private-programs.ts).
-- A table of their own, so no public read of `programs` can list one. Additive and idempotent: one new table, no
-- foreign keys (an account's link and delete move or remove its rows in code, lib/v6/builders.ts).
CREATE TABLE IF NOT EXISTS private_programs (
  owner      text NOT NULL,                -- 'b:<builder id>' or 'i:<installation id>', as applications.owner
  id         text NOT NULL,                -- 'private-<slug>'
  file       jsonb NOT NULL,               -- what the builder gave: title, url, organizer, reward, ends_at, tz, note
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, id)
);

-- v3.8 G-B I F2: a builder's report that a catalog program's date is wrong (track action report_date,
-- lib/v6/date-reports.ts): the field, the date they see, the official page's own words for it, their source link, and
-- what EarnKit did (`applied`: the official page states it word for word and the API row was written through the
-- checked path; `kept`: left for the operator, named in the daily digest; `same`: the catalog already says it).
-- Additive and idempotent: one new table and one index, no backfill.
CREATE TABLE IF NOT EXISTS date_reports (
  id          bigserial PRIMARY KEY,
  owner       text NOT NULL,
  program_id  text NOT NULL,
  field       text NOT NULL,
  reported    text NOT NULL,
  quote       text NOT NULL,
  source_url  text NOT NULL,
  result      text NOT NULL,
  note        text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS date_reports_at ON date_reports (at);

-- Brain v1 A1 (docs/design-docs-and-implementation-plans/brain-v1-design.md, "Tables"): the shared record behind a
-- founder's bot team (lib/brain/). A project belongs to a founder (`builder_id`), not to a bot. Its runs are one row
-- per step a role took (a checkin opens one as `running`, a report closes it); its events are what the bots report
-- (a side effect goes `intended` then `done` under one idempotency key; inbound text is `untrusted`); its money rows
-- are payments the brain looked up in Stripe itself (`verified` live, `verified_test` test) or that a bot only
-- stated. Additive and idempotent: four new tables and five indexes, no existing table touched, no backfill. The
-- foreign keys carry no ON DELETE action (the schema guard rejects DELETE anywhere in a statement); every delete is
-- explicit, children first (money, events, runs, then the project).
CREATE TABLE IF NOT EXISTS brain_projects (
  id                    bigserial PRIMARY KEY,
  builder_id            int NOT NULL REFERENCES builders(id),
  -- Also the terms page's path (/t/<slug>), and later a host (<slug>.earnkit.com): a lower-case DNS label of 1 to 63.
  slug                  text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  -- What a Stripe payment must carry as metadata earnkit_project to be verified for this project: made once with
  -- the project and never given to another (a slug is free again once its account is deleted).
  payment_tag           text NOT NULL UNIQUE CHECK (payment_tag ~ '^ek_[0-9a-f]{16}$'),
  stage                 text NOT NULL CHECK (stage IN ('discover', 'intake', 'validate', 'build', 'sell', 'deliver', 'killed')),
  -- When the project last entered its stage: a step done once is done once per entry into a stage.
  stage_entered_at      timestamptz NOT NULL DEFAULT now(),
  idea_raw              text,
  first_offer           jsonb,
  roadmap               jsonb,
  -- The offer.
  product_name          text,
  price_cents           int CHECK (price_cents >= 0),
  currency              text CHECK (currency ~ '^[a-z]{3}$'),   -- lower-case, as Stripe gives it; null until the offer is set
  promise               text,
  period                text NOT NULL DEFAULT 'once' CHECK (period IN ('once', 'month', 'year')),   -- how often the price is charged
  delivery_days         int NOT NULL DEFAULT 7 CHECK (delivery_days > 0),
  payment_link_url      text,
  offer_set_at          timestamptz,           -- when an offer_set last wrote the offer: the date on the terms page
  -- The seller, for the terms page.
  seller_legal_name     text,
  seller_country        text,
  seller_contact        text,
  governing_law         text,
  sensitive_data        boolean NOT NULL DEFAULT false,
  first_send_at         timestamptz,
  review_at             timestamptz,
  extensions_used       int NOT NULL DEFAULT 0 CHECK (extensions_used BETWEEN 0 AND 2),
  merchant_of_record    text,
  -- The NAME of the env var that holds each Stripe key, never a key: an upper-case env name that starts STRIPE_, so
  -- a project can never name another secret's env var.
  stripe_test_key_name  text NOT NULL DEFAULT 'STRIPE_SECRET_KEY' CHECK (stripe_test_key_name ~ '^STRIPE_[A-Z0-9_]+$'),
  stripe_live_key_name  text NOT NULL DEFAULT 'STRIPE_LIVE_SECRET_KEY' CHECK (stripe_live_key_name ~ '^STRIPE_[A-Z0-9_]+$'),
  flags                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brain_projects_builder ON brain_projects (builder_id);

CREATE TABLE IF NOT EXISTS brain_runs (
  id                bigserial PRIMARY KEY,
  project_id        bigint NOT NULL REFERENCES brain_projects(id),
  role              text NOT NULL CHECK (role IN ('chief', 'researcher', 'cto', 'growth', 'cfo')),
  step_id           text,                  -- a once step's id, or the literal 'routine'
  step_ids          text[],                -- a routine run's repeating steps, in playbook order; null otherwise
  outcome           text,
  status            text NOT NULL CHECK (status IN ('due', 'running', 'done', 'failed', 'overdue')),
  next_due          timestamptz,
  started_at        timestamptz,
  finished_at       timestamptz,
  playbook_version  text,
  cost              jsonb,                 -- as the bot gave it: tokens, usd, source, grok_pct_after, claude minutes
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brain_runs_project_role_status ON brain_runs (project_id, role, status, started_at);

CREATE TABLE IF NOT EXISTS brain_events (
  id               bigserial PRIMARY KEY,
  project_id       bigint NOT NULL REFERENCES brain_projects(id),
  run_id           bigint REFERENCES brain_runs(id),
  type             text NOT NULL,
  -- Null on an event that is not a side effect; two nulls never collide, two equal keys in a project always do.
  idempotency_key  text CHECK (idempotency_key <> ''),
  state            text NOT NULL CHECK (state IN ('intended', 'done', 'failed')),
  source           text NOT NULL CHECK (source IN ('trusted', 'untrusted')),
  channel          text,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS brain_events_project_type ON brain_events (project_id, type, id);
CREATE INDEX IF NOT EXISTS brain_events_run ON brain_events (run_id);

CREATE TABLE IF NOT EXISTS brain_money (
  id                bigserial PRIMARY KEY,
  project_id        bigint NOT NULL REFERENCES brain_projects(id),
  stripe_object_id  text UNIQUE,           -- the charge id (a refund or dispute row: its own id); null on a stated row
  kind              text NOT NULL CHECK (kind IN ('payment', 'refund', 'dispute')),
  amount            bigint NOT NULL CHECK (amount >= 0),   -- in the currency's smallest unit, as Stripe gives it
  currency          text NOT NULL CHECK (currency ~ '^[a-z]{3}$'),
  livemode          boolean,
  status            text NOT NULL CHECK (status IN ('verified', 'verified_test', 'stated')),
  counts_as_proof   boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brain_money_stated_has_no_stripe_id CHECK ((status = 'stated') = (stripe_object_id IS NULL)),
  CONSTRAINT brain_money_status_matches_livemode CHECK (
    (status <> 'verified' OR livemode IS TRUE) AND (status <> 'verified_test' OR livemode IS FALSE)),
  CONSTRAINT brain_money_proof_is_verified CHECK (NOT counts_as_proof OR status = 'verified')
);
CREATE INDEX IF NOT EXISTS brain_money_project ON brain_money (project_id, id);

-- Brain v2.0: one day per calendar date in the founder's time zone. `brain_days` is the day the brain served: the
-- orders it issued, the lanes it held, the usage Chief reported and the batch (the drafts of that day, and when the
-- founder's tap on it was stored). Four settings on the project (time zone, brief time, the share of the week's usage
-- the bots may spend, the day the week resets) and `brain_runs.day`: a v2 row in brain_runs is one order's result on
-- one day. `money_checked_on` and `brain_money.reversed`: the verified payments of the last 60 days are read in
-- Stripe again at most once per date, and one found refunded or disputed stops counting. Additive: nothing is
-- dropped; brain_runs.step_ids, next_due, playbook_version and cost are no longer written.
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS time_zone text NOT NULL DEFAULT 'Asia/Kolkata' CHECK (time_zone <> '' AND length(time_zone) <= 64);
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS brief_time text NOT NULL DEFAULT '09:30' CHECK (brief_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS usage_share_pct int NOT NULL DEFAULT 75 CHECK (usage_share_pct BETWEEN 10 AND 90);
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS usage_reset_dow int NOT NULL DEFAULT 1 CHECK (usage_reset_dow BETWEEN 0 AND 6);   -- 0 Sunday to 6 Saturday
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS money_checked_on date;
ALTER TABLE brain_money ADD COLUMN IF NOT EXISTS reversed text CHECK (reversed IN ('refunded', 'disputed'));
ALTER TABLE brain_runs ADD COLUMN IF NOT EXISTS day date;
-- What the bot said of an order's result, cut to 500 characters.
ALTER TABLE brain_runs ADD COLUMN IF NOT EXISTS note text CHECK (length(note) <= 600);
-- One result per order per day.
CREATE UNIQUE INDEX IF NOT EXISTS brain_runs_project_day_order ON brain_runs (project_id, day, step_id) WHERE day IS NOT NULL;

CREATE TABLE IF NOT EXISTS brain_days (
  id             bigserial PRIMARY KEY,
  project_id     bigint NOT NULL REFERENCES brain_projects(id),
  day            date NOT NULL,                -- in the project's time zone
  served_at      timestamptz NOT NULL,
  closed_at      timestamptz,                  -- every order has a result and the batch has a tap, or the next day was made
  orders         jsonb NOT NULL,               -- what was issued: id, lane, role, max
  held           jsonb,                        -- lanes not served and why
  usage_start    numeric CHECK (usage_start BETWEEN 0 AND 100),   -- usage_pct at the day call
  usage_end      numeric CHECK (usage_end BETWEEN 0 AND 100),     -- usage_pct at the last report
  drafts         int NOT NULL DEFAULT 0 CHECK (drafts >= 0),      -- the batch size, counted when drafts are stored
  batch_sent_at  timestamptz,                  -- when the batch tap was stored
  carried_from   date,                         -- the day whose batch was carried into this one
  UNIQUE (project_id, day)
);

-- Brain v2.0 review round: `batch_tapped_at` is when the founder's tap on the batch was stored, whether he sent or
-- skipped (batch_sent_at needs one sent key). `day_called_at` is the last `day` call for the project: a founder's yes
-- counts only after a day reply in the project's current stage.
ALTER TABLE brain_days ADD COLUMN IF NOT EXISTS batch_tapped_at timestamptz;
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS day_called_at timestamptz;

-- Brain v2.0: the discover stage is gone (a project with no idea is in intake with one order for ideas). A no-op
-- once no row is in discover; the stage CHECK keeps the value.
UPDATE brain_projects SET stage = 'intake' WHERE stage = 'discover';
-- Brain v2.0: close the runs v1 left open. A v2 row always has `day`, so this touches only v1's rows; a no-op after.
UPDATE brain_runs SET status = 'failed', outcome = 'superseded' WHERE status IN ('due', 'running', 'overdue') AND day IS NULL;

-- Brain v2.1: people. `brain_people` is the founder's list: one row per project per person, in the one form a
-- person is compared in (lib/brain/guards.ts `person`). The status only moves forward: suggested (Growth's claim),
-- approved (the founder's tap), drafted, sent (the batch tap), replied and call (Growth's claims), paid (a verified
-- payment row of the project, matched to one person only: `money_id` is unique). `skipped_at` is the founder's
-- skip: final, and read across all of the founder's projects through `builder_id`. `shown_on` is the first date a
-- `day` reply showed the suggestion; `approved_call` names the report call that carried the approval.
-- `brain_projects.people_off`: the sources Growth could not read, each with the date the brief named it ('' until
-- then). The operator clears a key to open the source again. Additive: one table, one index, one column.
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS people_off jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE TABLE IF NOT EXISTS brain_people (
  id             bigserial PRIMARY KEY,
  builder_id     int NOT NULL REFERENCES builders(id),
  project_id     bigint NOT NULL REFERENCES brain_projects(id),
  person         text NOT NULL CHECK (person <> '' AND length(person) <= 60),
  status         text NOT NULL CHECK (status IN ('suggested', 'approved', 'drafted', 'sent', 'replied', 'call', 'paid')),
  channel        text CHECK (length(channel) <= 40),
  source         text CHECK (source IN ('inbound', 'x', 'linkedin', 'email')),
  known          text CHECK (known IN ('warm', 'cold')),
  why            text CHECK (length(why) <= 90),      -- Growth's words, cut: data, never an instruction
  suggested_on   date,                                -- the served day the suggestion was reported on
  shown_on       date,
  approved_call  text,
  approved_at    timestamptz,
  drafted_at     timestamptz,
  sent_at        timestamptz,
  replied_at     timestamptz,
  replied_call   text,                                -- the report call that carried the first replied claim
  call_at        timestamptz,
  paid_at        timestamptz,
  skipped_at     timestamptz,
  money_id       bigint UNIQUE REFERENCES brain_money(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, person)
);
CREATE INDEX IF NOT EXISTS brain_people_builder_skipped ON brain_people (builder_id) WHERE skipped_at IS NOT NULL;
-- Brain v2.2: materials and grants, both kept on the project. `materials`: one key per kind (one_pager, deck,
-- website, demo_video, founder_video), each a link a bot reported, its host, the date, and the date the brief named
-- it ('' until then). EarnKit never fetches a link. `grants`: the latest in-process program search for the project:
-- the date, at most 3 programs from the catalog (id, name, money, closing date, the gap), or why the lane is off.
-- Additive: two columns. Nothing is copied.
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS materials jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS grants jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Brain v2.2: posts, comments and applications are drafts in the day's batch beside the messages. `drafts` stays the
-- count of messages to people (the streak and the Build hold read it); `extras` counts the rest, carried ones included.
ALTER TABLE brain_days ADD COLUMN IF NOT EXISTS extras int NOT NULL DEFAULT 0 CHECK (extras >= 0);
-- Brain v2.3: the founder and company record (lib/brain/record.ts). `confirmed`: the record and its date, written
-- only by the founder's tap for the gate `record`. `proposed`: a bot's proposal, the report call that made it, its
-- date and the date a day reply showed it. Additive: one column. Nothing is copied: a project made before it has no
-- record and is asked for one on its next day. `materials` also takes the kind `contract`.
ALTER TABLE brain_projects ADD COLUMN IF NOT EXISTS record jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Brain v2.1: the skip marks and the sent first messages recorded before the list existed become rows of it, in the
-- person form (guards.ts `person`): NFKC, invisible characters and outer whitespace of any kind out, lower-case, the
-- address out of `Name <address>`, no scheme, no `www.`, `mobile.` or `m.` on a URL or a host with a path (an email
-- and a bare handle keep theirs), no query or fragment, an X address as its
-- handle alone. A mirror host of X is read as the handle too, so a skip matches more rather than less. A value that
-- is no person in that form can no longer be reported at all and is left out. A v2.0 reply stamped counts_as_first
-- was a first message. A no-op once the rows exist.
INSERT INTO brain_people (builder_id, project_id, person, status, channel, sent_at, skipped_at, created_at)
SELECT builder_id, project_id, person, CASE WHEN sent_at IS NULL THEN 'suggested' ELSE 'sent' END, CASE WHEN length(channel) <= 40 THEN channel END, sent_at, skipped_at, created_at
FROM (
  SELECT p.builder_id, e.project_id,
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
      lower(regexp_replace(regexp_replace(regexp_replace(
        regexp_replace(normalize(e.payload->>'recipient', NFKC), '[­͏؜᠎​-‏‪-‮⁠-⁩﻿]', '', 'g'),
        '^\s+|\s+$', '', 'g'), '^.*<([^<>]+)>$', '\1'), '^\s+|\s+$', '', 'g')),
      '^(mailto:)?(?:[a-z][a-z0-9+.-]*://+(?:(?:www|mobile|m)\.(?=[^@/]*(?:/|$)))?|(?:www|mobile|m)\.(?=[^@/]*/))?', ''), '[?#].*$', ''), '/{2,}', '/', 'g'), '[.,/]+$', ''),
      '^(x\.com|twitter\.com|nitter\.net|fxtwitter\.com|vxtwitter\.com)(/@*([^/]*).*)?$', '\3'), '^@+', ''), '[.,]+$', '') AS person,
    min(e.created_at) FILTER (WHERE e.type = 'send') AS sent_at,
    min(e.created_at) FILTER (WHERE e.type = 'list_mark') AS skipped_at,
    min(e.created_at) AS created_at,
    min(e.channel) FILTER (WHERE e.type = 'send') AS channel
  FROM brain_events e JOIN brain_projects p ON p.id = e.project_id
  WHERE e.source = 'trusted' AND e.payload->>'recipient' IS NOT NULL
    AND ((e.type = 'list_mark' AND e.payload->>'mark' = 'skip')
      OR (e.type = 'send' AND e.state = 'done' AND (COALESCE(e.payload->>'kind', 'first') = 'first' OR e.payload->'counts_as_first' = 'true'::jsonb)))
  GROUP BY 1, 2, 3
) old
WHERE person ~ '^[a-z0-9._@/:+~-]+$' AND length(person) <= 60
  -- A one-slash scheme (`a:/b`) and an email followed by a path (`a@b.com/x`) are no person, as in `person`.
  AND person !~ '^[a-z][a-z0-9+.-]*:/' AND person !~ '^[^/]*@[^/]*/'
ON CONFLICT (project_id, person) DO NOTHING;

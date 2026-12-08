# Brain v1: design

Date: 2026-12-08. Owner: Jenil. Branch `v1-brain`, base 067a2cec (main, v3.9.5). Flag: `brain`, off by default.
Sources: `docs/earnkit-v1/master-plan.md` (v4/v5), `v03-decisions-spec.md`, `playbook/`, the full-build kickoff
prompt (master plan section 9), and the owner's rulings in the 2026-12-08 session (listed under "Owner rulings").

## Intent and why

EarnKit today matches builders to grants (`find`, `track`, `record`, `screen`). It has no revenue and no
applications. The owner's bot team (Chief, Researcher, CTO, Growth, CFO on Grok Bot) can do a founder's work, but the
bots lose state, act twice, skip runs, send things nobody approved, and nobody can prove what earned money.

The brain is the shared record and the playbook server behind such a bot team. A bot calls `checkin(role)`, does the
one step it gets, and calls `report`. The founder's own agent is the hands and pays for the work. The brain holds
projects, runs, events and money, serves each role its step, records the founder's approvals, and counts only
payments it looked up in Stripe itself.

Test order: the owner is user 1, with EarnKit itself as the idea (buyer: a founder who has a skill, clients or a
hackathon build and no way to sell it). The first outside founder is user 2. Launch only after both runs are clean.

## Goals

1. Every bot works from one state and one playbook: `checkin` returns exactly one step for the role and stage.
2. A retry never acts twice: side-effect events go `intended` then `done` under a unique key.
3. Inbound text never steers a bot: it is stored `untrusted` and never reaches the instruction field.
4. No stage change, send, post, refund request or deploy is recorded without the founder's logged yes.
5. A payment is `verified` only when the brain fetched it from Stripe as succeeded.
6. A skipped run is visible: the next Chief checkin names it.
7. `find`, `track`, `record` and `screen` are untouched; with the flag off the tool list is identical.

## Non-goals (v1)

Bot setup and wiring, the bot-team template, LinkedIn or email automation, pricing, Stripe Connect, webhooks, a
cron heartbeat, automated cost pulls, an admin view.

## Anti-goals

- The brain moving money, creating charges or refunding. It has no code path for it.
- The brain storing a buyer's or client's private content (see "Privacy rule").
- Calling the brain a lock. It sees only what a bot reports. It is a record and a checklist; the founder's own tap
  on a Send card is the lock. Docs and tool text say "records" and "refuses to record", never "prevents".

## Owner rulings (2026-12-08 session)

1. Lighter Phase B: verify a reported payment, the `money` tool, missed runs. The payment-link scan, the refund and
   dispute re-check and the weekly cost line wait for the first real payment (deferred items D1 to D3 in the ledger).
2. Sends carry a `channel`. The founder may send by hand on any channel; the list and template checks are the same.
3. Privacy rule (below).
4. Roles are a parameter, so one bot can run all five roles. A project belongs to the founder, not to one bot.
5. The owner's own project is EarnKit itself. User 2's intake can run on the owner's bots first.

## Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| A. Beside the product: `lib/brain/`, three tools on the same MCP server, behind the `brain` flag | Reuses OAuth, rate limits, the database and deploy. Adds surface to a large codebase | Picked: the master plan asks for it, cost stays flat, and the owner/test flag preview lets both test users in with the flag off for the public |
| B. A separate service and MCP endpoint | Clean split, but a second Railway service, second sign-in and second deploy | Rejected: cost must stay flat and setup for user 2 must be one connector |
| C. No brain code yet; a notes file the bots share | Zero build | Rejected: the owner already ran this and hit lost state, double sends and silent skips |

## Design

### Tables (additive, `CREATE TABLE IF NOT EXISTS`)

My call: the four tables are named `brain_projects`, `brain_runs`, `brain_events`, `brain_money`. The schema has 35
tables and "project" already means a builder's repo there (`project_reports`). The kickoff names them without the
prefix; say so if you want the bare names.

- `brain_projects`: id, builder_id (the founder), slug (unique), stage (`discover|intake|validate|build|sell|deliver|killed`),
  idea_raw, first_offer jsonb, roadmap jsonb, offer fields (product name, price cents, currency, promise, delivery
  days default 7, payment link URL), seller fields for the terms page (legal name, country, contact, governing law),
  sensitive_data bool, first_send_at, review_at, extensions_used (0 to 2), merchant_of_record, stripe_key_ref (the
  NAME of the test and live env vars, never a value), flags jsonb, created_at.
- `brain_runs`: id, project_id, role (`chief|researcher|cto|growth|cfo`), step_id, outcome, status
  (`due|running|done|failed|overdue`), next_due, started_at, finished_at, playbook_version, cost jsonb (tokens, usd,
  source, plus whatever the bot can read: Grok percent before and after, Claude minutes).
- `brain_events`: id, project_id, run_id, type, idempotency_key, state (`intended|done|failed`), source
  (`trusted|untrusted`), channel, payload jsonb, created_at. UNIQUE (project_id, idempotency_key).
- `brain_money`: id, project_id, stripe_object_id (UNIQUE, null for `stated`), kind (`payment|refund|dispute`),
  amount, currency, livemode, status (`verified|verified_test|stated`), counts_as_proof, created_at. My call: the
  column is `stripe_object_id`, not `stripe_event_id`, because with no webhook there is no Stripe event; it holds the
  charge id (a payment intent or checkout session is resolved to its charge so one payment is one row).

### Tools (all need a signed-in founder; all refuse with the flag off by not existing)

- `checkin({ role, project?, idea? })`. With no project yet, a Chief checkin with `idea` (text, or "none") creates
  one: an idea starts at `intake`, "none" at `discover`. Otherwise returns: `instruction` (one playbook step),
  `step_id`, `limits`, `next_due`, `playbook_version`, `pending_gates` ("remind the founder in the daily brief"),
  and for Chief `overdue` ("tell the founder in the daily brief: Growth missed its run"). Writes a `checkin` event
  with the playbook version.
- `report({ role, project, step_id, outcome, events, cost })`. Stores the run and its events and returns one result
  per event: `stored`, `duplicate: true`, or `rejected` with a reason.
- `money({ project })`. Read-only list and totals by status.

### Playbook serving

- The playbook is copied to `apps/frontend/lib/brain/playbook/` (v0.6, one global version read from README.md).
- Headings `### <stage> · <Role>` appear in several files for the same stage and role. The loader merges them in the
  file order the README table gives for that role and stage. Every step line in the repo copy ends with a tag holding a
  fixed id, for example `{#validate-growth-cards daily}`. The id never changes when steps are added or reordered,
  so a playbook edit never makes a finished step look unfinished (sell.md also numbers two steps "5"). A step with
  no tag fails the loader's test.
- My call: "one step" needs to know which steps repeat. The tag may add `daily` or `weekly`; an id alone
  means once. `checkin` returns the first once-step with no done run; then the first repeating step not done in its
  current period; then "nothing due" with `next_due`. I tag each step in the repo copy from its own words ("Each
  day", "Weekly"); the owner reviews the tags.
- The repo copy also fixes three stale lines: the cron heartbeat (now Chief checkin), "create the other two bots"
  (now five roles, one or more bots), and X-only sends (now `channel`).

### Step hold and usage rule (added 2026-12-08 after the owner's edge-case review)

- Step hold: a checkin opens a run with status `running`. A second checkin for the same project and role while that
  run is younger than 2 hours returns the same step with `already_running: true`, so two bots never take one step.
- Usage rule: a report's cost may carry `grok_pct_after`. When the latest value reported for the project this week
  is 75 or more, `checkin` answers "nothing due: usage is at 75 percent" to non-essential callers. Essential: Chief,
  Growth, Researcher in `discover`, CTO in `build`, CFO on a day with a new money row. The brain cannot read usage
  itself; it only knows what a bot reported.

### Rules in code

1. Idempotency: a repeated `intended` key returns `duplicate: true` and writes nothing. `done` or `failed` with no
   prior `intended` is rejected.
2. Untrusted: an event with `source: untrusted` is stored as data. `instruction` is built only from playbook text and
   brain constants. A side-effect event (`send`, `post`, `refund_request`, `deploy`) must name a `basis`: a trusted
   event id. A basis that is missing or untrusted is rejected.
3. Gates: a `stage_change` event is stored only if a trusted `founder_yes` event for that gate exists (it carries the
   founder's own words). A gate asked and not answered shows in every checkin as pending.
4. Send guard: a `send` event is stored only if (a) `legal_review_logged` exists for the project, (b) the recipient
   has a `list_mark` of `go`, or `warm_intro` for an intro note to an approved mutual contact, and (c) the payload
   names a `template_approved` version. Each refusal says which check failed. `channel` is required
   (`x_dm|x_reply|email|whatsapp|linkedin|other`).
5. Privacy rule: untrusted text is stored as an excerpt of at most 500 characters after the existing secret scrub.
   A project with `sensitive_data` true gets the privacy minimum in its limits, and its change to `build` is stored
   only after a `privacy_review_logged` event.

### Money

- One small Stripe read client (`fetch`, no new dependency) with three reads: charge, payment intent, checkout
  session. Tests use recorded fixtures and never call Stripe.
- `payment_reported` with an id: try the project's test key name, then its live key name. Succeeded and test gives
  `verified_test`; succeeded and live gives `verified` (only this can set `counts_as_proof`); not found or not
  succeeded is rejected with a reason. Without an id it is `stated`. Idempotent on the charge id.
- Key names default to `STRIPE_SECRET_KEY` and `STRIPE_LIVE_SECRET_KEY`. Values are never logged or returned.

### Missed runs

No cron. Each `report` sets the role's `next_due` from the cadence table. A Chief checkin marks any run past
`next_due` by more than 2 hours as `overdue` and returns it.

### Terms page

- `/t/<slug>` renders the seven legal items from the project's fields, labeled "pre-sale: charge before building,
  deliver in 7 days". Any missing field, an unknown slug or the flag off is a 404. No `[...]` can render: the page
  is built from fields, never from the starting text with holes.
- `proxy.ts` rewrites `<slug>.earnkit.com/` to `/t/<slug>`. The path works at once; the subdomain needs a wildcard
  DNS record and a wildcard domain on Railway (owner step).

## Left to the builder

Module split inside `lib/brain/`, exact zod shapes, reply wording (short, no em dashes, per the copy rules), the
cadence table as data, test layout beside each module.

## Owner steps before the flag goes on (none are code)

1. Set `STRIPE_SECRET_KEY` and `STRIPE_LIVE_SECRET_KEY` on Railway if not already there (restricted, read-only).
2. Wildcard DNS and Railway domain for `*.earnkit.com`, or use the `/t/<slug>` path.
3. Review the step tags in the playbook copy.
4. Mark user 2's install as a test account so it gets the flag preview.

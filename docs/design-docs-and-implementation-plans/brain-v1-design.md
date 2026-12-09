# Brain v1: design

Date: 2026-12-08. Owner: Jenil. Branch `v1-brain`, base 067a2cec (main, v3.9.5). Flag: `brain`, off by default.
Corrected 2026-12-09 to match what was built; every change is listed under "Changed during the build" at the end.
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
5. A payment is `verified` only when the brain fetched it from Stripe itself as succeeded and captured, and it is
   tagged for the project.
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
| A. Beside the product: `lib/brain/`, three tools on the same MCP server, behind the `brain` flag | Reuses OAuth, rate limits, the database and deploy. Adds surface to a large codebase | Picked: the master plan asks for it, cost stays flat, and a list of GitHub account ids (`EARNKIT_BRAIN_GITHUB_IDS`) lets both test users in with the flag off for the public |
| B. A separate service and MCP endpoint | Clean split, but a second Railway service, second sign-in and second deploy | Rejected: cost must stay flat and setup for user 2 must be one connector |
| C. No brain code yet; a notes file the bots share | Zero build | Rejected: the owner already ran this and hit lost state, double sends and silent skips |

## Design

### Access

`brain` is on for a request when `EARNKIT_FLAGS` names it, or when the caller's installation is linked to a builder
whose numeric GitHub account id is on the env list `EARNKIT_BRAIN_GITHUB_IDS`. It is not a preview flag: the
owner/test preview can be earned by a client name, and a client name must never turn the brain tools on. A login is
not used either, because a login can be renamed and registered again by someone else. With `brain` off for the
caller the three tools do not exist and the tool list is identical to base.

### Tables (additive, `CREATE TABLE IF NOT EXISTS`)

My call: the four tables are named `brain_projects`, `brain_runs`, `brain_events`, `brain_money`. The schema has 35
tables and "project" already means a builder's repo there (`project_reports`). The kickoff names them without the
prefix; say so if you want the bare names.

- `brain_projects`: id, builder_id (the founder), slug (unique), payment_tag (unique, `ek_` and 16 hex characters,
  never reissued), stage (`discover|intake|validate|build|sell|deliver|killed`), stage_entered_at, idea_raw,
  first_offer jsonb, roadmap jsonb, offer fields (product name, price cents, currency, promise, period, delivery
  days default 7, payment link URL, offer_set_at), seller fields for the terms page (legal name, country, contact,
  governing law), sensitive_data bool, first_send_at, review_at, extensions_used (0 to 2), merchant_of_record, the
  NAMES of the test and live Stripe key env vars (`stripe_test_key_name`, `stripe_live_key_name`; never a value,
  and no tool can write them), flags jsonb, created_at.
- `brain_runs`: id, project_id, role (`chief|researcher|cto|growth|cfo`), step_id (a once step's id, or `routine`),
  step_ids (a routine's steps), outcome, status (`due|running|done|failed|overdue`), next_due, started_at,
  finished_at, playbook_version, cost jsonb (tokens, usd, source, plus whatever the bot can read: Grok percent
  before and after, Claude minutes).
- `brain_events`: id, project_id, run_id, type, idempotency_key, state (`intended|done|failed`), source
  (`trusted|untrusted`), channel, payload jsonb, created_at. UNIQUE (project_id, idempotency_key).
- `brain_money`: id, project_id, stripe_object_id (UNIQUE, null for `stated`), kind (`payment|refund|dispute`),
  amount, currency, livemode, status (`verified|verified_test|stated`), counts_as_proof, created_at. My call: the
  column is `stripe_object_id`, not `stripe_event_id`, because with no webhook there is no Stripe event; it holds the
  charge id (a payment intent or checkout session is resolved to its charge so one payment is one row).

### Tools (all need a signed-in founder; all refuse with the flag off by not existing)

- `checkin({ role, project?, idea?, name?, new_project?, reference_for? })`. With no project yet, a Chief checkin
  with `idea` (text, or "none") creates one: an idea starts at `intake`, "none" at `discover`. A founder has at most
  3 live projects and 10 in all. Otherwise it returns `instruction` (one once step, or the role's routine),
  `step_id`, `step_ids`, `run_id`, `standing`, `reference`, `limits`, `next_due` (with `more_now` when more waits),
  `playbook_version`, `project` (slug, stage, payment tag), `pending_gates` ("remind the founder in the daily
  brief"), `blocked`, and for the Chief `overdue` ("tell the founder in the daily brief: Growth missed its run") and
  `cost_this_week`. A served step writes a `checkin` event with the playbook version; a "nothing due" answer writes
  one that says so. `reference_for` with a step id returns that step's full reference text and opens no run.
- `report({ role, project?, run_id?, step_id?, outcome?, note?, events?, cost?, report_key? })`. Stores the events
  and returns one result per event: `stored`, `duplicate: true`, or `rejected` with a reason. Without `outcome` it
  is a progress report: the events are stored and the run stays open. With `outcome` and `run_id` (or `step_id`) it
  is a closing report: it ends that run and stores outcome, note and cost. With neither id it is outside a step and
  closes no run. `report_key` names the report: a retry with the same key writes nothing twice. `help: true` returns
  the full event table and records nothing.
- `money({ project? })`. Read-only list and totals by status and currency, and `verified_payments` (payments that
  count as proof, not buyers).

### Playbook serving

- The playbook is copied to `apps/frontend/lib/brain/playbook/` (v0.6, one global version read from README.md).
- Headings `### <stage> · <Role>` appear in several files for the same stage and role. The loader merges them in the
  file order the README table gives for that role and stage. Every step line in the repo copy ends with a tag holding a
  fixed id, for example `{#validate-growth-cards daily}`. The id never changes when steps are added or reordered,
  so a playbook edit never makes a finished step look unfinished (sell.md also numbers two steps "5"). A step with
  no tag fails the loader's test.
- My call: "one step" needs to know which steps repeat. The tag may add `daily` or `weekly`; an id alone
  means once. I tag each step in the repo copy from its own words ("Each day", "Weekly"); the owner reviews the
  tags (`playbook/TAGS.md`).
- The routine. `checkin` returns the first once-step with no done run since the project entered its stage, alone.
  When no once-step is left (or the next one is blocked), it returns the role's due repeating steps together as one
  routine: one run, `step_id` `routine`, the steps numbered in `instruction`, one report. Daily steps are due when
  the last done routine started 20 or more hours ago and was reported 4 or more hours ago; a weekly step when not
  done in the last 6.5 days. Then "nothing due" with `next_due`.
- A step or routine reported `blocked` waits 20 hours and never counts as done.
- `next_due` is now, with `more_now: true`, while the role has another once step or a due routine waiting.
  Otherwise it follows the role's cadence: the most frequent of the README cadence table and the role's own steps.
- A step is served with the reference text it leans on (the `##` sections of its own file and of the files it
  names), capped at 12,000 characters; `reference_for` returns one step's full text, capped at 30,000.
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

1. Idempotency: a side effect (`send`, `post`, `refund_request`, `deploy`) carries a key and a state. A repeated
   `intended` key returns `duplicate: true` and writes nothing. `done` or `failed` with no prior `intended` is
   rejected. The loop: checkin, report `intended` with no outcome, act, report `done` with the outcome.
2. Untrusted: an event with `source: untrusted` is stored as data. `instruction` is built only from playbook text and
   brain constants. An event whose type reads as inbound text (`inbound_`, `reply_`, `dm_`, `message_`, `email_`,
   `comment_`, `mention_`, or ending `_received`) is stored `untrusted` whatever the bot said. An approval or a side
   effect from an untrusted source is rejected. A `post`, `refund_request` or `deploy` must name a `basis`: the id
   of a trusted `founder_yes` whose gate is that action's own (`post`, `refund`, `deploy`), at most 7 days old; the
   standing OK (`standing_ok`) covers a deploy only. A basis that is missing, untrusted or for another gate is
   rejected.
3. Gates: a `stage_change` event is stored only if a trusted `founder_yes` for that move's gate (`<from>><to>`)
   exists since the project entered its stage (it carries the founder's own words). A gate asked and not answered
   shows in every checkin as pending. A move out of `killed` is refused while the founder has 3 live projects.
4. Send guard: a `send` event is stored only if (a) `legal_review_logged` exists for the project, (b) the recipient
   has a `list_mark` of `go`, or `warm_intro` for an intro note to an approved mutual contact, and (c) the payload
   names a `template_approved` version. Each refusal says which check failed. `channel` is required
   (`x_dm|x_reply|email|whatsapp|linkedin|other`). At most 25 first messages are recorded per project per day; a
   follow-up or reply to a person never sent to counts as a first message.
5. Privacy rule: every plain event's text is stored as an excerpt of at most 500 characters after the existing
   secret scrub, whatever its source. A project with `sensitive_data` true gets the privacy minimum in its limits,
   and its change to `build` is stored only after a `privacy_review_logged` event.

### Money

- One small Stripe read client (`fetch`, no new dependency) with three reads: charge, payment intent, checkout
  session. Tests use hand-written fixtures and never call Stripe.
- `payment_reported` with an id: try the project's test key name, then its live key name. The payment must carry the
  project's payment tag as metadata `earnkit_project` (on the charge, its payment intent or the reported checkout
  session); a payment link's metadata reaches the session only, so the bot reports the session id. Only captured
  money counts, at the captured amount. Succeeded and test gives `verified_test`; succeeded and live gives
  `verified` (only this can set `counts_as_proof`); not found, not succeeded, not captured, refunded, disputed or
  not tagged is rejected with a reason. Without an id it is `stated`. Idempotent on the charge id.
- One-time payments only in v1: a subscription checkout is rejected, and `offer_set` refuses a price charged each
  month or year. The `period` column keeps `once|month|year`, so recurring prices need no migration later.
- Key names default to `STRIPE_SECRET_KEY` and `STRIPE_LIVE_SECRET_KEY`. Values are never logged or returned.

### Missed runs

No cron. Each closing `report` sets the role's `next_due`. A Chief checkin lists a role as having missed its run
when its last reported run's `next_due` is more than 2 hours past with nothing after it, when a run it opened more
than 2 hours ago was never reported (that run is marked `overdue`), or when it runs daily and has no run 26 hours
into the stage. A role that checked in and was answered "nothing due" showed up: it is expected again one cadence
later. A role the usage rule stops has missed nothing.

### Terms page

- `/t/<slug>` renders the seven legal items from the project's fields, labeled "Pre-sale: charge before building,
  deliver in N days" with the project's own N. Any missing field, an unknown slug or a killed project is a 404. No
  `[...]` can render: the page is built from fields, never from the starting text with holes.
- The path only. v1 rewrites no host: `<slug>.earnkit.com` would also answer the sign-in and tool routes under a
  founder's name, so it waits for wildcard DNS and an edge rule (deferred item D4).
- No flag check: the page is for a buyer, who is not a caller. A project has a page once a role has reported every
  field with `offer_set`, which needs the brain tools.
- The page is public and on EarnKit's domain, so what a seller may put on it is narrow: plain Latin text, no web
  address, no brand word, an email address as the only contact, ten currencies, a `buy.stripe.com` payment link,
  delivery in 1 to 30 days. It carries no site header, install button or site footer: one line says EarnKit hosts
  the page and is not the seller. The site's own 404 and unavailable pages keep the header.

## Left to the builder

Module split inside `lib/brain/`, exact zod shapes, reply wording (short, no em dashes, per the copy rules), the
cadence table as data, test layout beside each module.

## Owner steps before the tools are turned on (none are code)

1. Set `EARNKIT_BRAIN_GITHUB_IDS` on Railway to the owner's numeric GitHub account id (later add user 2's, comma
   separated).
2. Confirm `STRIPE_SECRET_KEY` and `STRIPE_LIVE_SECRET_KEY` are set on the Railway service as restricted, read-only
   keys (charges, payment intents, checkout sessions: read).
3. When creating a payment link in Stripe, add metadata `earnkit_project=<the project's payment tag>`; `checkin`
   shows the tag.
4. Review the step tags and wording decisions in `lib/brain/playbook/TAGS.md`.
5. One-time legal review of the terms page text before the first send.
6. Run `pnpm db:migrate` on deploy as usual (four new tables).

## Changed during the build

Each line is one change from the design as first written (2026-12-08).

- Access: `brain` left `PREVIEW_FLAGS`. It is on by `EARNKIT_FLAGS` or by `EARNKIT_BRAIN_GITHUB_IDS` (numeric
  GitHub account ids), never by the preview, a client name or a login. "Mark user 2 as a test account" is gone.
- `checkin` serves one-time steps one at a time and a role's due repeating steps together as one routine.
- `checkin` returns reference text with a cap, and `reference_for` for one step's full text.
- A blocked step or routine waits 20 hours; `more_now` says more is waiting.
- `report`'s `outcome` is optional: a progress report stores events and leaves the run open; a closing report names
  the run it ends. `report_key` makes a whole report repeat-safe. `help: true` returns the event table.
- The basis of a post, refund request or deploy is a `founder_yes` for that action's own gate, not any trusted
  event.
- Inbound-looking event types are stored untrusted whatever the bot said, and all plain text is cut to 500
  characters, not only untrusted text.
- A follow-up or reply to a person never sent to counts toward the 25 first messages a day.
- A payment must carry the project's payment tag (`brain_projects.payment_tag`, new) and be captured.
- One-time prices only: `offer_set` refuses month and year, and a subscription checkout is rejected.
- The `money` tool counts `verified_payments`, not customers.
- Missed runs: three cases, a marker row per gap, and a "nothing due" checkin counts as the role showing up.
- The terms page is the path only (no host rewrite in `proxy.ts`), does not read the flag, takes an email contact
  only, and carries no site chrome. An offer change after the first send needs a fresh `founder_yes`.
- A founder has at most 3 live projects and 10 in all; a slug that reads as an official or payment address is
  refused.
- New columns: `payment_tag`, `stage_entered_at`, `period`, `offer_set_at`, two Stripe key-name columns in place of
  `stripe_key_ref`, and `brain_runs.step_ids`.
- The Stripe fixtures are hand-written, not recorded.
- Second review pass: a role with no timed cadence that still has a once step gets a `next_due` (never null); the
  tag is checked before anything is said about a session or intent; a failed brain lookup is a retryable 503; the
  site header is a layout slot that is empty only where a terms page renders.

## v1.1: loop fixes (2026-12-09)

The owner ran the first real test with EarnKit itself as the project. Five things broke the loop. An audit that drove the loop end to end then found eleven more (A to K). All are fixed in one branch. No table changes. No new tool. Playbook version 0.7.

### The five from the owner's test

1. Own brand name. `earnkit` and `earnkit-dogfood` were refused for the owner. Now an EarnKit owner account may use EarnKit's own names (`OWN_BRAND_WORDS`: earnkit, tokenfi) in a project name. An owner account is a builder whose numeric GitHub account id is on `EARNKIT_OWNER_GITHUB_IDS`. Payment brands, trust words and infrastructure labels stay refused for the owner too. Everyone else gets one line that says to pick another name.
2. Steps branch. The Chief reports the idea's class in an event `intake_classified` (payload `kind`: `master_plan`, `vague` or `narrow`). It is kept on the project in `flags.intake_kind`. A step's tag may say `only=<classes>`. `checkin` serves a step only to a project of a listed class. With no class yet, `checkin` stops at the first such step and asks for the class. A report that ends the classify step done without a class is refused and nothing in it is written.
3. Check-in beside report. The close of a run was already one statement in one transaction under the founder and project row locks, so there was no race in the database. The bot called the two tools at once and `checkin` won the lock. Now: the tool text says to wait for `report`; a run with an outcome is never held, whatever its status; a held reply says the run is still open and to wait for `report`; a report with an outcome that names no run says which run is still open.
4. Who does a check. In the playbook each intake check names its role, in the step text. No tag and no reply field carry it (the review removed the unenforced `who=` tag). Check 1 (proven pain) is the Researcher's and check 3 (100 buyers on X) is Growth's. The Chief hands them over and waits. "Unknown" is allowed only after the role tried, with its searches listed.
5. Vague steps. "Find public facts yourself" now names four facts, where to look and what done means. The vague step, the Researcher step and the Growth step were rewritten the same way.

### The eleven from the audit

- A. An owner account may name EarnKit in `offer_set` texts. Stripe and PayPal stay refused for everyone.
- B. An idea over 4,000 characters is refused with a line that says the limit.
- C. A `done` or `failed` report on a run reported `blocked` is accepted. It replaces the outcome and the wait ends.
- D. A nothing-due reply gives the real time the next step is served (`dueAt`), not the cadence. The usage stop keeps its old answer.
- E. Any stage may move to `killed` on a founder yes for `<stage>>killed`. The `killed` step is done once and the project then rests. A founder whose projects are all stopped gets the no-project answer with the stopped ones named.
- F. A checkin that carries an idea while a project runs says the idea was not stored and how to start another. The move from `discover` to `intake` carries `payload.idea`, stored as `idea_raw`.
- G. A step reported `failed` waits 1 hour, doubled for each failure in a row, at most 20 hours. The reply says the real time.
- H. The Chief reply has `not_done`: one line naming the roles with a once step not done.
- I. The move from `intake` to `validate` is refused until every once step the CTO, Researcher and Growth have in intake has a done run. The reason names the missing ones. In `intake` the Researcher and the CTO are essential, so the usage stop does not hold the move up.
- J. The exits stay the founder's yes alone. `validate` to `build` with no verified payment, and `sell` to `deliver` with fewer than 10 verified payments, add one warning line.
- K. A send of kind `reply` may go to a person the founder marked `warm_intro` once an inbound event from an earlier report names them in `from`, `sender` or `author`. A person with no mark is still refused, and so is skip: a bot reports the inbound event, so it alone opens nothing. The 25 a day rule is unchanged.

### From the code review

- A stopped project comes back at `validate` only if it had reached `validate` before. One stopped in `discover` or `intake` starts again as a new project.
- With no class on the project, a nothing-due reply says come back in one hour.
- Only the Chief reports `intake_classified`. A new class closes the open runs of steps that no longer apply.
- A done or failed report reopens a blocked run only within the same stage entry.
- The idea picked in `discover` gets the same text check as a new project's idea.
- Deleted: the `who=` tag and its reply line. The step text names each role.

Rulings taken alone, owner steps and what is deferred to v1.2 are in the ledger.

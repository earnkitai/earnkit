# Brain v1: implementation plan

Design: `brain-v1-design.md`. Ledger: `brain-v1-sdd-ledger.md`. Branch `v1-brain`, base 067a2cec. Flag `brain`.

Process: one implementer subagent per task, one at a time in this worktree; a spec review and a code-quality review
after each task before the next starts. Every dispatch carries
`export DATABASE_URL=postgresql://localhost:5432/earnkit_test`. Tests sit beside the code as `<name>.test.ts`. Each
phase ends with `pnpm test`, `pnpm test:flags-on` and `pnpm lint`, a ledger update and a local commit. No push, no
PR and no deploy without the owner's yes. No secret or env value is ever printed. `find`, `track`, `record` and
`screen` are not changed. No existing test is loosened.

Required test names are quoted exactly as the kickoff gives them.

## Phase A: brain core

### A1. Schema
- Add `brain_projects`, `brain_runs`, `brain_events`, `brain_money` to `apps/frontend/db/schema.sql` per the design.
- Accept: `pnpm db:migrate` runs twice with no error; the schema guard passes; UNIQUE (project_id, idempotency_key)
  on events and UNIQUE stripe_object_id on money exist; no existing table is touched.

### A2. Playbook copy and loader
- Copy `docs/earnkit-v1/playbook/` to `apps/frontend/lib/brain/playbook/` as v0.6: give every step a fixed id tag
  (`{#id}`, `{#id daily}`, `{#id weekly}`), fix the three stale lines (design, "Playbook serving").
- `playbook.ts`: parse headings `### <stage> · <Role>`, merge files in the README order, step ids from the tags,
  global version from README.md.
- Accept: every stage and role in the README table resolves to at least one step or to an explicit "no steps";
  every step has a unique id and an untagged step fails a test; inserting a step does not change any other id; an unknown stage or role is an input error.

### A3. Projects
- `projects.ts`: create (idea or "none"), read by slug, owned by `builder_id`. Another founder's slug reads as not
  found. A caller with no linked builder gets the existing sign-in line.
- Accept: ownership fails closed; an idea starts at `intake`, "none" at `discover`.

### A4. `checkin`
- One step by the once, then repeating, then "nothing due" rule; limits; `next_due`; pending gates; a `checkin`
  event with the playbook version.
- Step hold and the 75 percent usage rule per the design.
- Tests: a second checkin inside 2 hours returns the same step with `already_running: true`; at a reported 75
  percent a CTO checkin outside `build` gets "nothing due" and a Chief checkin still gets its step.
- Tests: "checkin serves the step for stage and role" (chief, researcher, cto, growth, cfo; discover for
  researcher); "global playbook version is logged on checkin".

### A5. `report`: runs, events, idempotency
- Store the run (outcome, cost jsonb, playbook version, next `next_due`) and events; `intended` then `done`.
- Tests: "duplicate idempotency key returns duplicate true and does not double-write"; "done without intended is
  rejected".

### A6. Guards
- Untrusted rule, basis rule, gates, send guard with `channel`, privacy rule (excerpt cap, `sensitive_data`).
- Tests: "untrusted text never appears in the instruction field"; "side-effect event triggered only by untrusted
  text is rejected"; "stage change without founder_yes is rejected"; "send_dm to an unmarked or skipped buyer is
  rejected"; "send_dm with an unapproved template version is rejected"; "send_dm before legal review is logged is
  rejected"; plus: a send with no channel is rejected; a change to `build` on a sensitive project without
  `privacy_review_logged` is rejected; a 5,000 character inbound text is stored as 500.

### A7. MCP registration and flag
- Add `brain` to `FLAGS` and `PREVIEW_FLAGS`; register `checkin` and `report` in `lib/v5/mcp.ts` only when the flag
  is on; tool text in the house style; the unknown-tool line and `ToolName` include the brain tools only when on;
  add `apps/frontend/lib/brain/**/*.test.ts` to the `test` and `test:flags-on` scripts.
- Tests: "existing find tool is untouched" (find and track tests pass unchanged; the tool list with the flag off is
  identical to before); "brain tools are absent when the flag is off".

Phase A gate: full test runs, lint no worse than main (main has 2 errors and 2 warnings in untouched files), commit.

## Phase B: money and missed runs (lighter, owner ruling 1)

### B1. Stripe read client and payment verification
- `stripe-read.ts`: charge, payment intent and checkout session reads through one injectable `fetch`; fixtures in
  `lib/brain/fixtures/stripe/`. `money.ts`: `payment_reported` per the design.
- Tests: "payment reported twice with the same stripe id creates one verified_test row"; "live-mode charge fixture
  creates a verified row"; "unknown or unpaid stripe id is rejected"; plus: a payment intent and its charge reported
  separately give one row; a report with no id gives `stated` and never `counts_as_proof`; the test guard log shows
  no call to api.stripe.com; no key value appears in any reply or log line.

### B2. `money` tool
- Read-only list and totals by status for a project the caller owns, behind the flag.
- Accept: rows of another founder's project are never returned.

### B3. Missed runs and cost
- `next_due` from the cadence table; Chief checkin marks runs overdue by more than 2 hours and returns them; cost
  jsonb stored as given.
- Test: "missed run is flagged overdue on next chief checkin".

Phase B gate: as Phase A.

## Phase C: pre-sale code

### C1. Offer and seller fields
- `report` accepts an `offer_set` event (trusted, needs a `founder_yes` for the first-offer gate) that writes the
  offer, seller and payment link fields; `template_approved` (versioned), `list_mark` (`go|skip|warm_intro`) and
  `legal_review_logged` are writable through `report`.
- Accept: an `offer_set` from an untrusted source is rejected.

### C2. Terms page
- `app/t/[slug]/page.tsx`, its entry in `METHODS_BY_ROUTE`, and the host rewrite in `proxy.ts` for
  `<slug>.earnkit.com`.
- Tests: "terms page renders all seven items and no placeholder"; "terms page with a missing field returns 404";
  plus: the page is 404 with the flag off; a host that is not a known slug falls through to the normal site; the
  existing proxy tests pass unchanged.

Phase C gate: as Phase A.

## Phase D: acceptance

### D1. Seeded script
- `apps/frontend/scripts/brain-seed-check.mts`: seeds an intake project and a discover project in the test
  database, calls `checkin('chief')` and `checkin('researcher')`, prints the step ids.
- Accept: the intake step and the discover step come back; the migration has run twice.

### D2. Full code review
- The code-review skill over the whole branch diff; every finding fixed or ruled on in the ledger; a second pass
  comes back clean.

### D3. Living docs and PR text
- A "Brain v1" section in `architecture-guide.md`, lines in `code-map.md`, "As built" in this plan, the ledger
  complete, a PR description saved in the ledger. Final report: what was built per phase, test counts, review
  result, surprises, the env var names to set before the flag goes on.

## Deferred (built after the first real payment)

- D1: payment-link scan on Chief checkin ("completed checkout on the payment link is found on chief checkin").
- D2: refund and dispute re-check on Chief checkin ("refunded charge flips the money row on chief checkin";
  "disputed charge is surfaced on chief checkin").
- D3: weekly cost line per project.

## As built

Written 2026-12-09 from `git log 067a2cec..HEAD`. One block per task: its commits, then what differs from the plan
above. Fix rounds came from a review after each task and one full review of the branch (D2).

### Phase A

- **A1 schema**: 20bc93b7. As planned. Later tasks edited the CREATE TABLE statements in place (the tables were
  never deployed): `stage_entered_at` and `brain_runs.step_ids` (A4), the `STRIPE_` key-name CHECK and the currency
  CHECKs (A3), `payment_tag` (Phase B fixes), `period` and `offer_set_at` (C1). Two key-name columns
  (`stripe_test_key_name`, `stripe_live_key_name`) stand in for the planned `stripe_key_ref`.
- **A2 playbook copy and loader**: 76520bf3, fixes 3a2ed17b. The copy is v0.6 with 94 tagged steps (34 once, 54
  daily, 6 weekly). Beyond the plan: the parser is strict (an untagged step, a duplicate id or an unlisted heading
  is an error), the `##` sections are kept as reference text, and `TAGS.md` lists every judgment call for the owner.
- **A3 projects**: fa51f44a, fixes 930b1252 and 68c2dbf0. Beyond the plan: account delete removes the brain rows
  under a fixed lock order; control characters are refused; a slug with a brand word, a trust word or an
  infrastructure first part is refused, look-alike digits included.
- **A4 checkin**: 1be49c9a, fixes 621eb877. Differs: one-time steps are served one at a time, but a role's due
  daily and weekly steps come together as one routine with one report. Added: the reference text with a 12,000
  character cap and `reference_for`, `more_now`, the blocked wait, caps of 3 live and 10 total projects,
  `limits.ts`.
- **A5 report**: 77dcf08e, fixes 9275eaaa. Differs: a report closes a run only when it names `run_id` or
  `step_id`; `report_key` makes a whole report repeat-safe; a stored stage change closes the runs of the stage it
  left.
- **A6 guards**: 4056f556, fixes 9275eaaa. Differs: the basis of a post, refund request or deploy is a
  `founder_yes` for that action's own gate (the plan said any trusted event); inbound-looking event types are
  stored untrusted; every plain event is cut to 500 characters; a follow-up to a person never sent to counts toward
  the 25 a day.
- **A7 MCP registration and flag**: c34118a7, fixes 96c86e92. Differs: `brain` is not a preview flag. It is on by
  `EARNKIT_FLAGS` or for a caller on the env list (first `EARNKIT_BRAIN_LOGINS`, then numeric ids in the Phase B
  fixes). Added: the flag-off pin `fixtures/tools-067a2cec.json`, `report` with `help: true`, route-level tests,
  one more sentence in the server instructions with the flag on. The same fix round made a blocked routine wait 20
  hours.
- **Phase A gate**: b2bc6dea (ledger c6a913cb). One existing test read the brain flag for the flags-on suite.

### Phase B

- **B1 Stripe read and verification**: f4623f18, fix 9a29ff06. Differs: the fixtures are hand-written, not
  recorded; a payment must be tagged for the project (first by slug, then by the payment tag in the Phase B fixes).
- **B2 money tool**: 488b61ff. As planned, plus a count of verified payments.
- **B3 missed runs and cost**: b1eb3882. Differs: three cases (a reported run past its `next_due`, a run opened and
  never reported, a daily role with no run 26 hours into the stage), one marker row per gap, and `cost_this_week`
  on the Chief's reply.
- **Phase B gate**: ef151162 (the pinned env list names the brain's variables).
- **Phase B fixes**: 1ca66324. Captured money only; `outcome` optional on `report` (the progress report and the
  loop); a subscription checkout rejected; `brain_projects.payment_tag`; one Stripe outage stops a report's
  remaining lookups (5 at most); `EARNKIT_BRAIN_GITHUB_IDS` replaces the login list; a role with a run in flight is
  not overdue.

### Phase C

- **C1 offer and seller fields**: 5f8cf700. Built as the `offer_set` event of `report`, not a separate call. It
  needs a `founder_yes` for `first_offer` or `intake>validate`.
- **C2 terms page**: 55e00775. Differs: path only. No host is rewritten and the page does not read the flag.
- **Phase C gate**: be899319 (the app directory list names the terms routes).
- **Phase C fixes**: a760e1ac. The page is public on EarnKit's domain, so `offer_set` text is narrowed (Latin
  letters, no web address, no brand word, email contact only, ten currencies, `buy.stripe.com` links only, delivery
  1 to 30 days), an offer change after the first send needs a fresh `founder_yes`, the proxy keeps the live slugs
  30 seconds, and the page carries no site chrome.

### Phase D

- **D1 seeded script**: f6b2b7c2. `pnpm brain:seed-check`, test databases only.
- **D2 full code review**: fixes a98c0dd6. One-time prices only (`offer_set` refuses month and year); the legal
  name is exempt from trust words; a null optional field on a send reads as absent; a nothing-due checkin writes an
  event and counts as the role showing up; `verified_customers` became `verified_payments`; the cap of 3 applies to
  a move out of `killed`; the web-address rule uses a fixed list of endings; the brain tools get their own scrub
  line; a rendered test and a real build probe of the terms page; the two-line delivery wording for a promise of
  several sentences.
  A second review pass, 34c6f1ed, fixed eight more: the usage percent read as a number; a `next_due` for a role
  with no clock that still has a once step; the tag checked before a session's or intent's state is said; a failed
  brain lookup answered with the retryable 503; "The rest was recorded." only on a report that recorded something;
  the names ASP.NET, VB.NET, ADO.NET and ML.NET allowed where a web address is refused; blank `report_key`, `step_id` and `run_id` read as not sent; the
  site header moved to a layout slot (`app/@header`) that is empty only where a terms page renders.
  A targeted review of that commit, 0cae2b53, fixed six small things: odd spaces and look-alike full stops refused
  in offer text; thirty more web endings; no brain lookup for an unlinked installation; a role told a later time by
  a nothing-due checkin is expected then; an outcome with a blank `run_id` and no `step_id` is refused again.
- **D3 living docs and PR text**: 7c7c6661, and a docs commit after each later pass. The final gate ran on
  0cae2b53; its counts are in the ledger.

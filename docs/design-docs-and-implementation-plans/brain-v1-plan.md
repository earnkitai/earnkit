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

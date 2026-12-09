# SDD ledger: plan docs/design-docs-and-implementation-plans/brain-v1-plan.md

Base: 067a2cec (main, v3.9.5, PR #231). Branch `v1-brain`, worktree `~/earnkit-brain`. Started 2026-12-08 from the
owner's build pack (`docs/earnkit-v1/`) and the full-build kickoff prompt. Planning pass: the repo read, the design,
the plan and this ledger written. Owner's yes: 2026-12-08 ("yes, go build it"), after three additions from his edge-case review: fixed step ids,
the step hold and the 75 percent usage rule.

| Item | Status | Flag | Notes |
|---|---|---|---|
| 0 design, plan, ledger | done | n/a | build pack copied to `docs/earnkit-v1/` |
| A1 schema | done | n/a | 20bc93b7; review approved; follow-ups in A3 (account delete, `STRIPE_` key-name CHECK) |
| A2 playbook copy and loader | done | `brain` | 76520bf3, fixes 3a2ed17b: 94 tagged steps, strict parser, reference text, stage exits, merged refund and dispute steps, payment-id reporting; judgment calls in `lib/brain/playbook/TAGS.md` |
| A3 projects | done | `brain` | fa51f44a, fixes 930b1252, 68c2dbf0: ownership fails closed, caps 3 live and 10 total, slug rule for hosts |
| A4 checkin | done | `brain` | 1be49c9a, fixes 621eb877: once-steps one at a time, daily and weekly steps as one routine, step hold, usage rule, `more_now`, `reference_for` |
| A5 report | done | `brain` | 77dcf08e, fixes 9275eaaa: a report closes only the run it names, `report_key`, progress and closing reports (1ca66324) |
| A6 guards | done | `brain` | 4056f556, fixes 9275eaaa: action gates for the basis of a post, refund or deploy, inbound types untrusted, 500 character cut for all plain text |
| A7 MCP registration and flag | done | `brain` | c34118a7, fixes 96c86e92: flag-off surface pinned in `lib/brain/fixtures/tools-067a2cec.json`; `report` takes `help: true`; `brain` left the preview |
| Phase A gate | done | n/a | b2bc6dea; `pnpm test` 2492 tests, 2489 pass (3 known: L1g-4, official-reader 3 and 5), `test:flags-on` 2492/2488 then one fixed (oauth.test.ts pinned four tool names); lint 2 errors 2 warnings as main; tsc clean; migrate twice clean |
| B1 Stripe read and verification | done | `brain` | f4623f18, fix 9a29ff06, fixes 1ca66324: three GET reads, key by name, tagged and captured payments only |
| B2 money tool | done | `brain` | 488b61ff; `verified_payments` since a98c0dd6 |
| B3 missed runs and cost | done | `brain` | b1eb3882, fixes 1ca66324 and a98c0dd6 |
| Phase B gate | done | n/a | ef151162; `pnpm test` and `test:flags-on` 2535 tests, 2531 pass, then one fixed (the pinned env list), leaving the 3 known; lint 2 errors 2 warnings; tsc clean; migrate twice clean |
| C1 offer and seller fields | done | `brain` | 5f8cf700, fixes a760e1ac: `offer_set` as a `report` event |
| C2 terms page | done | `brain` (page itself reads no flag) | 55e00775, fixes a760e1ac: `/t/<slug>`, path only |
| Phase C gate | done | n/a | be899319; `pnpm test` and `test:flags-on` 2557 tests, 2554 pass (3 known); lint 2 errors 2 warnings; tsc clean; migrate twice clean |
| D1 seeded script | done | n/a | f6b2b7c2; `pnpm brain:seed-check` |
| D2 full code review | done | n/a | fixes a98c0dd6 (ten findings, rulings below); second pass 34c6f1ed (eight findings); targeted review 0cae2b53 (six small findings) |
| D3 living docs and PR text | done | n/a | 7c7c6661, and a docs commit after the second pass: architecture guide, code map, design corrected, plan "As built", this ledger |
| Final gate | done | n/a | on 0cae2b53, 2026-12-09 (earlier runs: a98c0dd6 2591 tests, 2588 pass; 34c6f1ed 2597 tests, 2594 pass): `pnpm test` 2598 tests, 2595 pass, 3 fail (the 3 known); `pnpm test:flags-on` 2598 tests, 2595 pass, 3 fail (the same 3); lint 2 errors 2 warnings, all in files this branch does not touch; `tsc --noEmit` clean; `pnpm db:migrate` twice, "Schema is up to date" both times; `pnpm brain:seed-check` twice, ok both times; `next build` passes with `/t/[slug]` and `/terms-unavailable` as dynamic routes; a real `next start` probe (run on the second pass): `/`, `/terms`, `/docs`, `/programs`, a 404, `/t/typo` (404) and `/terms-unavailable` show the site header, a complete `/t/<slug>` has no header and no install words anywhere in its HTML |

## Owner rulings (2026-12-08)

1. Lighter Phase B: payment-link scan, refund and dispute re-check and the weekly cost line are deferred.
2. Sends carry a `channel`; the founder may send by hand on any channel.
3. Privacy rule: the brain stores no client content beyond a 500 character excerpt; `sensitive_data` projects need a
   logged privacy review before `build`.
4. Roles are a parameter; one bot may run all five. A project belongs to the founder.
5. The owner's own project is EarnKit itself. User 2's intake may run on the owner's bots first.

## Rulings taken alone (for the owner to overturn)

- Tables are prefixed `brain_` (the kickoff names them bare).
- `brain_money.stripe_object_id` instead of `stripe_event_id` (no webhook, so no Stripe event).
- Every step carries a fixed id tag in the repo copy of the playbook (v0.6): `{#id}` once, `{#id daily}`, `{#id weekly}`.
- The terms page is `/t/<slug>`. (First planned with `<slug>.earnkit.com` as a rewrite on top; see below.)
- (Overturned during the build, see below: `brain` joined `PREVIEW_FLAGS`.)
- A side-effect event must name a trusted `basis` event; this is how "triggered only by untrusted text" is checked.
  (Narrowed below to a `founder_yes` for the action's own gate.)
- Wording: the brain "records" and "refuses to record"; it is never described as preventing a send.

- `checkin` serves one-time steps one at a time and a role's due daily and weekly steps together as one routine (one
  report), to spare the founder's Grok pool. Told to the owner 2026-12-08; he may ask for strict one step per call.
- `checkin` returns the reference text a step points to (12,000 character cap; `reference_for` gives a step's full text).
- A blocked step waits 20 hours and never counts as done; a report closes sibling runs of the same step.
- `next_due` is now, with `more_now`, while the role has more waiting.
- Slugs become hosts, so brand words, trust words and infrastructure labels are refused, leetspeak included.
- Gate names for stage moves are `<from>><to>`; `standing_ok` covers deploys only.

Coordinator rulings during the build (2026-12-08 and 2026-12-09), each for the owner to overturn:

- One-time steps are served one at a time; a role's repeating steps come together as one routine with one report.
- Reference text is served with a cap (12,000 characters); `reference_for` returns one step's full text (30,000).
- A blocked step or routine waits 20 hours.
- `more_now`: `next_due` is now while more is waiting for the role.
- A report closes only a run it names (`run_id` or `step_id`), and `outcome` is optional: without it the report is
  a progress report and the run stays open.
- `report_key` makes a whole report repeat-safe.
- The basis of a post, a refund request and a deploy is a `founder_yes` for that action's own gate (`post`,
  `refund`, `deploy`). A yes for a stage move is never a basis.
- A follow-up or reply to a person with no first message on record counts toward the cap of 25 first messages a
  day.
- Event types that look inbound are stored untrusted whatever the bot said, and all plain text is cut to 500
  characters.
- Access is by a list of numeric GitHub account ids (`EARNKIT_BRAIN_GITHUB_IDS`) or `EARNKIT_FLAGS`. Never the
  owner/test preview, never a client name, never a login.
- A payment counts only when captured and when it carries the project's payment tag as metadata
  `earnkit_project`.
- One-time prices only in v1: `offer_set` refuses a monthly or yearly price and a subscription checkout is
  rejected.
- The terms page is the path only (no host), takes an email address as the only contact, Latin letters only, ten
  currencies, `buy.stripe.com` payment links only, and delivery in 1 to 30 days.
- An offer change after the first send needs a fresh `founder_yes` (gate `offer_change`, 7 days).
- Slug word rules: brand words, trust words and infrastructure first parts are refused, look-alike digits read as
  letters. On the page, brand words are refused in every text field, trust words only as whole words in the
  product name, and the seller's legal name is taken as written apart from the brand words.
- A founder has at most 3 live projects and 10 in all; the cap of 3 also applies to a move out of `killed`.
- Missed runs: a role is listed when a reported run's `next_due` is 2 hours past with nothing after it, when a run
  it opened 2 hours ago was never reported, or when a daily role has no run 26 hours into the stage. A role the
  usage rule stops, a role with a run in flight and a role that checked in and was told "nothing due" are not
  listed.
- The `money` tool counts `verified_payments`, not customers.
- The brain tools answer a scrubbed call with "I removed something that looked like a secret key." "The rest was
  recorded." is added only to a report that stored an event or closed a run.
- A role with no timed cadence that still has a once step to do is always given a `next_due`: the end of a blocked
  step's 20 hour wait, or the next Monday 00:00 UTC under the usage stop. (Taken alone by the builder: 20 hours
  after a step reported failed.)
- The payment tag is checked before anything is said about a checkout session or payment intent.
- A brain lookup that fails with the id list set answers the retryable 503, never a request with the tools missing.
- A web ending counts as an address in any case ("EVIL.COM"). Only four technology names pass, as whole words:
  ASP.NET, VB.NET, ADO.NET and ML.NET. A bare ".NET" has no name before its dot and was never refused.
- A blank `report_key`, `step_id` or `run_id` reads as not sent. An outcome with a `run_id` sent blank and no
  `step_id` is refused: a closing report names its run. (A report that sends no `run_id` at all is still outside
  a step.)
- In offer text a space that is not the plain space and five look-alike full stops are refused; 55 web endings
  are read as an address.
- A role told a later time by a nothing-due checkin is expected at that time, with the usual 2 hours.
- The site header is hidden only where a terms page renders (a layout slot, `app/@header`); the 404 and the
  unavailable page keep it.

## Deferred

- D1 payment-link scan on Chief checkin.
- D2 refund and dispute re-check on Chief checkin. Shape (A1 review): set `counts_as_proof = false` and add a
  `kind = refund` or `dispute` row; do not add a status value.
- D3 weekly cost line per project.
- D4 `<slug>.earnkit.com` subdomain. Needs wildcard DNS and an edge rule, so a host with a founder's name does not
  serve /mcp or /oauth.
- D5 recurring prices. A subscription has to be verified through its invoice; the `period` column already allows
  month and year.
- D6 distinct buyer count. `verified_payments` counts payments; one buyer who pays twice is two.
- D7 non-Latin names on the terms page.
- D8 an alert when the Chief itself stops. Today the missing brief is the only signal.

## Found in the planning pass

- The playbook has the same `### <stage> · <Role>` heading in several files; the loader merges them.
- sell.md numbers two steps "5" under `validate · Growth`.
- defaults.md still describes a cron heartbeat and "the other two bots"; the master plan superseded both.
- The `test` script globs only `lib/v5` and `lib/v6`; `lib/brain` tests would not run without A7's change.
- The unknown-tool line names the four tools in `tool-input.ts`; it must stay identical with the flag off.
- No Stripe dependency exists in the repo; B1 uses `fetch`.
- Main's lint has 2 errors and 2 warnings in untouched files.

## Found in the full review, left as is

- (Fixed in the second pass, 34c6f1ed: the terms page's HTML and page data now hold no header and no install
  words.) The layout's schema.org block for EarnKit, with its slogan, is still in the head of a terms page, as on
  every page.
- There is no catch-all file in `app/@header`, so a soft client navigation from a rendered terms page to a site
  page would keep the empty header. Nothing links to or from `/t/` today. Add a catch-all slot page if a link is
  ever added.
- A usage percent sent as text is no longer read by the usage rule. `report` has refused one since the A4 fixes, so
  only a row written by hand could hold it.
- A missed run that was pushed out by a nothing-due checkin reports `since` as the new expected time; a marker row
  written before that keeps its older time. Cosmetic.

## Owner steps before the tools are turned on

1. Set `EARNKIT_BRAIN_GITHUB_IDS` on the Railway service to the owner's numeric GitHub account id (later add user
   2's, comma separated).
2. Confirm `STRIPE_SECRET_KEY` and `STRIPE_LIVE_SECRET_KEY` are set on the Railway service as restricted,
   read-only keys (charges, payment intents, checkout sessions: read).
3. When creating a payment link in Stripe, add metadata `earnkit_project=<the project's payment tag>`. `checkin`
   shows the tag.
4. Review `apps/frontend/lib/brain/playbook/TAGS.md`.
5. One-time legal review of the terms page text before the first send.
6. Run `pnpm db:migrate` on deploy as usual (four new tables).

## PR description

Title: Brain v1: checkin, report and money tools behind the brain flag

```markdown
## Summary

The brain is the shared record behind a founder's bot team. A bot calls `checkin` with its role, gets one step
from the playbook, does it, and calls `report`. The brain keeps projects, runs, events and money, records the
founder's approvals, and counts only payments it looked up in Stripe itself. It records and refuses to record. It
cannot stop an action.

Everything is behind the `brain` flag, which is off for the public. `find`, `track`, `record` and `screen` do not
change.

## What is in it

| Phase | What |
|---|---|
| A | Four tables (`brain_projects`, `brain_runs`, `brain_events`, `brain_money`). Playbook v0.6 copy with 94 tagged steps and a strict loader. `checkin` (one once step or the role's routine, step hold, usage rule, `more_now`, reference text). `report` (progress and closing reports, `report_key`, intended then done for side effects). Guards (approvals never untrusted, action gates, stage moves, send guard, 500 character excerpts). |
| B | Three read-only Stripe GETs with the key read by env name. A payment is verified only when captured and tagged for the project. The `money` tool. Missed runs and weekly cost on the Chief's checkin. |
| C | `offer_set`, and a public terms page at `/t/<slug>` built from the project's fields. |
| D | `pnpm brain:seed-check`, the full review fixes, docs. |

## What is not in it

- No webhook, no cron, no heartbeat.
- No charge, refund or any Stripe write.
- No recurring prices: v1 verifies one-time payments only.
- No `<slug>.earnkit.com` host: the terms page is a path.
- No payment-link scan, no refund or dispute re-check, no distinct buyer count, no alert when the Chief stops.

## Tests and gates

Run on 0cae2b53 with `DATABASE_URL` on a local test database.

| Check | Result |
|---|---|
| `pnpm test` | 2598 tests, 2595 pass, 3 fail |
| `pnpm test:flags-on` | 2598 tests, 2595 pass, 3 fail |
| `pnpm lint` | 2 errors, 2 warnings |
| `tsc --noEmit` | clean |
| `pnpm db:migrate` twice | up to date both times |
| `pnpm brain:seed-check` twice | ok both times |
| `next build` | passes |

The 3 failures are the same 3 that fail on main (L1g-4 in guide.test.ts, official-reader items 3 and 5). The lint
problems are main's, in files this branch does not touch. 242 of the tests are new, in `lib/brain/`. No test calls
the network.

## Rollout

- Flag off for the public. With it off the tool list, the instructions and llms.txt are byte for byte what main
  serves, pinned by a fixture captured from 067a2cec.
- The tools turn on only for a signed-in caller whose GitHub account id is on `EARNKIT_BRAIN_GITHUB_IDS`, or for
  everyone when `EARNKIT_FLAGS` names `brain`.
- The migration is additive: four new tables, no existing table touched.
- The terms page reads no flag, but no project has a page until a role reports every field through the tools.

## Owner steps

1. Set `EARNKIT_BRAIN_GITHUB_IDS` on Railway to your numeric GitHub account id (later add user 2's).
2. Confirm `STRIPE_SECRET_KEY` and `STRIPE_LIVE_SECRET_KEY` on Railway are restricted, read-only keys (charges,
   payment intents, checkout sessions: read).
3. When you create a payment link in Stripe, add metadata `earnkit_project=<the project's payment tag>`. `checkin`
   shows the tag.
4. Review `apps/frontend/lib/brain/playbook/TAGS.md`.
5. One-time legal review of the terms page text before the first send.
6. Run `pnpm db:migrate` on deploy as usual.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```

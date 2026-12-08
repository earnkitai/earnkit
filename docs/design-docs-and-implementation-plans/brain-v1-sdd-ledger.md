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
| A5 report | done, fixes pending | `brain` | 77dcf08e; review: 2 blockers (done after intended on a closed run dropped; NUL in step_id) and S1 to S9, fix round next |
| A6 guards | done, fixes pending | `brain` | 4056f556; review found no approval bypass in 14 probes and 43 mutations |
| A7 MCP registration and flag | done, review pending | `brain` | c34118a7; flag-off surface pinned in `lib/brain/fixtures/tools-067a2cec.json`; `report` takes `help: true` for the event table |
| Phase A gate | done | n/a | b2bc6dea; `pnpm test` 2492/2489 (3 known: L1g-4, official-reader 3 and 5), `test:flags-on` 2492/2488 then one fixed (oauth.test.ts pinned four tool names); lint 2 errors 2 warnings as main; tsc clean; migrate twice clean |
| B1 Stripe read and verification | todo | `brain` | |
| B2 money tool | todo | `brain` | |
| B3 missed runs and cost | todo | `brain` | |
| Phase B gate | todo | n/a | |
| C1 offer and seller fields | todo | `brain` | |
| C2 terms page | todo | `brain` | |
| Phase C gate | todo | n/a | |
| D1 seeded script | todo | n/a | |
| D2 full code review | todo | n/a | |
| D3 living docs and PR text | todo | n/a | |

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
- The terms page is `/t/<slug>`, with `<slug>.earnkit.com` as a rewrite on top.
- `brain` joins `PREVIEW_FLAGS`, so owner and test accounts get the tools with the flag off for the public.
- A side-effect event must name a trusted `basis` event; this is how "triggered only by untrusted text" is checked.
- Wording: the brain "records" and "refuses to record"; it is never described as preventing a send.

- `checkin` serves one-time steps one at a time and a role's due daily and weekly steps together as one routine (one
  report), to spare the founder's Grok pool. Told to the owner 2026-12-08; he may ask for strict one step per call.
- `checkin` returns the reference text a step points to (12,000 character cap; `reference_for` gives a step's full text).
- A blocked step waits 20 hours and never counts as done; a report closes sibling runs of the same step.
- `next_due` is now, with `more_now`, while the role has more waiting.
- Slugs become hosts, so brand words, trust words and infrastructure labels are refused, leetspeak included.
- Gate names for stage moves are `<from>><to>`; `standing_ok` covers deploys only.

## Deferred

- D1 payment-link scan on Chief checkin.
- D2 refund and dispute re-check on Chief checkin. Shape (A1 review): set `counts_as_proof = false` and add a
  `kind = refund` or `dispute` row; do not add a status value.
- D3 weekly cost line per project.

## Found in the planning pass

- The playbook has the same `### <stage> · <Role>` heading in several files; the loader merges them.
- sell.md numbers two steps "5" under `validate · Growth`.
- defaults.md still describes a cron heartbeat and "the other two bots"; the master plan superseded both.
- The `test` script globs only `lib/v5` and `lib/v6`; `lib/brain` tests would not run without A7's change.
- The unknown-tool line names the four tools in `tool-input.ts`; it must stay identical with the flag off.
- No Stripe dependency exists in the repo; B1 uses `fetch`.
- Main's lint has 2 errors and 2 warnings in untouched files.

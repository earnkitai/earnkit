# SDD ledger: plan docs/design-docs-and-implementation-plans/brain-v1-plan.md

Base: 067a2cec (main, v3.9.5, PR #231). Branch `v1-brain`, worktree `~/earnkit-brain`. Started 2026-12-08 from the
owner's build pack (`docs/earnkit-v1/`) and the full-build kickoff prompt. Planning pass: the repo read, the design,
the plan and this ledger written. Owner's yes: 2026-12-08 ("yes, go build it"), after three additions from his edge-case review: fixed step ids,
the step hold and the 75 percent usage rule.

| Item | Status | Flag | Notes |
|---|---|---|---|
| 0 design, plan, ledger | done | n/a | build pack copied to `docs/earnkit-v1/` |
| A1 schema | todo | n/a | |
| A2 playbook copy and loader | todo | `brain` | |
| A3 projects | todo | `brain` | |
| A4 checkin | todo | `brain` | |
| A5 report | todo | `brain` | |
| A6 guards | todo | `brain` | |
| A7 MCP registration and flag | todo | `brain` | |
| Phase A gate | todo | n/a | |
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

## Deferred

- D1 payment-link scan on Chief checkin.
- D2 refund and dispute re-check on Chief checkin.
- D3 weekly cost line per project.

## Found in the planning pass

- The playbook has the same `### <stage> · <Role>` heading in several files; the loader merges them.
- sell.md numbers two steps "5" under `validate · Growth`.
- defaults.md still describes a cron heartbeat and "the other two bots"; the master plan superseded both.
- The `test` script globs only `lib/v5` and `lib/v6`; `lib/brain` tests would not run without A7's change.
- The unknown-tool line names the four tools in `tool-input.ts`; it must stay identical with the flag off.
- No Stripe dependency exists in the repo; B1 uses `fetch`.
- Main's lint has 2 errors and 2 warnings in untouched files.

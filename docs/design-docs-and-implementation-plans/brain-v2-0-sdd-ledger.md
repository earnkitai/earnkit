# SDD ledger: plan docs/design-docs-and-implementation-plans/brain-v2-0-plan.md

Design: `brain-v2-design.md`. Branch `brain-v2-0`. One PR. Flag `brain` stays owner only.
Status: tasks 1 to 9 done 2026-12-09 (first agent). Tasks 10 to 18 open. Not pushed, no PR, not deployed.

## Handoff after task 9 (read this first)

Done: tasks 1, 4, 5, 6, 7, 2, 3, 8, 9, in that order. 180 brain tests pass, `tsc` clean. No brain tool is
reachable on the branch until task 15; that is intended.

What the next tasks need to know:

1. `lib/brain/day.ts` exports `day(ctx, args)`, `DayInput`, `DayReply`, `clockOf(project)`, and the `THEN_*`
   lines. It is not registered anywhere. Task 15 registers it and rewrites `lib/brain/tool-text.ts` (deleted in
   task 1). `BRAIN_TOOL_NAMES` in `lib/v5/tool-input.ts` is an empty list until then, and `run()` in
   `lib/v5/mcp.ts` still has the `isBrain` branch.
2. `lib/v5/secrets.ts` `brainRecorded` still reads the v1 report reply shape. Task 15 must update it.
3. Task 10: `DayFacts.carriedFirst` and `carriedOther` are always 0 in `loadFacts`; set them from the carried
   drafts. The day row has `carried_from`. `serve` closes earlier open days when it makes a new one; the
   carry-over goes there. The streak and the build hold are not built. A day row keeps `{id, lane, role, max}`
   per order.
4. Task 11: `money()` and `MoneyInput` in `money.ts` still exist for the record read to replace. `DayInput` is
   strict and has no `read` yet.
5. Task 12: `report.ts` takes only `{project, events, report_key}` now. Results, drafts and usage are additive.
   A result is a `brain_runs` row with `day` set (unique per project, day, order: index
   `brain_runs_project_day_order`); `day` reads `status IN ('done','failed')` as "has a result" and
   `status = 'done' AND outcome <> 'blocked'` as done. Drafts must set `brain_days.drafts`; usage sets
   `usage_end`. A draft event should carry `payload.day` (the day's date), `payload.kind`
   (`first`, `follow_up`, `reply`) and `payload.recipient`: `day` reads these for `yesterday` and follow-ups.
6. Task 13: `sendFacts` in `guards.ts` still counts the 25 a day cap by UTC day and by not-failed sends; the
   plan wants done sends on the founder's date. A plain `send` event is refused with `SEND_NEEDS_BATCH`. The
   tap sets `brain_days.batch_sent_at`. Coordinator floor on ruling 4: a `skip` mark always refuses, the 25 a
   day cap stays, and the tap must come in a report after the day reply that listed those sends, never in the
   call that drafts them. A sent send needs `payload.done_at` (ISO time): follow-ups are dated from it.
7. The ideal customer: `day` reads `first_offer.customer` for the `sell-first` order. No task makes
   `offer_set` accept it yet. Whoever touches `offer.ts` adds it (plan ruling 25).
8. Samples: `lib/brain/samples.ts` holds the seed helpers (`seedSteady`, `seedSetup`, `seedProject`, ...) and
   three samples (`day`, `setup_day`, `nothing_due`). Add `tool_list`, `report`, `steady_day`, `record_read`,
   `idea_to_first_payment`, then set `ALL_REQUIRED = true` in `budget.test.ts`.
9. `docs/codebase-context/architecture-guide.md` and `code-map.md` are not updated yet. Task 18 owns that.
10. `gate_asked` is left in the guards. The v1 `checkin` event type is still in `OWN_TYPES`.

Differs from the plan: see "Rulings taken alone during the build" below.

Every dispatch carries `DATABASE_URL=postgresql://localhost:5432/earnkit_test`. Tests first. Each task is
reviewed before the next group starts.

## Tasks

| # | Task | Group | Status | Tests | Review | Commit |
|---|---|---|---|---|---|---|
| 1 | Take the v1 brain tools off `/mcp` (deletion) | A | done | 14 (mcp, route, v5 mcp tests) | not reviewed | d9b9311f |
| 2 | Delete the playbook and the check-in (deletion) | B | done | report 10, others pruned | not reviewed | 4a63e5bc |
| 3 | Delete the guards the batch tap replaces (deletion) | C | done | guards 15 | not reviewed | eb69ed75 |
| 4 | Reply budgets as data, and the measuring test | A | done | budget 4, copy 2 | not reviewed | 7fec9d1e |
| 5 | Calendar days | A | done | calendar 6 | not reviewed | f6a75174 |
| 6 | Usage sizing | A | done | usage 7 | not reviewed | c5fc3ef8 |
| 7 | Tables and the carry-over statements | A | done | schema 22, builders | not reviewed | 87c9f086 |
| 8 | Orders and gates as data | C | done | orders 9 | not reviewed | (task 8 commit) |
| 9 | `day`: the day row, the orders, the money line, nothing due | D | done | day 15 | not reviewed | (task 9 commit) |
| 10 | `day`: carry-over, the build hold, the streak | E | todo | | | |
| 11 | `day` with `read: "record"` | F | todo | | | |
| 12 | `report`: results, drafts, usage, key | E | todo | | | |
| 13 | `report`: the taps | F | todo | | | |
| 14 | The brain address: `/mcp/brain` | B | todo | | | |
| 15 | Register `day` and `report`, and write their text | G | todo | | | |
| 16 | The owner's live project carries over | G | todo | | | |
| 17 | Journey budgets | H | todo | | | |
| 18 | Docs, the Chief routine, the live checks | H | todo | | | |

Groups: A (1, 4, 5, 6, 7) in parallel. B (2, 14) in parallel. C (3, 8) in parallel. D (9). E (10, 12) in
parallel. F (11, 13) in parallel. G (15, 16) in parallel. H (17, then 18).

## Rulings taken alone in the plan (for the owner to overturn)

1. Two tools, `day` and `report`. The read is `day` with `read: "record"`, not a third tool. `money` is no
   longer a tool.
2. Chief's address is `/mcp/brain`, its own OAuth resource. A token works only at the address it was issued
   for. `/mcp` shows the four grant tools to everyone, the owner included.
3. No compatibility for v1 bots. After the deploy `checkin` and `money` do not exist.
4. The batch tap is the founder's mark on a send. The go mark on a list and the template approval are no
   longer conditions. A skip mark still refuses. People in v2.1 brings the list back as data.
5. A deploy needs no yes (owner decision 2). It is still recorded once per key.
6. The legal review stays a one-time yes before the first batch. It is counted with the money yeses.
7. The idea class is deleted (`intake_classified`, `only=`). One order, `intake-chief-card`, replaces seven
   intake steps.
8. With no idea, intake gives one order to the Researcher for 3 ideas. Ideas from the program catalog wait
   for v2.2.
9. Stage exits stay a founder yes with a warning, as in v1.1. The brief says when an exit is met.
10. A third lane, `start`, holds intake and setup orders. It is cut after Build and before Sell.
11. The full cut order as data: materials, content, grants with no deadline this week, build, grants with a
    deadline this week, start, sell. The owner gave no place for Build; it is cut before Sell.
12. Lane costs are guesses: Sell 2 percent of the week a day, Build 3. The day rows store usage at the start
    and end so they can be corrected.
13. The usage share is a setting from 10 to 90, default 75. The reset day is a setting, default Monday in the
    founder's time zone.
14. With no usage figure this week the full day is served and the reply asks for one.
15. `come_back_at` is the brief time less 45 minutes. The lead is a constant.
16. Any call on a date serves that date. There is no "too early".
17. A batch counts as sent when its tap has at least one sent key.
18. A date with no `day` call does not break the streak. A day with no batch does not break it or add to it.
19. The batch never passes 15 first messages and 10 follow-ups or replies. Carried drafts count in.
20. The 25 a day cap counts sends done on the founder's date, not drafts.
21. A blocked or failed order is issued again the next date and listed as stuck after 3 dates.
22. The record read is capped at 7,000 characters. The design sets no target for it.
23. Tokens are characters over 3.5, rounded up.
24. Nothing is dropped from the database. `brain_runs` holds order results. Four of its columns and two CHECK
    values go unused.
25. Settings are four columns. The ideal customer and the problem go in the existing `first_offer` jsonb.
26. No post order in v2.0. A draft of kind `post` is accepted, so Content in v2.2 needs no change to the batch.
27. `docs/earnkit-v1/` (the owner's build pack and the playbook original) is kept.

## Rulings taken alone during the build (tasks 1 to 9)

1. Task 1 left `BRAIN_TOOL_NAMES` empty and deleted `lib/brain/tool-text.ts` outright. Task 15 recreates it.
2. The Start lane costs 2 percent a day (a guess). While the week's share is not spent, the last lane in the
   cut order that has orders today is always kept, so an intake day always gets its orders.
3. `daysUntilReset` is 7 on the reset day. Day of week 0 is Sunday.
4. Schema beyond the plan: the four settings are NOT NULL with defaults; a unique index gives one result per
   order per day; `brain_projects.money_checked_on` and `brain_money.reversed` for the daily Stripe re-read.
5. Task 2 cut `report` down to `events` and `report_key` at once (role, run_id, step_id, outcome, note, cost
   are refused as bad input), so task 12 only adds.
6. A project started with "none" sits in intake with no idea. A later `idea` on it becomes its idea. This
   replaces the v1 discover stage; the migration moves discover rows to intake.
7. The `money()` wrapper stays until task 11. Its refusals name `day`.
8. Marks are `go` and `skip` only (warm intro and mutual are gone). `template_approved` is a plain record.
9. A plain `send` event is refused with `SEND_NEEDS_BATCH`: a send exists only through the batch.
10. Orders: `sell-welcome` is due when a verified live payment is newer than the last done `sell-welcome`
    result. `sell-follow` lists people whose first message was sent 4 to 14 dates ago with no follow-up, no
    reply and no skip mark, at most 10. `build-ship` is issued every day in build, sell and deliver. A once
    order counts a done `brain_runs` row since the stage was entered, v1 rows included.
11. Exits as built: validate at 2 verified live payments, or 1 at 30 days after the first send; build when a
    deploy is recorded since the build began; sell at 10 payments or 70 days after the first send.
12. `needs_yes` holds `legal_review` (offer set, not logged, past intake), `<from>><to>` when an exit is met,
    and `batch` when a sell order is issued or a tap is owed.
13. A day is over when every order has a result and no tap is owed; it then answers `nothing_due` and
    `come_back_at`. While results or taps are owed the reply has no `come_back_at`. A killed project gets
    `then` only and no day row.
14. The delivery date in the brief is the earliest paid date plus `delivery_days` that has not passed. There
    is no record of a delivery, so a buyer drops off the line when the date passes.
15. The review date shows in `dates` from 7 days before it, in validate and sell only.
16. The daily Stripe re-read (coordinator's ruling on owner item 6): `recheckPayments` in `money.ts`, called
    by `day` before its transaction, at most once per project per date in the founder's zone, for verified live
    payments recorded in the last 60 days, newest 50. A full or part refund or a dispute sets `reversed` and
    `counts_as_proof = false`. A read that fails changes nothing and stops the reads for that date. The money
    line counts reversed payments apart in `reversed`.
17. The usage fallback is the latest figure of the current usage week from the day rows.
18. `stuck` needs the order on each of the last 3 served days with no done result.

## Open owner items

1. In Grok Bot, can one tap send a batch, or is it one card per message? The minutes target depends on it.
2. Does Grok Bot's schedule accept the time EarnKit answers, or is it a fixed time set once (8:45)?
3. Approve ruling 4: the batch tap replaces the list mark and the template approval.
4. Approve ruling 9, or make a stage move automatic when checked money meets the exit.
5. The place of Build in the cut order (ruling 11).
6. Read each verified charge again once a day, so a refund or dispute lowers the total. Free; not planned.
7. v2.2: how a Grants order runs in a session with only the brain tools (see the plan's last section).
8. Carried over from v1.1: should "Pay once by Stripe" be allowed in an offer text?
9. Closed by this plan, to confirm: v1.1 items 2 (idea class), 4 (the cap counts drafts), 6 (the 20-hour
   rule), 9 (a reply to a person not on the list).

## Owner steps at go-live

1. Read-only check of the live project before the deploy (task 16 lists the query).
2. Deploy with `railway up`.
3. In Chief: add `https://earnkit.com/mcp/brain` and sign in.
4. Remove EarnKit from the four other bots.
5. Replace the five routines with the one Chief routine (`docs/earnkit-v2/chief-routine.md`), daily at 8:45.

## Gates

| Gate | Result |
|---|---|
| `pnpm test` | |
| `pnpm test:flags-on` | |
| `pnpm lint` | |
| `pnpm build` | |
| Start through turbo with PORT set | |
| Schema guard and a second migrate run | |
| Budget test fails when a sample is padded (shown once) | Shown 2026-12-09: `day` sample padded by 13,000 characters, `every sample is inside its budget` failed; restored |
| Code review | |
| Security review | |
| Live: `/mcp` tool list equals the pin | |
| Live: `/mcp/brain` lists two tools for the owner, 404 for a test account | |
| Live: one `day` call and one read on the owner's project, sizes inside budget | |

## Measured sizes

To be filled by task 17. Measured after task 9: `day` 1,925 characters (550 tokens, budget 1,000); setup day 871 characters
(249 tokens, budget 1,200); nothing due 137 characters (40 tokens, budget 150). Lines after task 9 (`apps` and `db`):
8,240 removed, about 2,700 added.

| Measure | v1.1 | Budget | v2.0 as built |
|---|---|---|---|
| Tool list at Chief's address | about 7,300 tokens, in five bots | 1,500 tokens | |
| Steady day | 8,400 to 9,400 tokens, 8 to 9 calls | 1,500 tokens, 3 calls | |
| Nothing due | about 1,500 tokens, 5 calls | 150 tokens, 1 call | |
| Idea to first payment | about 62 calls, 52,000 tokens | 15 calls, 8,000 tokens | |
| Lines removed and added | | about 8,000 and 3,850 | |

## The three counts

| Count | v1.1 | v2.0 planned | v2.0 as used |
|---|---|---|---|
| Founder minutes a day | 10 to 15 | 10 to 15 | |
| Decisions asked a day | 1 to 3 | 1 | |
| Setup steps | about 13 | 5 | |

## Deferred

To be filled during the build.

## Found and not fixed

To be filled during the build.

## PR description

To be written by task 18.

```
Title: Brain v2.0: one check-in, one report, one brief

## Summary

## What is in it

## What is deleted

## What is not in it

## Tests and gates

## Owner steps
```

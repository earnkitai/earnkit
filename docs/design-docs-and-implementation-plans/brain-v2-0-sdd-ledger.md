# SDD ledger: plan docs/design-docs-and-implementation-plans/brain-v2-0-plan.md

Design: `brain-v2-design.md`. Branch `brain-v2-0`. One PR. Flag `brain` stays owner only.
Status: all 18 tasks done 2026-12-09 (tasks 1 to 9 first agent, 10 to 18 second agent). Not pushed, no PR, not
deployed. The live checks wait for the deploy.

## Handoff after task 9 (history; every item below is closed)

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
| 8 | Orders and gates as data | C | done | orders 9 | not reviewed | dc65fcde |
| 9 | `day`: the day row, the orders, the money line, nothing due | D | done | day 15 | not reviewed | 8377577e |
| 10 | `day`: carry-over, the build hold, the streak | E | done | day 15, streak 7 | security review on 12, 13 (3 findings, fixed) | d2f21567 |
| 11 | `day` with `read: "record"` | F | done | read 5, money pruned | security review on 12, 13 (3 findings, fixed) | bcf279b9 |
| 12 | `report`: results, drafts, usage, key | E | done | report 24 | security review on 12, 13 (3 findings, fixed) | 90ea8149 |
| 13 | `report`: the taps | F | done | report, guards (taps, settings, cap) | security review on 12, 13 (3 findings, fixed) | b439d310, fee48192 |
| 14 | The brain address: `/mcp/brain` | B | done | route, oauth, well-known | security review on 12, 13 (3 findings, fixed) | 8c68c6d6 |
| 15 | Register `day` and `report`, and write their text | G | done | mcp, route, secrets | security review on 12, 13 (3 findings, fixed) | b7fe09a4 |
| 16 | The owner's live project carries over | G | done | carry 4 | security review on 12, 13 (3 findings, fixed) | 91d782b9 |
| 17 | Journey budgets | H | done | journey 3, budget, copy | security review on 12, 13 (3 findings, fixed) | 6a5c5901, 664553eb |
| 18 | Docs, the Chief routine, the live checks | H | done | docs only | security review on 12, 13 (3 findings, fixed) | this commit |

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

## Rulings taken alone during the build (tasks 10 to 18)

1. `report` names its day with `day`, or takes the latest served day. With no day served the whole report is
   refused.
2. The parts are taken in the order taps, results, events, drafts. So a draft is never tapped in the call that
   drafts it, and a tap plus its `stage_change` event work in one report.
3. A tap is stored as a `founder_yes`. A stage move still needs its `stage_change` event.
4. The batch tap is taken only for the latest day. The carried batch is tapped through it. A tap for an older
   day is refused.
5. `batch_sent_at` is set only when one key was sent. A tap that skips every draft leaves the batch unsent.
6. `report` does not close the day. The next `day` call does.
7. `needs_yes` in a report reply is only `batch`. The other gates are in the `day` brief.
8. Events answer one result each, and only when the report carried events.
9. A draft of kind `post` is refused in v2.0 (plan ruling 26 made smaller: there is no post order to check it
   against).
10. `offer_set` takes `customer` only. No `problem` field (plan ruling 25 made smaller).
11. A result's note is a new column, `brain_runs.note` (600 characters). Additive.
12. The streak line is absent until a batch exists. The build hold reads the last day that had a batch.
13. When a day is made, every unsent draft that is not carried is closed as dropped.
14. The 25 cap is first messages done in any 24 hours, by the time the brain stamped (coordinator, after the
    security review). This replaces plan ruling 20.
15. `settings` needs a `founder_yes` for the gate `settings` from an earlier report in the last 7 days. Four
    named values, each checked. The usage share stays 10 to 90, the schema's range, not 1 to 100.
16. A new time zone starts when the next day is made.
17. A `send` or `send_dm` event is refused in every state. Done and failed come only from the batch tap.
18. Intake to validate needs the three intake checks done and the offer set, as well as the yes.
19. The record read: stage, gates, offer, settings, money totals and the last 10 rows, sends by status, the
    streak, the last 7 days. No list of people.
20. A refund basis is still a `founder_yes` sent as an event, because a tap returns no id.
21. A token with no audience (issued before v6.1.16) is refused at `/mcp/brain`. The token exchange must name
    the resource the code was issued for.
22. `/mcp` makes no brain lookup. The HTTP handler moved to `lib/v5/mcp-http.ts`; each route file is one line
    of scope.
23. At `/mcp/brain` a caller without `brain` gets 404. A grant tool called there is an unknown tool.
24. `pnpm brain:seed-check` was deleted with the check-in (task 2). `journey.test.ts` does its job.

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

1. Read-only check of the live project before the deploy: run the dry run below. It reads only.
2. Deploy with `railway up`. `pnpm db:migrate` adds `brain_days`, the settings columns, `brain_runs.day` and
   `note`, `brain_money.reversed`, and runs the two carry-over statements. No new env var.
2a. Run the dry run again: both counts are 0. Run `pnpm db:migrate` again: "Schema is up to date."
2b. Live checks (the Gates table): `/mcp` equals the pin; `/mcp/brain` 401 with no token; two tools for the
   owner; 404 for a test account; one `day` and one `read: "record"` on the owner's project.
3. In Chief: add `https://earnkit.com/mcp/brain` and sign in.
4. Remove EarnKit from the four other bots.
5. Replace the five routines with the one Chief routine (`docs/earnkit-v2/chief-routine.md`), daily at 8:45.

### The dry run (reads only) and the two statements

```sql
SELECT 'projects in discover, to move to intake' AS what, count(*)::int AS rows, COALESCE(string_agg(slug, ', ' ORDER BY id), '') AS which
  FROM brain_projects WHERE stage = 'discover'
UNION ALL
SELECT 'open v1 runs, to close as superseded', count(*)::int, COALESCE(string_agg(p.slug || ' ' || r.role || ' ' || COALESCE(r.step_id, '') || ' ' || r.status, ', ' ORDER BY r.id), '')
  FROM brain_runs r JOIN brain_projects p ON p.id = r.project_id
  WHERE r.status IN ('due', 'running', 'overdue') AND (to_jsonb(r)->>'day') IS NULL;
```

It works before the migrate (no v2 column is needed) and after it. The statements the migrate runs, both safe
to run twice (the second run matches no row):

```sql
UPDATE brain_projects SET stage = 'intake' WHERE stage = 'discover';
UPDATE brain_runs SET status = 'failed', outcome = 'superseded' WHERE status IN ('due', 'running', 'overdue') AND day IS NULL;
```

They live in `db/schema.sql` and in `lib/brain/fixtures/v1-project.ts` (`CARRY_DRY_RUN`, `CARRY_STATEMENTS`);
`carry.test.ts` runs them on a v1.1 project at every stage, twice. Nothing is deleted: a v1 run keeps its row.
After them the owner's project keeps its stage, offer, money and events, and its next `day` call makes the
first day row.

## Gates

| Gate | Result |
|---|---|
| `pnpm exec tsc --noEmit -p apps/frontend` | clean |
| `pnpm test` | 2,577 tests, 2,574 pass, 3 fail. The 3 fail on main too (L1g-4 in guide.test.ts, official-reader items 3 and 5) |
| `pnpm test:flags-on` | 2,577 tests, 2,574 pass, the same 3 fail |
| `pnpm lint` | 2 errors, 2 warnings, all on main too (cron.test.ts, owner-digest.test.ts, applicants.ts). None in a file this branch wrote |
| `next build` | green; `/mcp/brain` is a route |
| Start through turbo with PORT set | `PORT=3999 pnpm start`: ready. `/mcp/brain` with no token 401, pointing at `/.well-known/oauth-protected-resource/mcp/brain`; that metadata names `resource` `<origin>/mcp/brain`; `/mcp` names `/mcp`; a bad token 401; GET 405 |
| Schema guard and a second migrate run | schema tests green; the second `pnpm db:migrate` says "Schema is up to date." |
| Budget test fails when a sample is padded (shown once) | Shown 2026-12-09: `day` sample padded by 13,000 characters, `every sample is inside its budget` failed; restored |
| Code review | not run by this agent |
| Security review | coordinator's review of report.ts and guards.ts: 3 findings, all fixed (fee48192 and task 13) |
| Live: `/mcp` tool list equals the pin | |
| Live: `/mcp/brain` lists two tools for the owner, 404 for a test account | |
| Live: one `day` call and one read on the owner's project, sizes inside budget | |

## Measured sizes

Printed by `lib/brain/journey.test.ts` on 2026-12-09. Tokens are characters over 3.5.

| Measure | Calls | Characters | Tokens | Budget |
|---|---|---|---|---|
| tool_list (at `/mcp/brain`) | 1 | 4,504 | 1,287 | 5,250 characters (1,500 tokens) |
| day | 1 | 1,934 | 553 | 3,500 characters |
| setup_day | 1 | 870 | 249 | 4,200 characters |
| report | 1 | 142 | 41 | 700 characters |
| steady_day | 3 | 2,250 | 643 | 5,250 characters, 3 calls |
| nothing_due | 1 | 137 | 40 | 525 characters, 1 call |
| record_read | 1 | 2,370 | 678 | 7,000 characters |
| idea_to_first_payment | 11 | 7,263 | 2,076 | 28,000 characters, 15 calls |

| Measure | v1.1 | Budget | v2.0 as built |
|---|---|---|---|
| Tool list at Chief's address | about 7,300 tokens, in five bots | 1,500 tokens | 1,287 tokens, in one bot |
| Steady day | 8,400 to 9,400 tokens, 8 to 9 calls | 1,500 tokens, 3 calls | 643 tokens, 3 calls |
| Nothing due | about 1,500 tokens, 5 calls | 150 tokens, 1 call | 40 tokens, 1 call |
| Idea to first payment | about 62 calls, 52,000 tokens | 15 calls, 8,000 tokens | 11 calls, 2,076 tokens |
| Lines removed and added (`apps`, `db`) | | about 8,000 and 3,850 | 8,685 removed, 4,128 added (77 files) |

The journey is the test's scenario: the offer on date 1, a test payment on date 2, a batch on dates 3 and 4, a
live payment on date 4. Real selling takes more dates; each adds 3 calls and about 640 tokens.

## The three counts

| Count | v1.1 | v2.0 planned | v2.0 as used |
|---|---|---|---|
| Founder minutes a day | 10 to 15 | 10 to 15 | not measured: no day has run with the owner yet |
| Decisions asked a day | 1 to 3 | 1 | 1 (the batch). Over a project's life: the offer, the legal review, the stage moves, and `settings` when he changes one |
| Setup steps | about 13 | 5 | 5 for a new founder; 3 for the owner's switch |

## Deferred

- People, Grants, Content, Materials (v2.1, v2.2). No post order.
- A second founder's Stripe keys.
- Reading the measured lane costs back into the guesses.
- A way to undo a draft marked sent by mistake.

## Found and not fixed

- A client that sends no `resource` at authorize gets a `/mcp` token and can never use `/mcp/brain`. Grok Bot
  must send the resource (it does when it follows the 401's metadata). Not tested with Grok Bot itself.
- The 3 failing tests and the 4 lint findings that are on main.
- `docs/codebase-context/code-map.md` still has Brain v1 lines for files outside `lib/brain` (the terms page,
  the header slot). They are true; only the name is old.

## PR description

```
Title: Brain v2.0: one day, one report

## Summary

One bot, Chief, talks to EarnKit, at its own address, with two tools. `day` returns the whole day: the facts
for the founder's brief and the orders. `report` takes every result, the drafts and the founder's taps in one
call. A steady day costs 643 tokens of replies in 3 calls (v1.1: 8,400 to 9,400 in 8 to 9). Flag `brain`
stays owner only. `find` and `track` are unchanged.

## What is in it

- `/mcp/brain`: `day` and `report` only, its own OAuth resource. A token works only at the address it was
  issued for. `/mcp` lists the four grant tools for everyone.
- Days by the founder's calendar, orders as data in three lanes, sizing by the week's usage.
- The batch: drafts are recorded, the founder's tap marks them sent. Unsent drafts carry over once, then drop.
  No Build orders while a batch is unsent. A streak of sent days.
- Money checked in Stripe, read again once a day so a refund or dispute stops counting.
- The record read: `day` with `read: "record"`.
- Reply budgets as data, measured by tests on real replies.

## What is deleted

The playbook and its loader, `checkin`, the `money` tool, the five roles checking in, missed runs, waits, the
idea class, the list mark and template approval as send conditions, `brain:seed-check`. 8,685 lines removed,
4,128 added in `apps` and `db`.

## What is not in it

People, Grants, Content, Materials. A webhook, a cron, a new service, a new env var, a paid API. Any change to
`find` or `track`. Nothing is dropped from the database.

## Tests and gates

`pnpm test`: 2,577 tests, 3 fail, the same 3 as main. `pnpm test:flags-on`: 2,577 tests, 2,574 pass, the same 3 fail. Lint: the 2 errors
and 2 warnings main has. `tsc` and `next build` green. Started through turbo with PORT set: `/mcp/brain`
answers 401 with its own metadata.

## Owner steps

1. Run the read-only dry run in the ledger on production.
2. Deploy with `railway up` (the migrate runs the two carry-over statements).
3. In Chief: add https://earnkit.com/mcp/brain and sign in. Remove EarnKit from the four other bots.
4. Replace the five routines with the one in `docs/earnkit-v2/chief-routine.md`, daily at 8:45.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```

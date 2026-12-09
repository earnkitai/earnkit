# SDD ledger: plan docs/design-docs-and-implementation-plans/brain-v2-0-plan.md

Design: `brain-v2-design.md`. Branch `brain-v2-0`. One PR. Flag `brain` stays owner only.
Status: plan written 2026-12-09. No task started.

Every dispatch carries `DATABASE_URL=postgresql://localhost:5432/earnkit_test`. Tests first. Each task is
reviewed before the next group starts.

## Tasks

| # | Task | Group | Status | Tests | Review | Commit |
|---|---|---|---|---|---|---|
| 1 | Take the v1 brain tools off `/mcp` (deletion) | A | todo | | | |
| 2 | Delete the playbook and the check-in (deletion) | B | todo | | | |
| 3 | Delete the guards the batch tap replaces (deletion) | C | todo | | | |
| 4 | Reply budgets as data, and the measuring test | A | todo | | | |
| 5 | Calendar days | A | todo | | | |
| 6 | Usage sizing | A | todo | | | |
| 7 | Tables and the carry-over statements | A | todo | | | |
| 8 | Orders and gates as data | C | todo | | | |
| 9 | `day`: the day row, the orders, the money line, nothing due | D | todo | | | |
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
| Budget test fails when a sample is padded (shown once) | |
| Code review | |
| Security review | |
| Live: `/mcp` tool list equals the pin | |
| Live: `/mcp/brain` lists two tools for the owner, 404 for a test account | |
| Live: one `day` call and one read on the owner's project, sizes inside budget | |

## Measured sizes

To be filled by task 17.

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

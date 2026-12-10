# SDD ledger: plan docs/design-docs-and-implementation-plans/brain-v2-3-plan.md

Branch `brain-v2-3` from origin/main (Brain v2.2 live). Not pushed, no PR, not deployed.

## Tasks

| # | Task | Commit | State |
|---|---|---|---|
| 1 | Plan and ledger | 5444f54b | done |
| 2 | The record | b7c62a95 | done |
| 3 | The kit | b7c62a95 | done |
| 4 | Samples, budgets, tool text, the record read | b7c62a95 | done |
| 5 | The hostile bot, as tests | b7c62a95 | done |
| 6 | Docs, the Chief routine, the gates | this commit | done |

Tasks 2 to 5 are one commit: the record and the kit change the same files and no part was green alone.

## What was deleted

- `founder_says` on the day reply and `project.idea` in the record read. The raw idea is in no reply.
- `DayFacts.idea`, `DayFacts.links`, `DayFacts.lines.customer`, `DayFacts.materialDue`.
- The offer field `customer`: in `offer_set`, the write to `first_offer.customer`, the `customer` fact of four
  orders, the record read's `offer.customer`. Old values stay in the database, unread.
- Links in order facts: `MATERIALS_FOR`, `linksFor`, `MATERIAL_ORDER`. The link in `brief.materials_new`.
- The per-need rules for one_pager, website and deck, and their one-a-day cap and 7 day wait. `materialDue` is
  now `videoDue`, for the two videos only.
- Tool text: the sentences for `founder_says` and top-level `materials`, and the line that repeated who each
  message kind is for (the code refuses it with a plain reason).

## Gates

Run once on b7c62a95, 2026-12-10, with `DATABASE_URL=postgresql://localhost:5432/earnkit_test`.

| Gate | Result |
|---|---|
| `tsc --noEmit` | clean |
| `pnpm lint` | 2 errors, 2 warnings, all on main before this branch (`cron.test.ts`, `owner-digest.test.ts`, `applicants.ts`) |
| `pnpm test` | 2,665 tests, 2,662 pass, 3 fail: the 3 that fail on main (L1g-4, official-reader items 3 and 5) |
| `pnpm test:flags-on` | 2,665 tests, 2,662 pass, the same 3 fail |
| Brain tests alone | 285 pass, 0 fail (265 on v2.2) |
| `next build` | passes; `.next` removed after |

## Sizes against the budgets (characters)

| Measure | Calls | Size | Budget | v2.2 |
|---|---|---|---|---|
| tool_list | 1 | 5,235 | 5,250 | 5,213 |
| day | 1 | 3,243 | 3,500 | |
| setup_day | 1 | 2,018 | 4,200 | |
| record_day (new: a setup day showing the longest proposed record) | 1 | 966 | 4,200 | |
| kit_day (new: a day held by the kit, longest record) | 1 | 3,343 | 3,500 | |
| report | 1 | 142 | 700 | |
| steady_day (carries the record) | 3 | 3,559 | 5,250 | |
| nothing_due | 1 | 137 | 525 | |
| record_read | 1 | 2,996 | 7,000 | |
| people_day | 1 | 3,382 | 3,500 | |
| people_record | 1 | 5,312 | 7,000 | |
| lanes_day | 1 | 3,466 | 3,500 | |
| lanes_day_worst (longest record and links) | 1 | 3,415 | 3,500 | 3,444 |
| lanes_record | 1 | 6,862 | 7,000 | |
| idea_to_first_payment | 14 | 13,852 | 28,000 and 15 calls | 10 calls |

No budget was raised. To fit: the links travel once on the reply; `RECORD_PEOPLE_CHARS` went from 2,500 to 2,000
(the people list in the record read); two argument descriptions and three sentences of the tool text were cut.

## Rulings taken alone (the owner may overturn each)

1. The kit is all four: one_pager, website, deck, contract. No first message before all four have a link.
   Follow-ups and replies to people already written to are not gated, and neither is finding people. To fall back
   to one_pager and website, change the one constant `KIT` in `materials.ts`.
2. The founder's tap for the gate `record` confirms the record in the report that carries it. The safeguard is
   that the proposal must come from an earlier report and must have been shown by a `day` reply. A separate
   confirm event from the bot would add a call and no safety.
3. The record is sent whole. There is no edit of one field.
4. With no record no draft of any kind is taken, in any stage. The live `earnkit` project gets one order,
   `record`, on its next day, and nothing else until the founder's yes. Nothing is copied from `idea_raw`.
5. A project made with idea "none" keeps its `intake-ideas` order until a record is proposed.
6. The offer field `customer` is deleted. `record.buyers` is who buys.
7. The links travel once on the reply. This reverses review item 6 of v2.2 (links inside the orders that use
   them), because the record and the links in each order did not fit 3,500 characters.
8. Room. On a full steady day one of Content and Grants waits a date (Grants is kept: it is due once a week).
   With the record, the links and every text at its longest, the order for more people and then Build also wait.
   The orders that draft messages are never left out.
9. While the kit is incomplete Materials is the last lane cut for usage, after Sell. On a very tight day the
   founder gets kit work and no replies drafted.
10. The contract order goes to Chief, as a one page template. It is not legal advice and no lawyer reads it.
11. Setup takes one more date: the record is confirmed on the first, the intake orders come on the next.
12. `sell-first` in the first date after the kit completes: a first draft sent the same day the fourth link is
    reported is refused (no order was issued for it). It is ordered the next day.

## Open owner items

- Paste the new routine and the "New in v2.3" block into Chief (`docs/earnkit-v2/chief-routine.md`).
- Answer Chief's record questions once, then say yes to the proposal in the next brief.
- Decide whether four links is too slow a gate (ruling 1).

## Deploy steps

1. Merge the PR. No new environment variable, cron, service or paid API.
2. `pnpm db:migrate` on production. It adds `brain_projects.record` with a default. It copies nothing and can run
   twice.
3. Deploy the frontend service the usual way (`railway up`). The flag `brain` stays owner only.
4. Check: `day` on the owner's project returns one order, `record`, and no `founder_says`.
5. The owner pastes the routine and the "New in v2.3" block into Chief.

### The operator's SQL line (a kit link written by hand)

One statement per link. Replace the kind, the address, the host and the slug.

```sql
UPDATE brain_projects SET materials = materials || jsonb_build_object('one_pager', jsonb_build_object('url', 'https://example.com/one-pager', 'host', 'example.com', 'on', to_char(now(), 'YYYY-MM-DD'), 'said', '')) WHERE slug = 'earnkit';
```

The kinds are one_pager, website, deck, contract, demo_video, founder_video. The address is https with no `?` and
no `#`: the code does not check a line written by hand. The empty `said` makes the next brief name the link once.
`kit.test.ts` runs this statement for the four kit kinds and sees the gate open. A slug is unique across
all founders, so the statement touches one project.

## Not done, not verified

- Nothing was run against production. The live project was not read.
- No link is ever opened. A kit of four dead links opens the gate.
- The yes is Chief's word. A bot that proposes a false record and reports a false yes in a later report, after a
  day call, gets it confirmed. The brain makes that take three calls and leaves `record_confirmed` in the events.
- No independent review was run on this branch.
- The absolute worst day (every text at its limit) was fitted by leaving lanes out, not by measuring every
  combination. `lanes_day` sits at 3,466 of 3,500: the next field added to a day reply needs a cut first.

## PR text

Title: Brain v2.3: the record and the kit

```
Two failures of the first live use: a bot saved a stray chat line as the idea, and there was nothing to send a
buyer who asked for more.

- The record. A short record of the founder and the company (name, about, company, idea, buyers, three links;
  600 characters). A bot proposes it, the next day reply shows it, and it becomes the record only on the founder's
  yes in a later report. Until then the only order is to get it confirmed, and no draft is taken. The idea given at
  creation is a note and is in no reply. Every day reply with orders carries the confirmed record once, and the
  tool text says to state nothing that is not in it.
- The kit. One-pager, website, deck and a new kind, contract. No first message before all four have a link. While
  one is missing its order comes every day, before Sell, is dropped last when usage is tight, and the brief says
  "No outreach yet: ..." in one line.
- Deleted: founder_says, the raw idea in replies, the offer field customer, links repeated in orders, the
  per-need material rules for kit kinds.

No new tool, table, cron, service, env var or paid API. `find` and `track` are unchanged. Migration: one column
with a default. Flag `brain` stays owner only. The live project has no record: its next day asks for one.

Tests: 285 brain tests; the full suite 2,662 of 2,665, the 3 failures are on main. Sizes: tool list 5,235 of 5,250; fullest day 3,466 of 3,500. Rulings and the operator's SQL line are in
docs/design-docs-and-implementation-plans/brain-v2-3-sdd-ledger.md.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```

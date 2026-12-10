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
| 6 | Docs, the Chief routine, the gates | f0d677f6 | done |
| 7 | Review fixes 1, 3 to 7 | 3c27facc | done |
| 8 | Review fix 2, and no link read across founders | 584c371c | done |
| 9 | Docs and gates after the review | this commit | done |

Tasks 2 to 5 are one commit: the record and the kit change the same files and no part was green alone.

## Independent review (2026-12-10): one blocker, six fixes, one correction

Probes: the reviewer's `review23` tests (r, t, k, u, u2, h). Each fix has tests in the brain suite.

| # | Finding | Fix | Tests |
|---|---|---|---|
| 1, blocker | Hidden text survived in a confirmed record: tag characters that decode to instructions, variation selectors, fillers, the braille blank, annotation and object marks, stacked marks, no NFKC | `plain.ts` `plainText`: NFKC, then the value is refused (not cleaned) for any format, private use, unassigned or lone surrogate code point, variation selector, blank filler, or more than 2 marks on a letter. Used by the record, the why line and the offer text. `guards.ts` exports it | record (29 hidden kinds in every field), people (why), hostile (tag payload in the record, a why line and the offer) |
| 2 | A day reply could pass 3,500 characters | The offer is on the reply once (`offer`) and in no order. The record, the why line and the offer text are sized as sent (a quote counts as two). A last guard: after the lanes that may wait, Start and the kit orders wait, the links are cut to the kit's and then left out, and an order names fewer people | budget ("no day reply is over its budget": 22 worst cases, each served twice) |
| 3 | Kit work could starve replies under tight usage | `KIT_CUT_ORDER` deleted. Sizing names `kit` and `sell_new`: the kit is kept before the order for more people; `sell-replies` and `sell-follow` are cut last of all | usage, kit |
| 4 | The yes was not bound to the version shown | `brief.record_proposed.id` (a short hash of the record). The tap must name it. A proposal shown more than 14 days ago is shown again first | record, hostile |
| 5 | A first message drafted under v2.2 could be recorded as sent with no record or kit | A batch tap refuses `sent` for a first message in both states; a skip and a reply are taken. The v2.0 to v2.2 hostile cases run again with no record and with an open kit | kit, hostile (two new runs) |
| 6 | Four links was too slow a gate (the coordinator's call) | `KIT` is one_pager and website. The deck and the contract are asked for next, one material a day, and hold nothing | kit, journey |
| 7 | Nits | `record_set` and `material` with a state other than done are refused. One link is not taken for two kinds of a project. A changed link, or a refused link sent in place of a kept one, is named in the brief again; the kept link stays. The record lost `site`, `x`, `github`. A proposal is shown once on a date, then `nothing_due`. A day row made before the record serves the record order alone | kit, record |
| correction | The check that refused a link another founder holds leaked what others hold and let one founder block another | Removed. Only the project's own materials are read. `LINK_USED` says nothing of other projects | kit (founder B records a link founder A holds) |

## What was deleted

- `founder_says` on the day reply and `project.idea` in the record read. The raw idea is in no reply.
- `DayFacts.idea`, `DayFacts.links`, `DayFacts.lines.customer`, `DayFacts.materialDue`.
- The offer field `customer`: in `offer_set`, the write to `first_offer.customer`, the `customer` fact of four
  orders, the record read's `offer.customer`. Old values stay in the database, unread.
- Links in order facts: `MATERIALS_FOR`, `linksFor`, `MATERIAL_ORDER`. The link in `brief.materials_new`.
- The offer in order facts: `offer`, `price`, `pay`, `terms` and `promise` in ten orders.
- The per-need rules for one_pager, website and deck, and their one-a-day cap and 7 day wait.
- After the review: the record's three links, `KIT_CUT_ORDER`, the cleaning of invisible characters in the record
  and the why line (they are refused now).
- Tool text: the sentences for `founder_says` and top-level `materials`, and the line that repeated who each
  message kind is for (the code refuses it with a plain reason).

## Gates

Run once after the review fixes, on 584c371c plus comments, 2026-12-10, with
`DATABASE_URL=postgresql://localhost:5432/earnkit_test`.

| Gate | Result |
|---|---|
| `tsc --noEmit` | clean |
| `pnpm lint` | 2 errors, 2 warnings, all on main before this branch (`cron.test.ts`, `owner-digest.test.ts`, `applicants.ts`) |
| `pnpm test` | 2,676 tests, 2,673 pass, 3 fail: the 3 that fail on main (L1g-4, official-reader items 3 and 5) |
| `pnpm test:flags-on` | 2,676 tests, 2,673 pass, the same 3 fail |
| Brain tests alone | 296 pass, 0 fail (265 on v2.2, 285 before the review) |
| `next build` | passes; `.next` removed after |

## Sizes against the budgets (characters, after the review)

| Measure | Calls | Size | Budget |
|---|---|---|---|
| tool_list | 1 | 5,230 | 5,250 |
| day | 1 | 3,381 | 3,500 |
| setup_day | 1 | 2,112 | 4,200 |
| record_day (a setup day showing the longest proposed record) | 1 | 982 | 4,200 |
| kit_day (a day held by the kit, longest record) | 1 | 2,930 | 3,500 |
| report | 1 | 143 | 700 |
| steady_day (carries the record) | 3 | 3,687 | 5,250 |
| nothing_due | 1 | 137 | 525 |
| record_read | 1 | 2,979 | 7,000 |
| people_day | 1 | 3,408 | 3,500 |
| people_record | 1 | 5,295 | 7,000 |
| lanes_day | 1 | 3,336 | 3,500 |
| lanes_day_worst | 1 | 3,367 | 3,500 |
| lanes_record | 1 | 6,866 | 7,000 |
| idea_to_first_payment | 14 | 12,402 | 28,000 and 15 calls |
| Worst of the 22 review cases (promise 500, payment link 300, 10 long people, six links of 150) | 1 | 3,486 | 3,500 |

No budget was raised. `RECORD_PEOPLE_CHARS` went from 2,500 to 2,000 (the people list in the record read).

## Rulings taken alone (the owner may overturn each)

1. The founder's tap for the gate `record` confirms the record in the report that carries it. The safeguards: the
   proposal comes from an earlier report, a `day` reply showed it in the last 14 days, and the tap names its id.
2. The record is sent whole. There is no edit of one field. It holds words only.
3. With no record no draft of any kind is taken, in any stage. The live `earnkit` project gets one order,
   `record`, on its next day, and nothing else until the founder's yes. Nothing is copied from `idea_raw`.
4. A project made with idea "none" keeps its `intake-ideas` order until a record is proposed.
5. The offer field `customer` is deleted. `record.buyers` is who buys.
6. The record, the offer and the links travel once on the reply. This reverses review item 6 of v2.2 (links
   inside the orders that use them).
7. Hidden text is refused, not cleaned. This also refuses an emoji with a variation selector, and a zero-width
   joiner or non-joiner, which some names in Indic and Persian scripts use. The founder would have to write such a
   name without it. Said here because it is a real cost of the rule the review asked for.
8. The last guard may leave people off an order's list on a very full day. They stay approved or due and are
   named the next day. Nothing is said in `held` for it: `held` names lanes, and Sell is not held.
9. When the order for more people is cut for usage while the reply orders stay, `held` does not name Sell, so
   Chief does not stop the replies.
10. The contract order goes to Chief, as a one page template. It is not legal advice and no lawyer reads it.
11. Setup takes one more date: the record is confirmed on the first, the intake orders come on the next.
12. A first draft sent the same day the kit completes is refused (no order was issued for it). It is ordered the
    next day.
13. A refused link sent in place of a kept one makes the brief name the kept link again. The founder sees the
    kind once more; nothing tells him a replacement was refused.

Changed by the review, no longer mine: the kit is two links (was four); Materials is no longer cut last.

## Open owner items

- Paste the new routine and the "New in v2.3" block into Chief (`docs/earnkit-v2/chief-routine.md`).
- Answer Chief's record questions once, then say yes to the proposal in the next brief.

## Deploy steps

1. Merge the PR. No new environment variable, cron, service or paid API.
2. `pnpm db:migrate` on production. It adds `brain_projects.record` with a default. It copies nothing and can run
   twice.
3. Deploy the frontend service the usual way (`railway up`). The flag `brain` stays owner only.
4. Check: `day` on the owner's project returns one order, `record`, and no `founder_says`. If today's day row
   was made before the deploy, the same call still returns the record order alone.
5. The owner pastes the routine and the "New in v2.3" block into Chief.

### The operator's SQL line (a kit link written by hand)

One statement per link. Replace the kind, the address, the host and the slug.

```sql
UPDATE brain_projects SET materials = materials || jsonb_build_object('one_pager', jsonb_build_object('url', 'https://example.com/one-pager', 'host', 'example.com', 'on', to_char(now(), 'YYYY-MM-DD'), 'said', '')) WHERE slug = 'earnkit';
```

The kinds are one_pager, website, deck, contract, demo_video, founder_video. The kit is the first two. The address is https with no `?` and
no `#`: the code does not check a line written by hand. The empty `said` makes the next brief name the link once.
`kit.test.ts` runs this statement for the two kit kinds and sees the gate open. A slug is unique across
all founders, so the statement touches one project.

## Not done, not verified

- Nothing was run against production. The live project was not read.
- No link is ever opened. A kit of two dead links opens the gate.
- The yes is Chief's word. A bot that proposes a false record, calls `day` and reports a false yes with the id
  gets it confirmed. The brain makes that take three calls and leaves `record_confirmed` in the events.
- A bot that swaps the proposal and calls `day` itself gets the new id. The id stops a tap for a version the
  latest reply did not show; it cannot prove the founder read that reply.
- A why line stored before this version is not checked again when it is shown. The live project has no people.
- Result notes, draft keys and `inbound_message` text do not pass the hidden-text check: none is shown to the
  founder for a yes. The shipped note in the content order is cleaned when shown.
- The reviewer's probes were run by hand for the budget cases (u, u2). The others (r, t, k, h) are covered by
  tests written from them, not re-run as files.
- The theoretical worst day is bounded by the last guard, not by measuring every combination.

## PR text

Title: Brain v2.3: the record and the kit

```
Two failures of the first live use: a bot saved a stray chat line as the idea, and there was nothing to send a
buyer who asked for more.

- The record. A short record of the founder and the company (name, about, company, idea, buyers; words only, 600
  characters). A bot proposes it, the next day reply shows it with an id, and it becomes the record only on the
  founder's yes for that id in a later report. Until then the only order is to get it confirmed, and no draft is
  taken. The idea given at creation is a note and is in no reply. Every day reply with orders carries the
  confirmed record once, and the tool text says to state nothing that is not in it.
- Hidden text is refused, never cleaned: tag characters, zero-width and bidi marks, variation selectors, blank
  fillers, stacked marks. In the record, the why line and the offer.
- The kit. No first message before the one-pager and the website each have a link. While one is missing its order
  comes every day, before Sell, and the brief says "No outreach yet: ..." in one line. The deck and a new kind,
  contract, are asked for next and hold nothing. Replies are never cut for kit work.
- No day reply is over 3,500 characters, at any length of promise, link, record or people list. The offer, the
  record and the links travel once on the reply.
- Deleted: founder_says, the raw idea in replies, the offer field customer, links and the offer repeated in
  orders, the per-need material rules for kit kinds.
- An independent review found one blocker and six fixes. All are in, with tests. The ledger lists them.

No new tool, table, cron, service, env var or paid API. `find` and `track` are unchanged. Migration: one column
with a default. Flag `brain` stays owner only. The live project has no record: its next day asks for one.

Tests: 296 brain tests; the full suite 2,673 of 2,676, the 3 failures are on main. Sizes: tool list 5,230 of 5,250; fullest sample day 3,408 of 3,500; worst review case 3,486. Rulings
and the operator's SQL line are in docs/design-docs-and-implementation-plans/brain-v2-3-sdd-ledger.md.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```

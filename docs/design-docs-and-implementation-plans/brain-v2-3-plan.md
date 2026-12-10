# Brain v2.3 plan: the record and the kit

Design: `brain-v2-design.md`. Builds on v2.2 (`brain-v2-2-plan.md`). Branch `brain-v2-3`. One PR. Flag `brain` stays
owner only. Ledger: `brain-v2-3-sdd-ledger.md`. Date: 2026-12-10.

## Why

Two failures from the founder's first live use.

A. A bot saved a stray chat line as the project's idea and the brain took it. Another bot later fixed it in the
   database. The brain must hold the facts about the founder and the company, so no bot fills a gap from memory.
B. The founder cannot reach out: nothing exists to send a buyer who says "tell me more". v2.2 asked for materials
   one a day, only when needed, and dropped them first when usage was tight.

## Decisions

### The record

1. One column, `brain_projects.record` (jsonb): `confirmed` (the record and its date) and `proposed` (a record, the
   report call that proposed it, its date, and the date a `day` reply showed it).
2. The fields, all one line of plain text: `name` (60), `about` (the founder in one line, 120), `company` (one line,
   120), `idea` (one sentence, 160), `buyers` (1 or 2 lines, 100 each), and the links `site`, `x`, `github` (checked
   like a material link; `x` on x.com or twitter.com, `github` on github.com). The whole record holds at most 600
   characters. Invisible, bidi and control characters are taken out. A field over its size, a record over 600, or a
   value the secret scrubber would change is refused, never cut.
3. A bot proposes with the event `record_set`: the whole record each time. It is a claim. It is never accepted as
   untrusted. A killed project takes none.
4. `day` shows a proposed record in `brief.record_proposed` and asks for the yes (`needs_yes: record`). It stamps
   the proposal as shown.
5. The founder's yes is a tap for the gate `record`. It confirms the proposal only when a `day` reply showed that
   proposal, in a later report than the one that proposed it. The yes is used once: the proposal is consumed. A
   proposal sent after the tap is a new proposal and needs its own yes.
6. A change goes the same way. Every confirmation writes the brain's own event `record_confirmed` with the new record
   and the one it replaced.
7. No confirmed record: the project does not leave intake, and the only order is `record` (to Chief: write the
   record with the founder and propose it). While a proposal waits there is no order: the brief asks for the yes.
   No draft of any kind is taken. A project with no idea given keeps its one `intake-ideas` order until a record
   is proposed.
8. The idea given when the project was made is a raw note. It stays in `idea_raw` for the retry check and is in no
   order, no brief and no read.
9. Every `day` reply with orders carries the confirmed record once, in `record`. No order repeats it. The tool text
   says: say nothing about the founder or the company that is not in the record.
10. The live `earnkit` project has no record. Its next day is the `record` order alone. Nothing is copied from
    `idea_raw`.

### The kit

1. A new material kind, `contract`: a link to the contract template.
2. The sales kit is four links: one_pager, website, deck, contract.
3. One rule: no first message before the kit is complete. `sell-first` is not issued and a first draft is refused.
   The rule that guarantees "someone says tell me more, the founder has something to send" is that nobody is
   written to before all four exist. Follow-ups and replies to people already written to are not gated.
4. While the kit is incomplete every missing kit kind has its order every day (no cap of one, no wait of 7 days).
   Material orders are listed before Sell.
5. While the kit is incomplete Materials is the last lane dropped when usage is tight, and is never left out for
   room. Once it is complete the v2.2 order holds.
6. The brief says what is missing in one line: "No outreach yet: the one-pager and the page are not ready."
7. `sell-people` still runs while the kit is built: finding people is not outreach.
8. The links travel once, on the reply (`links`), when an order of Sell, Content or Grants is issued. No order
   repeats a link. (Changed during the build: links in each order did not fit the day budget beside the record.)
9. The two videos keep their v2.2 rules (one a day, by need, asked again after 7 days), after the kit is complete.
10. The operator may record a link in the database. The one SQL line is in the ledger.

## Deleted first

- `founder_says` on the day reply and `project.idea` in the record read: the raw idea is in no reply.
- `DayFacts.idea`: orders and the intake exit read the confirmed record.
- The offer field `customer` (`offer_set`, `first_offer.customer`, the `customer` fact of four orders, the
  record read's `offer.customer`): the record's `buyers` replace it.
- The per-need rules for one_pager, website and deck (`offerSet`, `grantsFit`), and the one-a-day cap and 7 day
  wait for kit kinds.
- The offer and customer facts repeated in each material order.
- Two stale sentences of the tool text (`founder_says`, top-level `materials`).
- Links in order facts (`MATERIALS_FOR`, `linksFor`, `MATERIAL_ORDER`) and the link in `brief.materials_new`.

## Tasks

Tests first for each. `DATABASE_URL=postgresql://localhost:5432/earnkit_test`.

| # | Task | Tests | Done when |
|---|---|---|---|
| 1 | Plan and ledger | | Committed |
| 2 | The record: schema, `record_set`, the tap, the brief, the `record` order, the hold; deletions of the raw idea and `customer` | record, guards, day, orders, offer | A record reaches orders only after a yes on a shown proposal |
| 3 | The kit: `contract`, the gate, material orders first and last to drop, the brief line | kit, materials, usage | A first draft is refused until four links are kept |
| 4 | Samples, budgets, tool text, the record read | budget, mcp, read | Every size inside its budget |
| 5 | The hostile bot, as tests | hostile | Every case of the brief is a test |
| 6 | Docs, the Chief routine, the gates | | Gates run once, clean git status |

As built: tasks 2 to 5 landed in one commit, because the record and the kit change the same files (`orders.ts`,
`day.ts`, `report.ts`, `samples.ts`). The founder's tap for the gate `record` confirms by itself; there is no
separate confirm event from a bot. Room: when the record and the links are at their longest, the order for more
people and then Build may wait a date; the orders that draft messages never do.

## The owner's six questions, for v2.3

1. **What is missing?** A check that a link opens. A way for the founder to correct one field without the whole
   record going round. The founder's other facts a buyer asks about (past companies, numbers) beyond one line.
2. **What is excessive?** Four links before any outreach is a real wait. If the deck or the contract proves slow,
   the gate can fall back to one_pager and website with one constant.
3. **Decisions EarnKit now takes for him.** That nobody is written to before the kit exists. That the bots may say
   only what the record says.
4. **Would a customer pay?** Not for this alone. It removes two reasons the loop failed on day one.
5. **Blind spots.** The yes is still Chief's word. A bot can propose a wrong record and report a yes the founder
   never gave; the brain only makes that take two reports and a day reply. A kit link is never opened.
6. **System gaps.** Setup takes one more date: the record is confirmed on the first, the intake checks start on
   the next.

| Count | v2.2 | v2.3 planned |
|---|---|---|
| Founder minutes a day | 12 to 17 | the same; plus about 3 once, to read and confirm the record |
| Decisions asked a day | 2 | 2; plus 1 once (the record) |
| Setup steps | 5 | 6: the record is new. Raised on purpose: it is what stops a bot inventing the company |

## Changed by the independent review (2026-12-10)

The ledger has the list. In short: hidden text is refused; the record is words only (no links); the tap names the
proposal's id; the kit is the one-pager and the website, with the deck and the contract asked for next; replies are
never cut for kit work; the offer travels once on the reply; no day reply is over 3,500 characters; a first message
is not recorded as sent while the record or the kit is missing. Where the decisions above say four links, three
record links, or Materials dropped last, the review's rule holds.


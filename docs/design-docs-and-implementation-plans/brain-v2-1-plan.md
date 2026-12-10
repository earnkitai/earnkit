# Brain v2.1 plan: people

Design: `brain-v2-design.md` ("People: the founder's CRM", "Memory"). Builds on v2.0 (`brain-v2-0-plan.md`).
Branch `brain-v2-1`. One PR. Flag `brain` stays owner only. Ledger: `brain-v2-1-sdd-ledger.md`.
Date: 2026-12-10.

## What it is

EarnKit keeps the founder's people list. Growth fills it. The founder sees it only in Chief's chat. One concept,
"a person": one row per project per person in a new table, `brain_people`. The skip mark, the approval, the draft,
the send, the reply, the call and the payment are all facts on that row.

## Decisions

1. **Ideal customer.** No change. `customer` on `offer_set` (300 characters, in `first_offer`) is the few lines:
   who, the pain, where they are. It is set with the founder's yes for `first_offer`, as today.
2. **The order for Growth.** A new Sell order, `sell-people`, in validate, build and sell, due when the customer
   line is set, a source is open and fewer than 50 suggested people wait for an answer. Facts: the customer line,
   the sources still open in the order x, linkedin, email, and `max` (20 a day, less when the list is near 50).
   A source the agent cannot read is reported once as the event `source_unreadable`. It is stored in
   `brain_projects.people_off`, named in the next brief once, and left out of the order until the operator
   clears the column.
3. **Suggestions.** `report` takes `people`: each with `person` (the `person()` form), `channel` (x_dm, linkedin,
   email), `source` (x, linkedin, email), `known` (warm, cold) and `why` (one line: secrets scrubbed, one line,
   cut to 90 characters). Taken only when the day issued `sell-people`, within the day's `max` and the 50.
   A person already on the project's list is a duplicate and nothing changes. A person skipped in any of the
   founder's projects is refused.
4. **The brief and the approval.** `brief.people.suggested` shows the suggested people still unanswered: warm
   before cold, then source order, at most 10 and at most 1,000 characters; `more` counts the rest. Showing a
   person stamps `shown_on`. The founder's answer is a tap for the gate `people` with `approved` (a list, or
   `"all"`) and `skipped`. Approval is taken only for a person of this project who is suggested and was shown in
   a `day` reply, so the suggestion, the day and the tap are three calls. The tap's call id is kept on the row:
   a draft in the same report is refused. A skip is final, holds across the founder's projects, and can name a
   person who was never suggested (as the v2.0 skip mark could).
5. **Drafts.** `sell-first` is due only when approved people wait. Its facts list who to draft for today by
   channel (`people: { x_dm: [...], linkedin: [...], email: [...] }`): approved with no live or sent first
   message, warm first, then channel order, cut to the smaller of the batch room (15 less carried) and what is
   left of the 25 first messages in 24 hours. A first draft is refused unless the person is approved in an
   earlier report and has no other first message. A follow-up is refused unless the person was sent a first
   message. A reply (an answer to a buyer's message, a welcome) is still for anyone not skipped: see ruling 3.
6. **Status.** suggested, approved, drafted, sent, replied, call, paid. It only moves forward. Approved by the
   tap; drafted when the draft is stored; sent by the batch tap; replied and call by the event `person_status`
   (Growth's claim); paid by `person_status` with a `stripe_id` that is a verified live payment row of this
   project, not reversed, matched to no other person (`money_id` is unique). The amount shown is read from the
   money row. The brief and the record count sent and paid, and show replied and call under `reported`.
7. **The record read.** `people`: counts (suggested, approved, drafted, sent, paid, skipped), `reported`
   (replied, call), and the people by status from paid down to approved, at most 60, with `more`.
8. **Budgets.** Two new samples and budgets: `people_day` (a day with ten suggested people, 3,500 characters)
   and `people_record` (the record with a list of 60, 7,000). The tool list stays under 5,250.

## Deleted from v2.0

- The `list_mark` event, `MARKS`, the go mark and its check. A skip is the `people` tap; old skip marks are
  copied into `brain_people` by the migration.
- `skippedPeople` reading events: it reads `brain_people`.
- The follow-up query over send events: the people due a follow-up are read from `brain_people`.
- `sell-first` asking Growth to find people while drafting, and its `channels` fact.
- A follow-up or a first message to a person who is not on the list.

## Rulings taken alone (for the owner to overturn)

1. One row is one address. A person with an X handle and an email is two rows if Growth reports both. Each
   row has one channel.
2. (Changed 2026-12-10 by the coordinator.) Suggested on day D, shown in the brief of D+1, drafted, approved and
   sent on D+1. A first draft may wait with a suggested person; the founder approves and sends in one answer, which
   Chief reports in two reports: the `people` tap, then the `batch` tap. The batch tap records a first message as
   sent only for a person approved in an earlier report. A skip drops the waiting draft. At most 10 first drafts
   wait for suggested people.
3. (Changed 2026-12-10 by the coordinator.) A reply is drafted only for a person on the list who was sent a message.
   A person who wrote in first is suggested with source `inbound`, shown first in the brief, and gets a first
   message like anyone else. The batch tap adds nobody to the list.
4. Twenty suggestions a day, pause at 50 unanswered.
5. `why` is 90 characters. The brief shows fewer than ten when ten do not fit in 1,000 characters.
6. (Removed after review.) People are approved by name only: the brief shows at most ten.
7. A status never moves back. A person whose draft was dropped or skipped in the batch stays `drafted` and is
   listed for a draft again.
8. Paid is Growth's match of a checked payment to a person. The payment and its amount are checked; who paid is
   claimed. A buyer not on the list is added as `paid`. A reversed payment stops counting as paid.
9. Replied and call need a person who was sent a message.
10. No operator tool: `people_off` is cleared by a database update, like the four settings.

## Tasks

Tests first for each. `DATABASE_URL=postgresql://localhost:5432/earnkit_test`.

| # | Task | Tests first | Done when |
|---|---|---|---|
| 1 | A new project takes its four settings from the founder's latest other project. The record read names the routine time and the brief time apart (coordinator, from the owner's live report) | projects, read | A second project keeps Sunday; `settings` has `routine_at` and `founder_reads_brief_at` |
| 2 | Schema: `brain_people`, `people_off`, the copy of old skip marks and sent first messages, account deletion | schema | Schema guard green, a second run changes nothing |
| 3 | `people.ts`: the suggestion, `sell-people`, `source_unreadable`, `report.people` | people, orders | Suggestions are stored within the limits; a blocked source leaves the order |
| 4 | The `people` tap: approve and skip. Delete `list_mark`; `skippedPeople` reads the list | people, guards, report | Skip properties of v2.0 hold on the list |
| 5 | Drafts only for approved people; `sell-first` lists who; drafted and sent on the row; follow-ups from the list | people, day, report | A draft for a person not approved is refused |
| 6 | `person_status`: replied, call, paid | people | Paid needs a verified payment of this project, once |
| 7 | `brief.people` in `day`; `people` in the record read | people, read | Ten shown, the rest counted; claims under `reported` |
| 8 | Tool text, samples, budgets, the journey with people | budget, journey, mcp, copy | Every sample inside its budget |
| 9 | The yes-family self-check, as tests | people | The eight cases of the brief are tests |
| 10 | Docs, the Chief routine, the gates | | Gates run once, clean git status |

## The owner's six questions, for v2.1

1. **What does the founder do each day?** Reads one brief. Answers the people shown (yes to all, or names to
   skip), sends the batch, answers any other yes.
2. **What does EarnKit keep?** The list: who, channel, how known, one why line, and each person's status.
3. **What is checked and what is claimed?** Checked or recorded by EarnKit: approved, drafted, sent, paid amount.
   Claimed by Growth: fit, why, warm or cold, replied, call, who a payment is from.
4. **What can a bot not do?** Message a person the founder did not approve with a first message or a follow-up,
   bring back a skipped person, mark a person paid without a verified payment, use one payment twice.
5. **What does it cost in usage?** One more order a day and at most 1,000 characters of people in the brief.
6. **What did it delete?** The list mark, the go mark, and Growth choosing who gets a first message.

| Count | v2.0 | v2.1 planned |
|---|---|---|
| Founder minutes a day | 10 to 15, not measured | the same plus under 1 minute for the people answer |
| Decisions asked a day | 1 (the batch) | 2 on a day with suggestions: the people and the batch, in one brief. Tied to revenue: the founder picks who is messaged |
| Setup steps | 5 | 5. No new step: the customer line is part of the offer |

## Changed after the independent review (2026-12-10)

`approved: "all"` and `counts_as_first` are deleted. `person()` is strict (NFKC, invisible characters out, a fixed
set of characters, X addresses as the handle alone, 60 characters). A reply needs a person reported as replied in an
earlier report, one waiting at a time, 3 in 24 hours. A source mark is one a report and ends after 7 days. The
record's list is cut by characters. A skip refuses `paid`; a reversed payment lets go of its person. A batch tap
whose every key is refused closes nothing. A dropped batch holds nothing. Details in the ledger, "Review".

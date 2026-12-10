# Brain v2 design: one loop, one brief a day

Status: direction and decisions agreed by the owner on 2026-12-09. Nothing here is built. v2.0 gets its own plan after v1.1 ships.
Date: 2026-12-09.

## Intent

EarnKit runs a company from an idea, with the founder taking part once a day. The owner uses it on EarnKit
itself first. When it earns for him, it becomes the product for other non-technical founders.

Brain and hands stay. EarnKit is the brain. The founder's personal agent team (Grok Bot in this version) is the
hands.

## What EarnKit owns, and what it does not

Rule: EarnKit builds only what is still an asset when AI is far better than today.

| EarnKit owns (the asset) | The agent does (not ours to build) |
|---|---|
| The company's record: offer, ideal customer, people, sends, replies, posts, materials, applications, payments | Writing, research, X search, code, design, video |
| Proof: payments checked against Stripe, wins checked against the source | Sending messages and posting, with the founder's tap |
| The order of work and the gates: what is due today, and what must be true to move on | How to do each piece of work |
| The program catalog and what happened to every application | Reading a program's page |
| What worked across companies: which offers sold, which messages got replies, which programs said yes | |
| The day's budget: how much work fits in the founder's usage | |

What this deletes from v1: the brain stops teaching. v1 sends up to 12,000 characters of how-to text with every
reply. A better model needs less of it each year, and it is the largest cost today. v2 sends the goal, what
done looks like and the facts the brain already holds.

## Goals

1. The full loop runs every day without the founder starting it.
2. The founder deals with Chief only: one brief a day, answered with taps.
3. A week of the loop fits inside the founder's usage limit, with room left for his own work.
4. Selling and grants run side by side and share the same materials.
5. Every number the founder sees is checked, not claimed.

## The test of the whole thing (owner, 2026-12-09)

The founder's day is the daily brief: he sends and posts what was prepared, answers the yes questions, and the
company keeps moving inside the usage budget. Each version reports three counts for the owner's own use on EarnKit:

- minutes the founder spent that day on the loop (target: 15 or under),
- decisions asked of him that day (target: one batch),
- setup steps to start a project (target: lower or equal each version).

A version that raises any of the three without a reason tied to revenue has failed.

## Not goals in v2

- Agents other than Grok Bot.
- A second founder on their own Stripe account. It stays the owner's setup step.
- Subscriptions. One-time prices only, as in v1.
- EarnKit sending or posting anything itself. The founder's account sends, after his tap.

## Anti-goals

- A reply that repeats text the bot was already given.
- A step that asks a bot for something no tool can record.
- A number in the brief that came from a bot's claim.
- Posting or replying on X with no founder tap. It risks the account that the whole plan depends on.

## The loop

```
idea -> validate -> build + sell -> money
                        |
        four lanes run every day after validate:
        Sell      X, then LinkedIn, then email
        Grants    find, draft, apply, track (the tools that exist today)
        Content   one post a day, and replies to other people's posts
        Materials one-pager, deck, website, demo video, founder video
```

An idea comes from one of three places: the founder's own project, the founder's idea, or the system. For the
system case the brain offers ideas from open programs' requests in the catalog.

Selling starts in validate, before the build. The build is the smallest thing the first buyer needs.

Materials are made once and stored as links on the project. Sell and Grants both read them. A grant draft and a
sales message point at the same one-pager, deck and demo.

## The day

One routine, once a day, run by Chief.

1. **Chief checks in once.** The reply is the whole day for every role: the work orders, each with a goal, what
   done looks like, the facts needed and who does it. Specialists do not call EarnKit.
2. **The team works.** Chief hands each order to its role and collects the results.
3. **Chief reports once.** One report carries every result.
4. **Chief sends the founder one brief.** Money first, then what needs a yes: the messages to send, the post, the
   grant application, any stage move. The founder taps. Chief reports the taps.

If nothing is due, the check-in says so in one line with the time to come back, and the routine ends.

The founder still sees a card from Growth or Researcher only when he opens one from the brief.

## Keeping the founder selling (owner, 2026-12-09)

The founder likes building and avoids selling and posting. The system is built to pull him out of that.

- The brief opens with what he did not do: yesterday's unsent messages and unposted post, carried over, before
  anything new.
- Selling comes before building in the day's order. While a day's batch sits unsent, the brain gives the team no
  new build orders for that project. Sell, Grants and Content orders continue.
- The brief shows the streak: days in a row with the batch sent and the post made.
- A missed day costs nothing extra. The batch carries over once; older drafts are dropped, not piled up.

Chief does the pushing in its own words. The brain supplies the facts: what was prepared, what was sent, the
streak.

## People: the founder's CRM (owner, 2026-12-09)

EarnKit holds the list. Growth fills it and keeps it current. The founder sees it only in Chief's chat. There is
no page to open: the founder's one interface is Chief.

- Growth goes through the people the founder already has, in this order: X followers, LinkedIn connections,
  email contacts. It marks the ones who fit the ideal customer, with one line on why and how the founder knows
  them. A source the agent cannot read yet is skipped and named in the brief once.
- Chief's daily brief shows the day's suggested people, best fit first, at most ten. The founder answers in the
  chat: yes to all, or which to skip.
- Approved people enter the send batch, warm ones first, in the channel order X, LinkedIn, email.
- Each person's row updates as things happen: drafted, sent, replied, call, paid. Sent is recorded when the
  founder's tap sends it; replied when Growth reads the reply.
- A payment that matches a person closes the row with the checked amount.
- When the founder asks Chief "who have I reached" or "who replied", Chief reads the list from EarnKit and answers.

Nothing for the founder to edit or maintain, and no web page in this version.

## Usage budget

- The founder sets how much of the week's usage EarnKit may spend. Chief reports the usage figure with each
  report, as it does today.
- The brain sizes the day to what is left: it cuts lanes in a fixed order, Materials first, then Content, then
  Grants without a deadline this week, and Sell last.
- Only Chief's session loads EarnKit's tools, and only the brain's tools. Today every bot loads seven tools.

| | v1 today | v2 target |
|---|---|---|
| Tool text loaded per session | about 7,300 tokens, in each of five bots | under 1,500, in Chief only |
| Brain text on a steady day | 8,400 to 9,400 tokens, 8 to 9 calls | under 1,500, 2 to 3 calls |
| A day with nothing due | about 1,500 tokens, 5 calls | under 150, 1 call |
| Idea to first payment | about 62 calls, 52,000 tokens | under 15 calls, 8,000 tokens |

These count EarnKit's text only. The bots' own thinking is theirs, and smaller orders reduce it too.

## Memory: what EarnKit keeps and what the agent keeps (owner, 2026-12-09)

The agent's own memory gets better every year and is run by a far larger company. EarnKit does not copy it.
EarnKit keeps only what is checked, shared across companies, or needed to gate the loop.

| EarnKit keeps | The agent's memory keeps |
|---|---|
| The offer and the ideal customer, each in a few lines | The full plan, notes and research |
| People: who, channel, how known, and the status of each (drafted, sent, replied, call, paid) | The conversation with each person, and what to say next |
| Sends and posts: that it happened, when, the link, and the counts a day later | The founder's tone, his past posts, drafts and what he rejected |
| Materials: kind, link, date | The working files |
| Applications and their results | Program notes |
| Payments, checked | |
| The stage, the gates passed, the streak, the usage figure | How the team likes to work |

This also removes a v1 problem: a long plan no longer has to fit in EarnKit, because EarnKit holds the short
form and the agent holds the rest.

One read call returns EarnKit's side, so Chief can answer the founder and a fresh bot has the state that matters.

## What gets deleted

| Deleted | Replaced by |
|---|---|
| Five roles checking in on their own | One check-in by Chief |
| How-to reference text in replies | Goal, done-looks-like, facts |
| One step per round trip | The day's orders in one reply |
| The 20-hour wait | Calendar days in the founder's time zone |
| The CFO's own routine | Money lines in Chief's brief |
| A separate discover stage | Intake with no idea given |
| Grant tools loaded in brain sessions | Grants lane orders that name the tool call |
| `screen` and `record` in Chief's tool list | The brain's read call |

## Owner decisions (2026-12-09)

1. **Replies and posts on X.** Bots draft. The founder taps once a day to send the batch. Nothing posts with no tap.
2. **Gates.** A yes is needed only for money, stage moves and the day's outbound batch. Everything else runs.
3. **Budget.** EarnKit may spend 75 percent of the week's usage.
4. **The daily brief.** 9:30 am, Asia/Kolkata. The routine starts early enough that the brief is waiting at 9:30.
   The owner's other options were 7:30 am and 10:00 am, so the time is a setting on the project, not a constant.
5. **Agent.** Grok Bot only in this version.
6. **Who the founder deals with.** Chief, daily. Cards from Growth and Researcher are fine to open from the brief.

## Build order

Each version is used by the owner on EarnKit for some days before the next starts.

| Version | What | Proves |
|---|---|---|
| v1.1 | The loop fixes in progress | The v1 loop reaches a payment |
| v2.0 | One check-in, one report, one brief; thin replies; the read call; budget; calendar days | The loop runs daily inside the limit |
| v2.1 | People: the follower scan, approval in Chief's chat, the send batch in channel order, rows that update | Warm outreach from the record, and a reply or payment |
| v2.2 | Materials, the Grants lane joined to the project, Content | Two branches on shared materials, daily posts |

## Left to the builder

Table shapes, the reply format, the migration from v1 runs, and how v1's steps map to orders.

## Changed during the build (v2.0, 2026-12-09)

- Two tools, `day` and `report`, at their own address `/mcp/brain`. The read is `day` with `read: "record"`.
- The 25 cap is first messages in any 24 hours, not a calendar day, so a time zone change cannot reset it.
- A send is marked sent only by the founder's batch tap, reported in a later call than the one that drafted it.
- After the review (2026-12-09): a yes takes effect in the report after the one that records it, once, and only
  after a `day` reply in the current stage. One stage move in a report. The legal review needs its own yes.
- Zone, brief time, usage share and reset day are columns the operator changes. No tool changes them.
- A skip is final and holds across the founder's projects. One follow-up per person. The limits (25 first
  messages, 10 follow-ups in 24 hours) count across the founder's projects.
- A batch skipped whole is closed: nothing is carried and Build is not held. The streak still needs one sent.
- No stated payments, no post or refund events. A report is always for the latest served day.
- No post drafts in v2.0. The ideal customer is one line on the offer; there is no problem field.
- Refunds and disputes are read again in Stripe once a day.
- The minutes do not fall: Grok Bot shows one Send card per message. EarnKit records one tap for the batch.
- Measured: tool list 1,331 tokens, steady day 643 tokens in 3 calls, nothing due 40 tokens, idea to first
  payment 2,056 tokens in 12 calls. Every ruling is in `brain-v2-0-sdd-ledger.md`.

## Changed during the build (v2.1, 2026-12-10)

- One table, `brain_people`: one row per project per person. The skip mark of v2.0 is a row of it, so the list and
  the skips are one thing. `list_mark` is deleted.
- The ideal customer stays the one `customer` line on the offer (300 characters).
- A new order, `sell-people`, asks Growth for up to 20 suggestions a day and pauses at 50 unanswered. `sell-first`
  no longer asks Growth to find people: it lists the approved people to draft for, by channel.
- Suggested on one day; shown, drafted, approved and sent the next. `sell-first` is issued when suggested people
  wait, so a first draft waits with each person the brief shows. The founder approves and sends in one answer; Chief
  reports the `people` tap first and the `batch` tap in the next report.
- An approval is taken only for a person a `day` reply showed. The batch tap records a first message as sent only
  for a person approved in an earlier report. A skip drops the draft that waits for the person.
- Every draft needs a person on the list: a first message one suggested or approved, a follow-up and a reply one
  who was sent a message. A person who wrote in first is suggested with source `inbound` and shown first.
- Replied and call are Growth's claims and are shown under `reported`. Paid is Growth's match of a person to a
  payment row EarnKit checked in Stripe: the amount is checked, who paid is claimed. One payment, one person.
- "A source the agent cannot read" is the event `source_unreadable`; the operator clears it in the database.
- The brief shows as many suggested people as the day's 3,500 characters have room for, ten at most. On a full
  sell day that is about seven.
- A new project takes its time zone, brief time, usage share and reset day from the founder's latest project.
  The record read names `routine_at` and `founder_reads_brief_at` apart.
- After the review: people are approved by name only; a person is compared in a strict form (a look-alike is the
  same person or refused); a reply needs a person reported as replied in an earlier report, one at a time, 3 in 24
  hours; a source mark is one a report and ends after 7 days; a reversed payment lets go of its person; a dropped
  batch no longer holds Build.
- Every ruling is in `brain-v2-1-sdd-ledger.md`.

## Changed during the build (v2.2, 2026-12-10)

Plan `brain-v2-2-plan.md`, ledger `brain-v2-2-sdd-ledger.md`.

- One concept carries all three lanes: a thing prepared for the founder, with a key, and his tap. A post, a comment
  and a grant application are drafts in the day's batch beside the messages (kinds `post`, `comment`,
  `application`). No new argument, no new gate, no new table. Two columns on the project (`materials`, `grants`) and
  one counter on the day (`extras`).
- Content: one order a day to Growth (`content-post`) with numbers only. `checked` (payments, verified money,
  messages sent, the streaks) and `reported` (people replied, calls, the note of the latest shipped Build result,
  cut to 200 characters) are apart. A post and a comment name no person and go on `x` or `linkedin`: 1 and 3 a day,
  outside the 25 first messages. A comment is its own kind: `reply` stays a message to a person.
- A missed post never holds Build. Only unsent messages to people do. A tap that names only posts, comments or
  applications does not close a batch in which messages still wait.
- Materials: five kinds. A bot reports a link as the event `material`; EarnKit keeps the link (https, a public host
  name, no credentials, no port, plain characters, 150 at most), its host and the date, and never opens it. The
  brief names a new one on one date. The links travel once in every `day` reply. One material order a day at most,
  only for a kind a lane needs: one_pager and website once the offer is set, deck and demo_video once a grant
  program fits, founder_video after the first real payment. Asked again after 7 days when no link came.
- Grants: EarnKit runs its own search (`find`) in process at most once in 7 days, before the day's transaction, and
  keeps the top 3 programs on the project. `grants-apply` goes to Researcher until it has a done result. An
  application is taken only for a kept program that is open in the catalog, once per program, and is submitted only
  by the founder's tap. Applications are brain rows with the catalog id: `track` is not called, because under the
  shipping flags it wants proof and a checked final draft and takes its own locks.
- No project in the founder's grant record: the brief says so on one date (`grants_off`) and the lane is skipped.
- Usage: the cut order is materials, content, grants, build, start, grants closing within 7 days, sell. The order is
  strict. Costs are guesses: materials 1, content 0.5, grants 1.
- Room: a full steady day does not hold all three new lanes in 3,500 characters. A day that would be over leaves
  Materials, then Content, then Grants for the next date and names them in `held`. Sell, Start and Build are never
  left out for room. No budget was raised.
- Deleted: the `then` lines `THEN_FULL` and `THEN_NO_BATCH`, the channels `x_reply` and `other`, and the "not in
  v2.0" answer for a post.
- Security fixes of v2.1 found in review: `paid` is never an approval (an approval is `approved_at` and
  `approved_call` from an earlier report); a host prefix (`www.`, `m.`, `mobile.`) is cut only from a URL or host
  form, never from an email or a handle, and a skip or send stored in the old form still matches.
- After the independent review (2026-12-10). The grants search no longer calls `find`: it reads the open catalog
  and the public code facts and judges and ranks with the same pure pieces, so nothing of the grant product is
  written. The try is claimed first, the search has 4 seconds, and a failure never fails `day`. With no project of
  the same name in the grant record the lane is off (no fallback to the only project). One application per program
  per founder. `batch_tapped_at` is the tap on messages: a tap on a post alone closes the batch only when no message
  waits and every Sell order of the day has its result; `extras` counts what still waits. One post and 3 comments
  a date per founder. The post streak is dates in a row. A carried post is `carried.prepared`, not
  `carried.messages`. A link has no `?`, no `#` and nothing the secret scrubber would change, and travels in
  `facts.links` of the orders that use it, not on the reply. The two-form skip lookup is removed; an email with a
  path and a one-slash scheme are refused.

## Changed during the build (v2.3, 2026-12-10)

Plan `brain-v2-3-plan.md`, ledger `brain-v2-3-sdd-ledger.md`. Two failures of the first live use drive it: a bot
saved a stray chat line as the idea, and nothing existed to send a buyer who asked for more.

- The record: one column, `brain_projects.record`. Name, about, company, idea, buyers (1 or 2), and the links site, x
  and github; one clean line each, 600 characters in all. A bot proposes the whole record with `record_set`; `day`
  shows it in `brief.record_proposed` and stamps it shown; the founder's tap for the gate `record` confirms a shown
  proposal and consumes it. Each confirmation writes `record_confirmed` with the record it replaced.
- With no confirmed record the only order is `record` (or `intake-ideas` for a project with no idea), no draft is
  taken and the project does not leave intake. The idea given at creation is a raw note, in no reply.
- The confirmed record travels once on every `day` reply with orders (`record`). The material links travel once
  too (`links`); no order repeats one. The offer field `customer` is deleted: `record.buyers` replaces it.
- The kit: one_pager, website, deck and the new kind `contract`. One rule: no first message before all four have a
  link. `sell-first` is not issued and a first draft is refused. Follow-ups and replies are not gated.
- While the kit is incomplete each missing kind is ordered every day, before Sell; Materials is the last lane cut
  for usage and is never left out for room; `brief.kit` says what is missing. The videos keep the v2.2 rule.
- Room: the record and the links cost up to about 1,300 characters at their longest. A day that does not fit leaves
  Materials (kit complete only), Content, Grants, then the order for more people, then Build. The orders that draft
  messages are never left out. On a full steady day one of Content and Grants waits a date.
- The operator may write a kit link in the database: the one statement is in the ledger.

### After the independent review (v2.3, 2026-12-10)

These override the list above where they differ.

- Hidden text is refused, never cleaned. One check (`plain.ts`, exported by `guards.ts`): NFKC, then any format,
  private use, unassigned or lone surrogate code point, a variation selector, a filler that prints as nothing, or
  more than 2 combining marks on a letter refuses the value. It covers the record, the why line and the offer text.
- The record is words only: `site`, `x` and `github` are gone. Sizes are counted as a reply sends them.
- The tap for `record` names the proposal's `id` (a short hash of the record, in `brief.record_proposed`). A
  proposal shown more than 14 days ago is shown again first.
- The kit is the one-pager and the website. The deck and the contract are asked for next, one a day, and hold
  nothing.
- Usage: replies and follow-ups are cut last of all. While the kit is open its orders are kept before the order for
  more people (`kit` and `sell_new` in `usage.ts`). `KIT_CUT_ORDER` is deleted.
- The offer (promise, price, payment link, terms page) is on the reply once, in `offer`. No order carries it.
- No day reply is over 3,500 characters: after the lanes that may wait, Start and the kit orders wait, the links
  are cut to the kit's and then left out, and an order names fewer people.
- A batch tap does not record a first message as sent while the record or the kit is missing. A skip is taken.
- One link serves one kind of a project. Nothing another founder's project holds is read.


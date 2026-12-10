# Brain v2.2 plan: materials, grants, content

Design: `brain-v2-design.md` (the loop's four lanes, "What EarnKit owns", "Memory", "Keeping the founder selling").
Builds on v2.1 (`brain-v2-1-plan.md`). Branch `brain-v2-2`. One PR. Flag `brain` stays owner only.
Ledger: `brain-v2-2-sdd-ledger.md`. Date: 2026-12-10.

## What it is

Three lanes join the day beside Sell and Build. One concept carries two of them and half of the third: a thing
prepared for the founder with a key and a tap. A post, a comment and a grant application are drafts in the day's
batch, like a message. The founder posts or submits; Chief reports the key in the batch tap, in a later report than
the one that drafted it. A material is not tapped: it is a link a bot reports, shown to the founder once.

## Decisions

### Content

1. One order, `content-post`, to Growth, in validate, build, sell and deliver: today's post and up to 3 comments
   on other people's posts. Its facts are only what EarnKit checked or recorded, with claims apart:
   `checked` (payments and their total, messages sent, both streaks) and `reported` (people replied, calls, and
   what shipped: the note of the latest done `build-ship` result, cut to 200 characters, one line). No how-to text.
2. Two new draft kinds: `post` and `comment`, on the channels `x` and `linkedin`. They name no person. A post or
   comment that carries a person, or a channel that reaches one person (x_dm, email, whatsapp), is refused: a message
   to a person is `first`, `follow_up` or `reply` and goes through the people list. A comment is never a `reply`.
3. Caps: 1 post and 3 comments in a day's batch, carried ones counted in. They do not count toward the 15 and 10 of
   the batch or the 25 first messages in 24 hours.
4. A posted item is counted. A skipped one is closed. One left with no tap is carried once with the batch, then
   dropped, like a message.
5. The brief: `yesterday.post` (posted, skipped or not_posted) and `post_streak` (days in a row, back from the
   latest day with a post drafted, on which it was posted).
6. A missed post never holds Build. The hold reads only sales messages: Build is held while the batch carried into
   today has a first message, a follow-up or a reply unsent. The `streak` of v2.0 also reads sales messages only.
7. A batch tap that names only a post, a comment or an application does not close a batch in which sales messages
   still wait: they stay owed and are carried.

### Materials

1. Five kinds: one_pager, deck, website, demo_video, founder_video. Stored on the project as a link, its host and
   the date (`brain_projects.materials`). EarnKit never fetches a link.
2. A bot reports one with the event `material` (kind, url). The link is https only, no credentials, no IP literal,
   no localhost or single-label host, at most 150 characters, plain characters; the host is stored lowercase and shown
   beside it. A new link for a kind replaces the old one.
3. A link is a bot's claim. The brief names a new one once (`materials_new`); no yes is needed. Every day reply
   carries the links once, in `materials`, for every order to reuse. No order repeats them.
4. One material order a day at most, the first kind that is missing and needed:
   one_pager and website once the offer is set (before the first sell batch); deck when grant programs fit;
   demo_video when grant programs fit and the project is in build or later; founder_video after the first verified
   live payment. For founder_video the order is a short script and a shot list, and the founder records it.
5. An order with a done result and still no link is asked again after 7 days, not daily.

### Grants

1. EarnKit runs the existing `find` in process for the founder's builder, before the day's transaction, at most
   once in 7 days, and keeps the result on the project (`brain_projects.grants`: the date and at most 3 programs:
   id, name, money, closing date, the gap if any). A search that fails is tried again the next day. No `day` call
   waits on it otherwise.
2. The search needs a project in the founder's grant record: the one whose id or name is the brain project's name,
   else the only one. With none, the brief says so once (`grants_off`) and the lane is skipped. No setup question.
3. One order, `grants-apply`, to Researcher: the programs, straight from the catalog. It is due while a program of
   the latest search has no application and the order has no done result since that search.
4. A new draft kind, `application`, with `program` (the catalog id) in place of a person. Taken only for a program
   in the project's kept search, still open in the catalog, once per program. At most 3 in a batch. The founder
   submits; the batch tap records it, after the catalog says the program is still open.
5. Recorded as brain rows, not through `track`: with the shipping flags `track` needs a proof link and the checked
   final draft, which the brain never holds, and it takes its own locks. Results (won, rejected) stay `track`'s.
   A program with a brain application is left out of later Grants orders.

### Usage and room

1. Lanes are dropped in this order when usage is tight: Materials, Content, Grants with no deadline this week,
   Build, Start, Grants with a deadline this week, and Sell last. The order is strict: once a lane is dropped,
   every lane before it in the list is dropped too.
2. The day reply stays inside 3,500 characters. When the orders do not fit, Materials, then Content, then Grants are
   left for the next day and named in `held`. Sell, Start and Build are never left out for room.

## Deleted first

- The `then` lines that repeat the server instructions on every day reply (`THEN_FULL`, `THEN_NO_BATCH`).
- The channels `x_reply` and `other`: a public reply is a comment now, and `other` named nothing.
- The greedy lane sizing (a cheap lane kept behind a dropped dear one). One strict order.
- `post` as a refused event type.
- Counting every stored draft as a sales message (`sends`, `sent_so_far`, the first send date).

## Rulings taken alone (for the owner to overturn)

Listed in the ledger with the open owner items.

## Tasks

Tests first for each. `DATABASE_URL=postgresql://localhost:5432/earnkit_test`.

| # | Task | Tests first | Done when |
|---|---|---|---|
| 0 | Security fixes of v2.1 (coordinator): paid is never an approval; a host prefix is never cut from an email; the v2.1 stored form still matches | people, guards, schema | The three cases are tests |
| 1 | Plan and ledger | | Committed |
| 2 | Deletions: the repeated `then` lines, two channels, strict lane order with the three new lanes | day, usage, guards | Brain tests green with less code |
| 3 | Schema: `materials` and `grants` on the project; the event `material`; `materials` in the day reply and `materials_new` in the brief | schema, materials | A bad link is refused; a new link is shown once |
| 4 | Kinds `post`, `comment`, `application` in the draft and batch path; sales-only counts; the batch close rule | content | Caps hold; a tap in the drafting report is refused |
| 5 | Content: the order and its facts; `yesterday.post`, `post_streak`; the Build hold reads sales only | content, carry, streak | A missed post holds nothing |
| 6 | Material orders: one a day, by need | materials | The first missing needed kind is asked, once a week after a done result |
| 7 | Grants: the search, the kept result, the order, the application checks | grants | 3 programs at most; an unknown or closed program is refused |
| 8 | Room: the reply fits; lanes left for tomorrow are named | budget, usage | The worst day is inside 3,500 |
| 9 | The record read: materials, applications, posts | read | Inside 7,000 |
| 10 | Tool text, samples, budgets | budget, mcp, copy | Tool list inside 5,250 |
| 11 | The hostile bot, as tests | hostile | Every case of the brief is a test |
| 12 | Docs, the Chief routine, the gates | | Gates run once, clean git status |

## The owner's six questions, for v2.2

1. **What is missing for the vision?** The counts a day later (likes, replies on a post), which the design keeps
   as EarnKit's. The grant result joined back to the project (won money beside sold money). Materials reaching the
   grant record so `find` fills forms from them. A check that a link opens. LinkedIn and email as sources were
   already unproven in v2.1.
2. **What is excessive?** Five material kinds on day one: a founder with no buyer needs the one-pager and the
   website, and the other three only when Grants runs. The rule asks for them late on purpose. Three comments a day
   is usage spent on reach with no checked return; it is the first thing to cut if the week runs short, and the
   lane order does that.
3. **Which founder decisions does EarnKit now take for him?** Which grant programs to apply to this week (the top
   3 that fit). Which material is made next. That there is a post every day and what true numbers it may use. When
   a lane waits a day for usage or room.
4. **Would it deliver a large step in value, and would a customer pay a one-time price?** For the owner: the day
   now covers posting and grants, the two things he avoids or does by hand, with no new tool to open. For a
   customer: not yet a reason to pay on its own. The paid step is still the first payment v2.1 chases. A founder
   pays once for "my bots post, pitch and apply every day and I only tap", and only after seeing a reply or a
   grant submitted from it. Month 3 at 49 dollars: only if a post or an application led to money he can see in the
   brief, which v2.2 does not yet show.
5. **Blind spots.** Chief's tap is still Chief's word: EarnKit records "posted" without seeing the post. A link is
   never opened, so a dead or wrong link is shown as new. The search runs on the grant record, so a founder with
   no project there gets no Grants lane and one line saying so. An application the founder submits is not in
   `track`, so his own grant agent may list the program again. Posting daily from true numbers that are zero for
   weeks makes thin posts.
6. **What is missing from the system?** A measure of what a lane costs in usage (the costs are guesses). A
   founder's tap that undoes a skip. A page or export of the record. A second founder.

| Count | v2.1 | v2.2 planned |
|---|---|---|
| Founder minutes a day | 10 to 15, not measured | plus about 2 to post and paste comments; plus 5 to 10 on the one day a week applications are due |
| Decisions asked a day | 2 on a day with suggestions (people, batch) | the same 2: the post, the comments and the applications ride the batch tap. Opening a new material needs no answer |
| Setup steps | 5 | 5. Grants needs a project in the grant record, which the owner has; with none the lane is off, with one line |

## After the independent review (2026-12-10)

Ten fixes, listed in the ledger's review section. The ones that change a decision above: the search does not call
`find` (it uses the read-only pieces); no fallback to the only project of the grant record; one application per
program per founder; caps for a post and a comment are per founder per date; the post streak is dates in a row; a
tap on a post alone does not close the batch for messages; links travel in the facts of the orders that use them,
not at the top of the reply; a link has no query and no fragment; the legacy two-form skip lookup is removed.


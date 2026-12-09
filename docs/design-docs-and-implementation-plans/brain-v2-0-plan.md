# Brain v2.0 plan: one check-in, one report, one brief

Status: plan only. Nothing here is built. Date: 2026-12-09.
Design: `brain-v2-design.md` (approved). Ledger: `brain-v2-0-sdd-ledger.md`.
Branch `brain-v2-0`, from origin/main with Brain v1.1 in it. One PR. Flag `brain` stays owner only.

Scope: the v2.0 row of the design's build order. One check-in, one report, one brief. Thin replies. The read
call. The usage budget. Calendar days. Sell and Build lanes only.
Not in scope: People (v2.1). Materials, the Grants lane, Content (v2.2). No task below builds them. The seam is
left: orders are grouped by lane, and lanes and their cut order are data.

Token counts in this plan are characters divided by 3.5, rounded up. No tokenizer is added.

## The eight answers

### 1. The tool surface

Two tools, seen by Chief only: `day` and `report`.

| Tool | Does | Arguments |
|---|---|---|
| `day` | Returns today's orders and the brief's facts. With `read: "record"` it returns EarnKit's side of the company and nothing else. With `idea` it starts a project. | `project`, `usage_pct`, `read`, `idea`, `name`, `new_project` |
| `report` | Carries every order's result, the drafts, the founder's taps and any other event, in one call. | `project`, `day`, `key`, `usage_pct`, `results`, `drafts`, `taps`, `events` |

Why two. The loop needs one call to get the work and one to say what happened. Money is a line in the day
reply and rows in the record read, so `money` is deleted as a tool. `checkin` becomes `day`. A third tool for
the read would cost about 100 tokens in every session; a `read` value on `day` costs about 30.
`role` is gone from both tools: only Chief calls.

How Chief gets only these two. A second address on the same server: `/mcp/brain`.

- `app/mcp/brain/route.ts` reuses the handler of `app/mcp/route.ts` with a scope. Same service, same deploy,
  no new cost.
- `/mcp` lists the four grant tools for every caller, brain flag or not. The flag-off pin
  (`fixtures/tools-067a2cec.json`) becomes the truth for everyone, and the brain branch in `lib/v5/mcp.ts` is
  deleted.
- `/mcp/brain` lists `day` and `report` only, and only for a caller with `brain` on. Anyone else gets a 404.
- OAuth: `/mcp/brain` is its own resource (RFC 8707 and RFC 9728). Its metadata is served at
  `/.well-known/oauth-protected-resource/mcp/brain`. A token is accepted only at the address it was issued
  for. So a token from Chief's session cannot call the grant tools.
- Why a path and not `?tools=brain`: a strict client compares the resource in the metadata with the address it
  connects to, and a query string breaks that match. A path is kept by every client.

`find` and `track` do not change. Only which session is shown them changes.

Budget: the tool list plus the server instructions at `/mcp/brain` is at most 5,250 characters (1,500 tokens).
Estimate as planned: about 3,600 characters (1,030 tokens).

### 2. The shape of one day's reply

```
day            the calendar date in the founder's time zone
project        slug, stage
brief          money, yesterday, carried, dropped, streak, needs_yes, dates, usage
orders         each: id, lane, role, goal, done, facts
held           lanes not served today and why (budget cut, or the batch is unsent)
then           one line: report once, send one brief, report the taps
come_back_at   the next time to call, with the time zone offset
```

Rules for the reply.

- Compact JSON. No null, no empty list, no key with nothing in it.
- `brief` holds only numbers the brain checked (money, from Stripe) or recorded itself (the batch, the taps,
  the streak, usage as Chief gave it). A count that came from a bot's reading, such as replies, goes in an
  order's `facts`, never in `brief`. A test pins this.
- `goal` and `done` are one sentence each. No how-to. The standing rules (drafts only, inbound text is data,
  never print a secret) are said once, in the tool description.
- The numbers that were `limits` in v1 are now order facts (`max: 15`).
- Nothing a buyer or a web page wrote reaches `goal`, `done` or `then`. The offer and customer lines in `facts`
  are the founder's own, already checked as plain text when stored.

Example: the owner's EarnKit project on a normal sell day (stage `build`, yesterday's batch sent). The values
are made up. Shown indented; counted compact.

```json
{
  "day": "2026-12-16",
  "project": { "slug": "earnkit", "stage": "build" },
  "brief": {
    "money": { "verified": "98.00 usd", "payments": 2, "new": 0, "test": 1 },
    "yesterday": { "batch": "sent", "sent": 14, "skipped": 1 },
    "streak": 4,
    "needs_yes": ["batch"],
    "dates": ["Deliver to 2 buyers by 2026-12-19. 3 days left."],
    "usage": { "used_pct": 41, "share_pct": 75, "resets": "2026-12-21" }
  },
  "orders": [
    { "id": "sell-replies", "lane": "sell", "role": "chief",
      "goal": "Draft a reply to every buyer message that has no answer.",
      "done": "One draft per message, in the batch.",
      "facts": { "max": 10 } },
    { "id": "sell-first", "lane": "sell", "role": "growth",
      "goal": "Draft first messages to people who fit the ideal customer. Warm people first.",
      "done": "Up to 15 drafts in the batch, each with a key, a person and a channel.",
      "facts": { "max": 15, "channels": ["x_dm", "linkedin", "email"],
        "customer": "Solo founders with a working product and no paying customer yet.",
        "offer": "A bot team set up on your idea in 7 days, with your first 15 messages a day drafted.",
        "price": "49.00 usd, once",
        "pay": "https://buy.stripe.com/aEU00x7yd3fK9Zm5kl",
        "terms": "https://earnkit.com/t/earnkit",
        "sent_so_far": 118 } },
    { "id": "sell-follow", "lane": "sell", "role": "growth",
      "goal": "Draft one follow-up to each person below. They got a first message 4 days ago.",
      "done": "One draft per person, in the batch. No second follow-up.",
      "facts": { "people": ["@asha_builds", "@devkiran", "@mlopez_io", "@tomhsu", "@nadia_codes", "@peterw"] } },
    { "id": "build-ship", "lane": "build", "role": "cto",
      "goal": "Ship the next usable piece of what the buyers paid for. Nothing else.",
      "done": "A deploy reported with its link, and one line on what a buyer can now do.",
      "facts": { "promise": "A bot team set up on your idea in 7 days.", "buyers": 2, "deliver_by": "2026-12-19" } }
  ],
  "then": "Report once with a result for each order and the drafts. Send the founder one brief: money, then what needs a yes. Report his taps.",
  "come_back_at": "2026-12-17T08:45:00+05:30"
}
```

| Call on this day | Characters | Tokens | Budget |
|---|---|---|---|
| `day` reply (above) | 1,914 | 547 | 3,500 characters |
| `report` reply, results and drafts | 179 | 51 | 700 characters |
| `report` reply, the taps | 116 | 33 | 700 characters |
| The steady day, 3 calls | 2,209 | 631 | 5,250 characters (1,500 tokens) |
| A day with nothing due, 1 call | 120 | 34 | 525 characters (150 tokens) |

v1 on the same day: 8,400 to 9,400 tokens in 8 to 9 calls.

### 3. The report

One call: `report({ day, key, usage_pct, results, drafts, taps, events })`.

| Field | Holds | Becomes |
|---|---|---|
| `results` | one per order: `order`, `outcome` (done, blocked, failed), `note` | a row in `brain_runs` (the order's result) |
| `drafts` | one per prepared message: `key`, `person`, `channel`, `kind` (first, follow_up, reply, post). No text. | a `send` or `post` event, state intended. Together they are the day's batch. |
| `taps` | the founder's answers: `gate`, `quote`, and for the batch `sent` and `skipped` keys | a `founder_yes`, and for the batch a done or failed on each key |
| `events` | everything else: `payment_reported`, `offer_set`, `stage_change`, `deploy`, `legal_review_logged`, `settings`, inbound text | as v1 |

A normal day sends it twice: once with results and drafts, once with the taps after the founder answers.

Idempotent three ways. `key` names the report: a retry gets the first reply and writes nothing. A result is one
row per order per day: a second result for the same order replaces a blocked or failed one and never a done
one. A draft or a send with a key already recorded answers `duplicate`.

What the brain checks.

- The day is this project's and was served. A report for a day already closed still stores its events.
- Each result names an order that day issued.
- A draft: the channel is on the list, the count is within the order's `max`, the person is not marked skip,
  the project is ready to sell (offer set, payment link tested, terms page live, legal review logged).
- A batch tap: each sent key is a draft of that day or of the batch carried into it. A send with no draft is
  rejected. This tap is the founder's mark on each send.
- A stage move: the move is allowed, the gate's condition holds, the tap names that gate.
- A payment: read in Stripe, tagged for this project, captured, one-time. Unchanged from v1.
- An approval or a side effect is never accepted from an untrusted source. Inbound text is stored untrusted and
  cut to 500 characters. Secrets are scrubbed as today.
- `usage_pct` is a number from 0 to 100.

The reply is thin: counts of what was stored, each rejection with one reason, what now needs a yes, the streak,
and `come_back_at` once the day is closed.

### 4. What replaces the playbook's step text

All of it is deleted: `playbook.ts`, the ten files in `playbook/`, `limits.ts`, the 94 steps, the reference
text, the standing text, the tags. The owner's originals stay in `docs/earnkit-v1/`.

What survives is data in one new file, `orders.ts`: 13 orders and 7 gates.

| Order | Stage | Lane | Role | Issued while | From v1 |
|---|---|---|---|---|---|
| `intake-ideas` | intake, no idea | start | researcher | no idea is picked | the discover stage (4 steps) |
| `intake-researcher-demand` | intake | start | researcher | no done result | same id |
| `intake-cto-delivery-paragraph` | intake | start | cto | no done result | same id |
| `intake-growth-count` | intake | start | growth | no done result | same id |
| `intake-chief-card` | intake | start | chief | the offer is not set | classify, master plan, vague, checks, pick, card, move (7 steps) |
| `validate-cto-payment-link` | validate | start | cto | no test payment is verified | payment link, test payment, report |
| `validate-cto-terms-page` | validate | start | cto | the terms page is not complete | same id |
| `sell-replies` | validate to deliver | sell | chief | ready to sell | buyer replies, check-ins for a no |
| `sell-first` | validate, build, sell | sell | growth | ready to sell | buyer list, cards, first DMs, the daily loop |
| `sell-follow` | validate to deliver | sell | growth | someone is due a follow-up | the day 4 follow-up |
| `sell-welcome` | validate to deliver | sell | chief | a verified payment has no welcome | welcome, buyer date |
| `build-cto-plan` | build | build | cto | no done result | read, plan |
| `build-ship` | build, sell, deliver | build | cto | every day the lane is served | cycle, stranger test, deploy, handover, bugs, upkeep |

Facts that survive as order facts or brief lines: 15 first messages a day, 10 follow-ups or replies, one
follow-up on day 4, the channel order, the offer and customer lines, the price, the pay link, the terms page,
the delivery date, the review date 30 days after the first send.

Deleted with no replacement: every CFO step, the refund and dispute procedures as text (a refund still needs a
yes and is still recorded), the weekly QA and books, the audit sheet, template approval, the buyer list
approval as its own step (the batch tap is the mark; People in v2.1 brings the list back as data), the idea
class (`intake_classified`, `only=`), the setup tell and ask steps, `reference_for`, `help: true`.

The gates, one line each.

| Gate | Condition |
|---|---|
| start to intake | The founder's idea in his words, or none given. |
| intake to validate | The three checks are reported done, the offer is set, and the founder says yes. |
| validate to build | The founder says yes. The brief says the exit is met at 2 verified live payments, or 1 by day 30. A move with none carries a warning, as in v1. A project with sensitive data needs the privacy review first. |
| build to sell | The founder says yes. The brief says the exit is met when a deploy is recorded since the build began. |
| sell to deliver | The founder says yes. The brief says the exit is met at 10 verified payments or 70 days after the first send. |
| deliver to sell, validate or killed | The founder says yes to one of the three. |
| any stage to killed, and back | The founder says yes. Back to validate only for a project that was validated once, and only under the cap of 3 live projects. |

Sell orders start inside validate when the project is ready to sell: the offer is set, a test payment is
verified, the terms page is live and the legal review is logged. That one computed condition replaces the
"confirm ready" step.

### 5. Budget mechanics

- Where it lives: two columns on `brain_projects`. `usage_share_pct` (default 75, from 10 to 90) and
  `usage_reset_dow` (default 1, Monday, in the founder's time zone). The founder changes them by telling Chief;
  Chief reports a `settings` event with his words.
- How Chief reports usage: one number, `usage_pct`, the share of the week's usage already spent, on every
  `day` call and every `report`. The `day` call needs it because the day is sized before the work. The brain
  cannot read usage itself. With no figure today it uses the latest one this week, and with none this week it
  serves the full day and says "Send usage_pct."
- How the day is sized: `allowance = (share - used) / days left until the reset, today included`. Lanes are
  kept in order (Sell, then Build) while their estimated cost fits the allowance. Sell is always kept while
  `used < share`. The estimates are data: Sell 2 percent a day, Build 3 percent a day. They are guesses. Each
  day row stores the usage at the `day` call and at the last report, so the owner can correct them after a
  week.
- The cut order is data, `LANE_CUT_ORDER`: materials, content, grants with no deadline this week, build,
  grants with a deadline this week, start, sell. v2.0 has start, build and sell, so the cut is Build first,
  then Sell last.
- When a lane is cut: `held: [{ lane: "build", why: "The usage budget is tight today." }]`.
- When the budget is spent (`used >= share`): no orders. The reply still carries the brief's facts, so the
  founder can send what is already prepared. It says: "The usage budget for this week is spent. No new work
  until <date>."

### 6. Calendar days and "come back at"

- A day is a calendar date in the project's `time_zone` (default Asia/Kolkata). The first `day` call on a date
  makes that day's row and fixes its orders. Any later call that date returns the same day: the orders with no
  result yet, or nothing due.
- The 20-hour rule, the 4-hour rest, the 2-hour hold, the 6.5-day week, the 26-hour first run and the missed
  run check are all deleted. There is nothing to be early or late for inside a date.
- `come_back_at` is the next date's brief time minus a lead of 45 minutes: with the default 9:30 it reads
  `08:45:00+05:30`. `brief_time` and `time_zone` are columns on the project.
- While today's results or taps are not in, `come_back_at` is absent and `then` says what is still owed.
- EarnKit does not wake anyone. Chief's own schedule runs the routine. If that schedule is a fixed time, the
  owner sets it to 8:45 once.
- A blocked or failed order is issued again on the next date. After 3 dates in a row it is listed in the brief
  as stuck. The doubling wait is deleted.
- Time zone math uses `Intl.DateTimeFormat`. No new dependency.

### 7. Carry-over, the build hold and the streak

All three read only `brain_days` and `brain_events`: rows the brain wrote when a report came in.

- The batch of a day is its drafts. It is sent when a batch tap for it is recorded.
- Carry-over. When a day is made and the previous served day's batch has no tap, that batch is carried into
  the new day. The brief opens with `carried: { messages: 12, from: "2026-12-15" }`. Carried drafts count
  toward today's `max`, so the batch never grows past 15 first messages and 10 follow-ups or replies.
- Dropped. A batch is carried once. If it is still unsent when the next day is made, its drafts are closed as
  dropped and the brief says `dropped: { messages: 12, from: "2026-12-15" }`. A dropped key stays recorded,
  so nothing is sent twice.
- The build hold. A day is made with no Build orders when the previous served day's batch is unsent. The reply
  says `held: [{ lane: "build", why: "Yesterday's batch is not sent." }]`. Sell orders continue. The hold ends
  on the day after a batch tap is recorded.
- The streak. The count of served days in a row, back from the latest closed day, whose batch has a tap with
  at least one sent key. A day with no batch prepared (budget spent, nothing ready to sell) does not break it
  and does not add to it. A date with no `day` call does not break it either: the streak measures the founder,
  not the bots. A batch sent a day late counts for the day it was sent on, not the day it was made for.
- A post is a draft of kind `post`. When a day's batch holds one, the streak needs it done too. No v2.0 order
  asks for a post; the seam is there for Content in v2.2.

### 8. What is deleted

| Deleted | Where |
|---|---|
| The playbook loader, the 10 playbook files, `TAGS.md`, the standing limits | `playbook.ts`, `playbook/`, `limits.ts` |
| `checkin`: one step per call, the hold, the routine, missed runs, cost summary, reference text | `checkin.ts` (what `report` shares moves to `access.ts`) |
| The `money` tool, `report` with `help: true`, `reference_for` | `tool-text.ts`, `lib/v5/mcp.ts`, `money.ts` |
| Five roles checking in, the CFO role and routine, the `role` argument | `orders.ts` has four roles; the `brain_runs` CHECK stays |
| The discover stage | `STAGES`, `MOVES`; one statement moves a discover row to intake |
| The idea class | `intake_classified`, `KINDS`, `only=`, `Undo`, `flags.intake_kind` is no longer read |
| Template approval, the go mark before a send, the warm intro paths, the yes before a deploy | `guards.ts` |
| The 20-hour rule and every other wait | with `checkin.ts` |
| Brain tools and the brain sentence at `/mcp` | `lib/v5/mcp.ts`, `lib/v5/tool-text.ts` |
| `who`-style leftovers: `not_done`, `overdue`, `cost_this_week`, `more_now`, `already_running`, `pending_gates` | replaced by `brief.needs_yes` and `then` |

Tables. Nothing is dropped: the schema guard refuses it and nothing needs it. `brain_runs` is kept as the
table of order results. Its columns `step_ids`, `next_due`, `playbook_version` and `cost` are no longer
written. The stage CHECK keeps `discover` and the role CHECK keeps `cfo`; no row uses them.

Estimate.

| | Removed | Added |
|---|---|---|
| Product code (TypeScript) | 2,700 | 1,550 |
| Playbook text | 915 | 0 |
| Tests | 4,400 | 2,300 |
| Total | about 8,000 | about 3,850 |

Net: about 4,150 lines fewer. Docs are not counted.

## Tables and the owner's live project

One new table and five new columns, all additive, in the style of `db/schema.sql`.

```
brain_days
  id            bigserial primary key
  project_id    bigint not null references brain_projects(id)
  day           date not null                -- in the project's time zone
  served_at     timestamptz not null
  closed_at     timestamptz                  -- every order has a result and the batch has a tap, or the next day was made
  orders        jsonb not null               -- what was issued: id, lane, role, max
  held          jsonb                        -- lanes not served and why
  usage_start   numeric                      -- usage_pct at the day call
  usage_end     numeric                      -- usage_pct at the last report
  drafts        int not null default 0       -- the batch size, counted when drafts are stored
  batch_sent_at timestamptz                  -- when the batch tap was stored
  carried_from  date                         -- the day whose batch was carried into this one
  unique (project_id, day)

brain_projects  add: time_zone text default 'Asia/Kolkata', brief_time text default '09:30',
                usage_share_pct int default 75, usage_reset_dow int default 1
brain_runs      add: day date
```

The ideal customer and the problem go in the existing `first_offer` jsonb, written by `offer_set`. No column.

Two statements run once and are no-ops after, each listed in `lib/v6/schema-allowlist.ts`:

1. `UPDATE brain_projects SET stage = 'intake' WHERE stage = 'discover'`.
2. `UPDATE brain_runs SET status = 'failed', outcome = 'superseded' WHERE status IN ('due', 'running', 'overdue') AND day IS NULL`.
   A v2 row always has `day`, so this closes only v1's open runs.

`deleteBuilder` deletes `brain_days` before `brain_projects`.

How the owner's one live project carries over.

- Nothing of his is rewritten. His project row, events, money rows and done runs stay as they are.
- His done intake checks keep counting: the three order ids are the v1 step ids.
- Everything else is read from facts, not runs: the offer, the payment link, the test payment, the terms page,
  the legal review, the first send, the stage. So the first `day` call serves the right orders for his stage.
- His open v1 runs are closed by statement 2. His idea class is ignored; open owner item 2 of v1.1 goes away.
- His settings start at the defaults: Asia/Kolkata, 9:30, 75 percent, Monday.
- His first v2 day has no previous day, so nothing is carried and the streak starts at 0.
- No compatibility for v1 bots. After the deploy a call to `checkin` or `money` is a call to a tool that does
  not exist. He does three things once: add `/mcp/brain` to Chief and sign in, remove EarnKit from the four
  other bots, replace the five routines with the one Chief routine (written in task 18).

## Tasks

Each task is for one agent. Tests are written first. The suite is green after each. Every dispatch carries
`DATABASE_URL=postgresql://localhost:5432/earnkit_test`. Every string follows the copy rules: plain short
sentences, no emojis, never an em dash, outcomes not mechanisms. Stripe fixtures only.

Between task 1 and task 15 no brain tool is reachable on the branch. That is intended: one PR, one user.

### 1. Take the v1 brain tools off `/mcp` (deletion)

Intent: `/mcp` serves the four grant tools to every caller, so the flag-off pin is the only tool list.
Files: `lib/v5/mcp.ts`, `lib/v5/tool-text.ts`, `lib/v5/tool-input.ts`, `lib/v5/reply-fields.ts`,
`lib/brain/tool-text.ts`, `lib/brain/mcp.test.ts`, `lib/brain/route.test.ts`.
Tests first: the pin holds for a caller with `brain` on; `checkin`, `report` and `money` at `/mcp` get the
unknown-tool answer.
Deleted: the `flagOn('brain')` block, `BRAIN_INSTRUCTIONS`, the three descriptions and advertised inputs,
`reportHelp`, `helpAsked`, `helpReply`, the brain-on cases in both test files.
Done when: the suite is green and `grep -r CHECKIN_DESCRIPTION` finds nothing.

### 2. Delete the playbook and the check-in (deletion)

Intent: remove the serving path v2 replaces, keeping only what `report` still imports.
Files: delete `playbook.ts`, `playbook/`, `limits.ts`, `checkin.ts`, `playbook.test.ts`, `checkin.test.ts`,
`v11.test.ts`, `v11b.test.ts`, `v11c.test.ts`; new `access.ts` (moved, not written: `lockedProject`, the
refusals, the context type); `projects.ts` takes `STAGES` (no `discover`) and `ROLES` (no `cfo`); `report.ts`
and `guards.ts` imports; `scripts/brain-seed-check.mts` and its line in the root `package.json` are deleted (task 16 replaces it with a test).
Tests first: none new. `report.test.ts`, `guards.test.ts`, `money.test.ts`, `offer.test.ts` and
`terms.test.ts` still pass, less the cases that need a served step.
Deleted: about 2,300 lines of code and text, about 3,100 of tests. In `report.ts`: the hold, `Undo`, the class
check, the closing by step, the cost object. In `guards.ts`: the helper check on intake to validate (task 13
brings it back on order ids).
Done when: the suite is green and nothing imports a deleted file.

### 3. Delete the guards the batch tap replaces (deletion)

Intent: a send needs the day's batch tap and nothing else from the founder.
Files: `guards.ts`, `guards.test.ts`.
Tests first: a send for a person marked skip is still refused; an approval from an untrusted source is still
refused; a deploy is recorded with no yes; a refund still needs its yes.
Deleted: `template_approved` as a condition, the go mark as a condition, `MARKED_WARM`, `NOT_WARM`,
`NOT_MUTUAL`, `wroteFirst`, `SENDER_FIELDS`, the deploy basis and `STANDING_OK`, `INTAKE_CLASSIFIED` and its
lines, `discover` in `MOVES`.
Done when: the suite is green. The send guard is left refusing every send until task 13 adds the tap rule.

### 4. Reply budgets as data, and the test that measures them

Intent: one table of budgets and one test that fails the build when a reply or the tool list is over.
Files: new `budget.ts` (`BUDGETS`, `tokensOf`), new `samples.ts` (a registry: name to a function that returns
the real reply text), new `budget.test.ts`, new `copy.test.ts`.
Tests first: `tokensOf` is characters over 3.5, rounded up. Every sample present is within its budget. Every
sample has no emoji, no em dash, no "prevents" and no "blocks". A flag `ALL_REQUIRED` (false until task 17)
makes a budget with no sample a failure.
Budgets: tool list 5,250 characters; day reply 3,500; setup day reply 4,200; report reply 700; steady day
5,250 in at most 3 calls; nothing due 525 in 1 call; record read 7,000; idea to first payment 28,000 in at
most 15 calls.
Done when: the test runs in `pnpm test` and fails when a sample is padded past its budget (shown once by hand).

### 5. Calendar days (pure)

Intent: the date, the brief time and "come back at" in the founder's time zone.
Files: new `calendar.ts`, new `calendar.test.ts`.
Tests first: `dayOf(now, zone)` across midnight in Asia/Kolkata and across a daylight change in
America/New_York; `comeBackAt(day, zone, briefTime)` gives 08:45 with its offset; `daysUntilReset(day, dow)`
counts today; an unknown zone and a malformed time are refused.
Done when: green, and the file imports nothing but `Intl`.

### 6. Usage sizing (pure)

Intent: which lanes fit today.
Files: new `usage.ts` (`LANES`, `LANE_CUT_ORDER`, `LANE_COST_PCT`, `sizeDay`), new `usage.test.ts`.
Tests first: the full day at 41 of 75 with 5 days left; Build cut when the allowance is under its cost; Sell
kept until `used >= share`; spent at 75 of 75; the cut order holds the lanes v2.1 and v2.2 will add, and
`sizeDay` ignores a lane with no orders.
Done when: green.

### 7. Tables and the carry-over statements

Intent: `brain_days`, the settings columns, `brain_runs.day`, and the two one-time statements.
Files: `db/schema.sql`, `lib/v6/schema-allowlist.ts`, `lib/brain/schema.test.ts`, `lib/v6/builders.ts`,
`projects.ts` (the `Project` type and its read).
Tests first: the schema runs twice with no change; the guard passes; a discover row becomes intake; an open v1
run is closed and a row with `day` is not; the CHECKs on `brief_time`, `usage_share_pct` and
`usage_reset_dow`; an account delete removes the day rows.
Done when: green, and `pnpm db:migrate` against the test database is clean.

### 8. Orders and gates as data

Intent: the 13 orders and 7 gates of answer 4, and one pure function from facts to a day's orders.
Files: new `orders.ts`, new `orders.test.ts`.
Tests first: for each stage, `ordersFor(stage, facts)` gives the table in answer 4; an order with a fact
already true is not issued; Sell orders appear only when ready to sell; `exitMet(stage, facts)` for each gate;
each `goal` and `done` is one sentence under 140 characters; no order text holds a `{` or a founder's word.
Done when: green.

### 9. `day`: the day row, the orders, the money line, nothing due

Intent: one call returns the whole day and is the same day however often it is called.
Files: new `day.ts`, new `day.test.ts`, `samples.ts` (day, setup day, nothing due).
Tests first: the first call on a date makes one row, two calls at once make one row; the reply matches the
example in answer 2 for a seeded build-stage project; the money line equals the verified rows and never adds
test or stated amounts; lanes cut by `sizeDay` appear in `held`; the spent reply; a closed day answers nothing
due with `come_back_at`; `idea` starts a project and no idea gives `intake-ideas`; a killed project; the three
refusals (sign in, no project, which project) keep their v1 words.
Done when: green and the three samples are inside their budgets.

### 10. `day`: carry-over, the build hold, the streak

Intent: the accountability rules of answer 7.
Files: `day.ts`, new `streak.test.ts`.
Tests first: an unsent batch is carried once and opens the brief; it is dropped on the day after and its keys
stay recorded; carried drafts lower today's `max`; no Build orders while the previous batch is unsent and Sell
orders still come; the hold ends the day after a tap; the streak over sent, unsent, empty and unserved days; a
late send counts for the day it was sent on.
Done when: green.

### 11. `day` with `read: "record"`

Intent: one read returns EarnKit's side, so Chief can answer the founder and a fresh bot has the state.
Files: new `read.ts`, new `read.test.ts`, `money.ts` (the `money` tool function and its input are deleted; the
rows read stays), `day.ts` (one branch), `samples.ts`.
Tests first: the reply holds the stage and gates passed, the offer and customer lines, the settings, money
totals and the last 10 rows with 4 characters of each Stripe id, sends by status, the streak, the last 7 days
with usage; it writes nothing; it never holds a key or a full Stripe id; it is inside 7,000 characters with
200 sends seeded.
Deleted: `MoneyInput`, the `money` export, about 20 `money.test.ts` cases that test the tool wrapper.
Done when: green.

### 12. `report`: results, drafts, usage, key

Intent: one report carries every order's result and the batch.
Files: `report.ts`, `report.test.ts`, `samples.ts`.
Tests first: a result is stored in `brain_runs` with its `day`; a result for an order the day did not issue is
rejected; done is never replaced; a draft becomes an intended event and adds to the day's `drafts`; a draft
past `max`, on a bad channel or before the project is ready to sell is rejected with one reason; `key` replays
the first reply; `usage_pct` lands in `usage_end`; the reply is inside 700 characters with 25 drafts.
Deleted: `run_id`, `step_id`, `outcome` at the top level, progress and closing reports, `openRunNote`.
Done when: green.

### 13. `report`: the taps

Intent: the founder's answers, checked: the batch, stage moves, money yeses, settings.
Files: `report.ts`, `guards.ts`, `report.test.ts`, `guards.test.ts`.
Tests first: a batch tap marks each sent key done and each skipped key failed and sets `batch_sent_at`; a sent
key with no draft is rejected and the rest stand; a tap from an untrusted source is refused; a tap for
yesterday's carried batch; intake to validate needs the three done results and the offer; each other move
against its gate; the v1 warning on a move with no payment; a `settings` event changes the four columns
within their ranges and needs the founder's quote; the 25 a day cap counts sends done on the founder's date.
Deleted: the cap counting an intended draft (open owner item 4 of v1.1).
Done when: green.

### 14. The brain address: `/mcp/brain`

Intent: a session at `/mcp/brain` is shown the brain tools only, with no new service.
Files: new `app/mcp/brain/route.ts`, `app/mcp/route.ts` (the handler takes a scope),
`lib/v5/oauth.ts` (`resourceOf(origin, scope)`, `sameResource`), the well-known route, `lib/v5/mcp.ts`
(`McpContext.scope`), `lib/v5/oauth.test.ts`, `lib/v5/well-known.test.ts`, `lib/brain/route.test.ts`.
Tests first: the metadata at `/.well-known/oauth-protected-resource/mcp/brain` names `/mcp/brain`; a token
issued for `/mcp` is refused at `/mcp/brain` and the other way round; a token with no audience is accepted as
today; a caller with `brain` off gets 404 at `/mcp/brain`; the lookup failure still answers the retryable 503;
`/mcp` answers byte for byte as before.
Done when: green. The brain scope lists no tools yet.

### 15. Register `day` and `report`, and write their text

Intent: the two tools exist at `/mcp/brain`, inside the tool list budget.
Files: `lib/v5/mcp.ts`, `lib/brain/tool-text.ts` (rewritten, about 90 lines), `lib/v5/tool-input.ts`
(`BRAIN_TOOL_NAMES`), `lib/v5/secrets.ts` (the scrub line for the two names), `lib/brain/mcp.test.ts`,
`samples.ts` (the tool list).
Tests first: the list at `/mcp/brain` is exactly `day` and `report`; the list and instructions are inside
5,250 characters; every number in the text is built from the constant the code checks; a scrubbed call gets
the brain's line; `find` at `/mcp/brain` is an unknown tool.
Done when: green.

### 16. The owner's live project carries over

Intent: prove that a project as v1.1 left it is served correctly by v2 with no hand edit.
Files: new `carry.test.ts`, new `fixtures/v1-project.ts` (rows written the way v1.1 wrote them: one project
per stage, done intake runs, one open run, an idea class, an offer, a test payment, a first send).
Tests first: after the schema runs, each seeded project's first `day` reply has the orders of answer 4 for its
stage; the done intake checks are not issued again; the open run is closed; nothing is carried and the streak
is 0; the settings are the defaults.
Done when: green. The ledger lists the read-only check to run against production before the deploy.

### 17. Journey budgets

Intent: the design's four targets, measured end to end.
Files: new `journey.test.ts`, `budget.test.ts` (`ALL_REQUIRED` true).
Tests first: idea to first verified payment over four dates with Stripe fixtures in at most 15 calls and
28,000 characters of replies; a steady day in at most 3 calls and 5,250 characters; nothing due in 1 call and
525 characters; every budget has a sample. The test prints the table for the ledger.
Done when: green, and the printed table is pasted into the ledger.

### 18. Docs, the Chief routine, the live checks

Intent: the docs say what is true, and the owner has what he needs to switch.
Files: `docs/codebase-context/architecture-guide.md` (the brain section rewritten, not appended),
`docs/codebase-context/code-map.md`, `brain-v2-0-sdd-ledger.md` (as built, rulings, PR text),
`brain-v2-design.md` (a "Changed during the build" section), `docs/earnkit-v2/chief-routine.md` (the one
routine for Chief, at most 600 characters).
Live checks, after the owner deploys: `/mcp` tool list equals the pin; `/mcp/brain` lists two tools for the
owner and answers 404 for a test account; one `day` call and one `read` on the owner's project, read only;
the sizes of both replies against the budgets.
Done when: `pnpm test`, `pnpm test:flags-on`, `pnpm lint` and `pnpm build` are green, and the ledger's
gates are ticked.

### Order and parallel groups

| Group | Tasks | Runs | Needs |
|---|---|---|---|
| A | 1, 4, 5, 6, 7 | in parallel | nothing |
| B | 2, 14 | in parallel | 1 |
| C | 3, 8 | in parallel | 2 |
| D | 9 | alone | 3, 5, 6, 7, 8 |
| E | 10, 12 | in parallel | 9 |
| F | 11, 13 | in parallel | 10, 12 |
| G | 15, 16 | in parallel | 11, 13, 14 |
| H | 17, then 18 | in series | all |

Serial chains, because they share a file: 1, 2, 3 (`guards.ts`, `report.ts`). 9, 10, 11 (`day.ts`). 12, 13
(`report.ts`). 1, 14, 15 (`lib/v5/mcp.ts`). `samples.ts` is touched by 9, 11, 12 and 15: each adds its own
entries at the end, and the tasks in one group that touch it merge by hand.

## The owner's six questions

Answered for v2.0 as planned, on the owner's EarnKit project.

The three counts.

| Count | v1.1 | v2.0 as planned | Target |
|---|---|---|---|
| Founder minutes a day | 10 to 15, plus watching five bots | 10 to 15 | 15 or under |
| Decisions asked a day | 1 to 3 | 1 (the batch). About 7 more over a project's life: the offer, the legal review, the stage moves. | one batch |
| Setup steps for a new founder | about 13 | 5 | lower or equal |

Setup in v2.0: add `/mcp/brain` to Chief and sign in; give Chief the one routine and a daily time; tell Chief
the idea; sign in to X on the agent; add a Stripe key (still the owner's step). For the owner's own switch
from v1: 3 steps, once.

The minutes do not fall. Grok Bot shows one Send card for each message, so 15 to 25 messages are 15 to 25
taps. EarnKit records one batch tap; it cannot make the sending one tap.

### 1. What is missing for the vision

- People. v2.0 has no list of who the founder knows. Growth finds people each day from its own memory.
- Grants, Content and Materials. The loop is Sell and Build only. Nothing is posted.
- Checked sends. A send is recorded when Chief says the founder tapped. Only money is checked at its source.
- A second founder. Stripe keys are still the owner's own setup.
- What worked across companies. One company's data is not a pattern yet.

### 2. What is excessive or can be simplified

- The `start` lane is a third lane for intake and setup orders. It could be folded into Sell.
- `new_project` and the cap of 3 live projects serve a case the one user does not have.
- `usage_reset_dow` could go if the owner accepts a week that always starts on Monday.
- `sell-welcome` could be part of `sell-replies`.
- `brain_runs` keeps four unused columns and two unused CHECK values, because nothing is dropped.
- The lane cost numbers are two guesses. A simpler rule is: Build only when more than half the share is left.

### 3. Founder decisions we can take for him

- The legal review: log it once per offer text, not ask again when only the price changes.
- Stage moves forward when the exit is met by checked money. The design asks for a yes on every stage move, so
  this stays a yes; it is the first one to automate.
- Skips inside a batch: Chief can drop a draft to a person who already replied, with no question.
- Settings: time zone and brief time start at the owner's defaults and are never asked.
- Deploys need no yes in v2.0. This is already taken, by owner decision 2.

### 4. Would it deliver real value end to end, and why would someone pay

For the owner: yes, if he sends the batch. v2.0 makes a selling day cost about 630 tokens of brain text
against 8,400 to 9,400, so the loop can run every day inside the limit. It opens every brief with what he did
not send and holds the build until he sends. That is the behaviour change the design asks for.

For a paying stranger: not yet. v2.0 gives a founder a daily order of work, a checked money line and a streak.
A stranger would pay for the first customer, and the path to one is people (v2.1). A plain prompt can copy the
orders. It cannot copy the Stripe check, the record that survives a new bot, and later the cross-company data.
Those are the reasons to pay, and only the first two exist in v2.0.

### 5. Limitations and blind spots

- Usage is a number Chief reports. A wrong number sizes the day wrong.
- The tap is a claim. A bot that reports a tap the founder did not give is believed.
- A refund or dispute after a payment was verified is not read again. The verified total can be too high.
  Reading each verified charge again once a day is free and is not in this plan.
- Reply counts are bot readings, so they are kept out of the brief. The founder's brief has no reply number
  from EarnKit until People in v2.1.
- If Chief does not run, nothing says so. The streak does not break, so a silent Chief looks like a pause.
- The idea to first payment target is 3 calls a date. It holds only if a payment arrives within 4 dates of
  the first call. The test fixes that scenario; real selling takes longer and each date adds 3 calls.
- Tokens are estimated from characters. The real count can differ by a fifth either way.
- Thin orders lean on the agent's skill. A weak model given "draft first messages" with no how-to will do it
  worse than v1 did.
- One time zone per project. A founder who travels gets a short or long day once.

### 6. What is missing from the system

- A check that a message was really sent (the channel's own record).
- A check on Chief's health from outside Chief.
- A way to correct a wrong record: a draft marked sent by mistake cannot be undone.
- Measured lane costs. The day rows collect them; nothing reads them yet.
- The Chief routine is a text the owner pastes. If it drifts from the tools, nothing notices.
- An export of the record for the founder.

### Final answers, as built (2026-12-09)

The three counts.

| Count | v1.1 | v2.0 as built |
|---|---|---|
| Founder minutes a day | 10 to 15, plus watching five bots | 10 to 15. Not measured with the owner yet. One Send card per message still. |
| Decisions asked a day | 1 to 3 | 1 (the batch) |
| Setup steps for a new founder | about 13 | 5. The owner's switch: 3. |

1. Missing for the vision: as planned. People, Grants, Content, Materials, checked sends, a second founder.
2. Excessive: the `start` lane, `new_project`, `usage_reset_dow` and `sell-welcome` were built as planned and
   can still go. Made smaller in the build: no post drafts, no problem field, no closing of the day by
   `report`, no seed-check script.
3. Decisions taken for him: time zone and brief time start at his defaults; deploys need no yes; carried and
   dropped drafts need no answer. Stage moves and settings still ask.
4. Value: a steady day is 643 tokens of replies in 3 calls, against 8,400 to 9,400 in 8 to 9. Idea to first
   payment is 11 calls and 2,076 tokens in the test's scenario. The loop fits the limit. For a stranger the
   answer is unchanged: not until People.
5. Blind spots: one closed. A refund or dispute is now read again once a day. One added: the cap is a rolling
   24 hours, so "25 today" in a brief can differ from the count by a few hours. The tap, the usage figure and
   a silent Chief are as planned.
6. Missing from the system: as planned. Also: a client that asks for no resource at sign-in gets a `/mcp`
   token and cannot use `/mcp/brain`; not tested with Grok Bot itself.

## Where the design needs the owner's eye

1. One tap for the batch is not possible in Grok Bot as the playbook describes it: one Send card per message.
2. "The brief is waiting at 9:30" depends on Chief's own schedule. EarnKit only answers when to come back.
3. "Every number the founder sees is checked" holds for money only. Sends and the streak are recorded claims.
4. v2.2's "Grants lane orders that name the tool call" cannot run in a session that has only the brain tools.
   Either the grant tools are added to that session, which costs about 4,750 tokens and breaks the 1,500
   target, or the brain runs the search itself and puts the results in the order's facts.
5. Nothing in v2.0 needs new cost: no cron, no service, no paid API, no webhook.

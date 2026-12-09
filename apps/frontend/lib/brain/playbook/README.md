# EarnKit playbook (v0.7, Dec 9, 2026)

Changelog:
- v0.7 (second part): any stage can move to `killed` on the founder's yes; the `killed` step is done once and the project then rests; the move from `discover` to `intake` carries the picked idea; the move from `intake` to `validate` waits for the CTO, Researcher and Growth intake steps.
- v0.7: intake steps branch on the idea's class (`only=`); each intake check names the role that does it (`who=`), and X search belongs to the Researcher and Growth; the setup facts step and the Researcher and Growth intake steps name the exact facts to find.
- v0.6: every step has a fixed id and a cadence tag; the founder sends by hand on any channel and the bots draft; missed runs are found at the Chief's `checkin`, no cron; one or more bots run the five roles; the brain stores no client content beyond a short excerpt; the brain verifies a payment only from a Stripe id a bot reports; refund and dispute procedures are one step each and reachable in every stage from `validate`; each stage has a Chief exit step. v0.5 is the owner's original in `docs/earnkit-v1/playbook/`.
- v0.3: three bots, X and Stripe only, intake stage, one four-check audit, new send math and targets, legal minimum, merchant rules, cost per run.
- v0.5: silence is never a go (every gate needs the founder's yes); DM template approved once, one tap per Send card; buyer-list approval (go / skip / warm intro); pre-sale in DMs with a Stripe payment link replaces the offer-page step, legal minimum on a minimal terms page. v0.4 saved in `/workspace/cto/playbook-v0.4/`.
- v0.4: five bots (Chief, Researcher, CTO, Growth, CFO); `discover` stage before intake (intake.md); CFO books and credits (money.md); one global playbook version; missing daily brief replaces the 24h Chief alert. v0.3.1 saved in `/workspace/cto/playbook-v0.3.1/`.
- v0.3.1: every outbound X message is a founder-approved draft, no exceptions (sell.md); v1 delivery rule (intake.md); legal starting text (offer.md); sitting in priority order (sell.md); guided Stripe setup (money.md).

EarnKit is not launched. This is Jenil's method for taking a founder's idea to verified customer money. v1 serves two users: Jenil (own idea, Tokenfi Inc), then user #2 (own idea). The playbook decides everything it can. The founder gives only what only they can give: accounts, a few answers, and a daily sitting to approve drafts.

## How numbers are labeled

Every number is **sourced** (`[S1]`-`[S13]` YC, `[M1]`-`[M9]` public pages; all in `sources.md`) or tagged **`[D]`** = EarnKit default, unvalidated. A number with no tag is a bug. Every `[D]` is replaced by data after enough runs.

## Goal and targets (math in measure.md)

1. **Day 30 from the first send: 1 verified paying customer.** The day-30 audit decides the next move (validate.md).
2. **Proof by day 58:** 2 full-price verified payments, at least 1 from outside the founder's circle `[D]`. Day 58 is the 30-day base clock plus two 14-day extensions.
3. **10 customers: no date.** The DM math gives about 2 by day 70. Ten needs about 5 times YC's rate [S9] or intros from customers.
4. **After 10 customers:** 5-7% growth a week in net verified revenue; 10% is exceptional; 1% means demand is not found. [S2] [S12]

Only a verified payment is proof. Grants and prizes are not in v1.

## How `checkin` uses these files

Every bot runs one loop: `checkin(role)` -> do the one step returned -> `report(role, outcome, events)`.

`checkin` looks up the project's stage and the caller's role and returns: (1) the next unfinished numbered step for that role in that stage (headings read `### <stage> · <Role>`), (2) the standing limits that apply, (3) `next_due`. The bot gets its step, not the file. Editing a file changes the next deploy.

## Step ids and cadence (v0.6)

- Every numbered step under a `### <stage> · <Role>` heading ends its first line with a tag: `{#id}` for a step done once, `{#id daily}` or `{#id weekly}` for a step that repeats. Sub-points under a step belong to it and carry no tag.
- An id is fixed for good and unique across all files. Adding, moving or renumbering steps never changes an id, so a finished step never looks unfinished. A new step gets a new id. A step with no tag fails the loader's test.
- A step that waits for an event or a date ("on each payment", "a buyer asks for a refund", "day 30") is tagged `daily`: the bot checks for the event on each run and reports "nothing yet" when there is none. This also keeps a waiting step from holding up the once steps behind it.
- v0.7: after the id and cadence a tag may carry `only=` and `who=`, each a comma list. `only=master_plan,vague` means the step is served only to a project whose idea the Chief classed that way (`master_plan`, `vague` or `narrow`, reported in an `intake_classified` event); it goes on once steps only. `who=growth,cto` names the other roles that do parts of the step: `checkin` tells the role to hand those parts over and wait.
- `### all roles · every run` (defaults.md) is standing text, returned with every step. It is not a list of steps and carries no tags.
- Text outside the step sections (the `##` sections: math, formats, rules, legal text) is reference text. `checkin` may return the reference sections of the step's own file and of any file the step names, so a step that says "format below" or "(sell.md)" can be followed.
- When several files have the same heading, the steps merge in the file order of the table below. A cell with "–" means no steps for that role in that stage. The judgment calls behind the tags are listed in `TAGS.md`.

## Stages

| Stage | What is true | Exit |
|---|---|---|
| `discover` | Only for a founder with no idea. The Researcher proposes 3 ideas from rising waves on X and program tracks, scored by the founder's warm contacts and skills. At most 72 hours `[D]`. | Founder explicitly picks one -> `intake`. No answer: Chief reminds in the daily brief, the project waits. Founders who bring an idea skip it. |
| `intake` | The Chief turns the founder's idea or answers into one first-offer card. At most 48 hours `[D]`. | Founder says yes -> `validate`. No answer: Chief reminds in the daily brief, the project waits. |
| `validate` | Pre-sale: selling in DMs with a Stripe payment link (legal minimum on a minimal terms page). DM template and buyer list approved. Growth drafts, the founder sends. Nothing else is built. | 2 verified full-price payments, 1 outside the founder's circle -> `build`. Day 30 with 1 payment and an adequate audit -> `build` for that buyer. Otherwise the audit verdict (validate.md). |
| `build` | The CTO builds what the first buyers paid for, at most 7 days `[D]`. Selling continues. | Delivered to the first buyers -> `sell`. |
| `sell` | The product is live. Sittings continue. | 10 verified customers, or a Chief review at day 70 from the first send `[D]` -> `deliver`. |
| `deliver` | Wrap-up: refund window, retention, referrals. | The Chief records one decision within 1 day: continue (`sell`), repeat (new offer), or stop. |
| `killed` | Applies to an **offer**, not the idea. The idea stays in the parked roadmap. A founder may stop a project from any stage with a yes. | The next offer from the roadmap starts at `validate` by the pick rule (intake.md). |

Delivery and support are the Chief's duty from the first payment in any stage.

## Which file answers which role in which stage

| | discover | intake | validate | build | sell | deliver | killed |
|---|---|---|---|---|---|---|---|
| **Chief** | – | defaults, intake | defaults, validate, offer, money, sell | defaults, offer, sell, money, measure | defaults, sell, money, measure | defaults, measure, money | measure |
| **CTO** | – | intake (delivery plan) | money, build (terms page, payment link), offer | build, offer | build (QA) | build | – |
| **Growth** | – | intake (buyer count) | validate, sell | sell | sell | sell (follow-ups) | – |
| **Researcher** | intake | intake (demand evidence) | – | – | – | – | – |
| **CFO** | – | – | money (payment reporting) | money (payment reporting, books, credits) | money (payment reporting, books) | money (payment reporting, books) | – |

Researcher in `discover`: intake.md. CFO: payment reporting from `validate` on, the weekly books line from `build` on (money.md).

`measure.md` applies to every role. Payment verification is the brain function `money` (code, not a bot).

## Cadence (`next_due`, all `[D]`)

| Role | discover | intake | validate | build | sell | deliver | killed |
|---|---|---|---|---|---|---|---|
| Researcher | daily | once per idea | weekly re-scan only if usage allows | – | – | – | – |
| CFO | – | – | on payment | weekly books; credit scan once | weekly books | weekly books | – |
| Chief | daily | daily | daily brief | daily brief | daily brief | daily brief | daily |
| CTO | – | on handoff | on handoff | daily | weekly QA | weekly | – |
| Growth | – | once | daily, drafts ready before the founder's sitting | daily | daily | daily | – |

The five roles, run by one bot or several, share one weekly Grok pool. At 75% `[D]` non-essential runs stop. Essential: Chief brief, Growth daily draft run before the founder's sitting, CFO payment check on days with a payment. Non-essential: Researcher after `discover`, CTO outside build, repeat scans. Jenil's weekly Grok usage was about 60% by Tuesday with his current bots (CheckSubscriptionUsage, Dec 8) `[D]`, so watch the pool.

## Inherited methods

We copy the method of the official Grok Bot team bots, not the bots. Chief: Projects Manager, GTM Loop Closer. CTO: Proto Bot, Startup QA Bot. Growth: Sell Bot, Outbound Prospecting, Distro Bot. Outsourced: payments and fraud checks (Stripe), hosting (Railway), code (GitHub, Claude Code), reach (X).

## Deferred (not v1)

LinkedIn and email as outreach the bots run (the founder may still send a draft by hand there, sell.md), x402/USDC, B2B order forms and invoices, web3 steps, grants as a money channel (claiming free program credits is CFO work, in v1), EarnKit's own pricing ("pricing is a launch question"), Stripe Connect, the weekly tune-up, build-in-public and demo video.

## Honest limit

The playbook raises the odds of a payment. It cannot create demand. At 15 first DMs a day, an unknown share reach the person (planning 50% `[D]`), and YC's 0.4% send-to-customer [S9] came from human cold outreach, so for X DMs it is an assumption `[D]`. At 50% reachable: 225 delivered in 30 days, 0.9 customers expected, 41% chance of none even when demand is real (measure.md). Never quote money the team has not verified. X rules against bulk or automated unsolicited DMs are read only through secondary summaries [M7]; every DM here is founder-sent, one at a time, and Jenil must verify the rules on x.com. The X account risk that remains is accepted for v1 and watched (sell.md).

## File format and files

Each file has numbered steps by stage and role, defaults with numbers, and an exit condition. A value written `[Jenil: ...]` is one the playbook cannot set.

Files: `intake.md` (idea to first-offer card), `validate.md` (proof, audit, verdicts), `sell.md` (sittings, messages, follow-ups), `measure.md` (math, logging, cost, brief), `offer.md` (price sheet, legal minimum and starting text, page), `money.md` (merchant, guided Stripe setup, verification, refunds, disputes), `build.md` (stack), `defaults.md` (setup, safety rules), `sources.md`.

## Jenil's taste

- "Anyone can build these days; without someone willing to pay you, you're wasting your time."
- It is easier to see the world as 500 people than 8 billion. One channel, deeply.
- Only a payment is proof. Short messages, one yes-or-no ask. No free trials, 30-day opt-out.
- Simple stack: Railway, GitHub, Claude Code. Accept tech debt, move fast.
- Decision-free for the founder: never ask for what you can find or do yourself.
- Log everything. Never kill an idea on thin data; check execution first.

## The seven-question gate

Every change to this playbook, and to the plan, must pass these before it ships:
1. Which parts can be outsourced while keeping the moat?
2. Which official Grok Bot team bots can we inherit?
3. What can be deleted because it does not serve the autonomous idea → money loop?
4. Where is the founder (or a bot) doing boring, frustrating or needless work the agent could do, or that should not be done at all?
5. Can it be simpler and still more effective?
6. If everything works, where does it still break? Is it a Delta 4 experience against an agent plus a non-technical founder doing it alone? Where do they get stuck?
7. Does the loop deliver the $X, and would it not happen without EarnKit?

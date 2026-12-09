# Measure: users, revenue, cost; log everything

Applies to every role and stage. Two numbers matter: **paying customers** and **verified revenue**. `[S#]` = YC source, `[M#]` = public page, `[D]` = EarnKit default, unvalidated. Any count, hour or day with no tag is `[D]`.

## What YC says that this file is built on

- One primary metric and a weekly growth rate; revenue is best. [S2] [S12]
- 5-7% a week is good, 10% exceptional, 1% means you have not figured it out. [S2] [S12]
- A count is not a rate. [S2] Early revenue is small; $1,000 a month is typical early in YC. [S2]
- Track the whole funnel step by step. [S9]

## Targets and the math

The targets are in the README. This is the math behind them.

**Send math.** N first DMs a day (sell.md), reachable share r, YC's 0.4% send-to-customer [S9] (human cold outreach; an assumption for X DMs `[D]`). Poisson, our math:

| r | Delivered in 30 days | Expected customers | P(zero) | P(2 or more) |
|---|---|---|---|---|
| 100% | 450 | 1.8 | 17% | 54% |
| 50% | 225 | 0.9 | 41% | 23% |
| 25% | 113 | 0.45 | 64% | 8% |

- N = 10, r = 50%: 150 delivered, 0.6 expected, P(zero) 55%. N = 25, r = 50%: 375, 1.5 expected, P(zero) 22%.
- Day 58 at r = 50%: 435 delivered, 1.74 expected, P(zero) 18%, P(2 or more) 52%.
- Kill verdicts need at least 400 delivered (P(zero) about 20%) so a thin channel is never read as no demand.
- The weekly brief shows the real send-to-paid rate against 0.4%. A launch article may claim only what was earned and verified, net of refunds.

## What every `report` logs

- **Growth:** cards made, cards sent (tap or "send"), template version approved, list marks (go/skip/warm intro), cards cleared and minutes per sitting, delivered, `dm_unreachable`, replies, positive replies, follow-ups, posts, X warnings, variant ids, 5 sample threads, reachable share r.
- **CTO:** shipped, cut, cycle days, deploys, uptime, QA result.
- **Chief:** brief sent, support time to reply, refund requests and reasons, "no" reasons, decisions the playbook made for the founder.
- **`money` (brain function):** each payment (amount, verified flag, buyer id), refunds, disputes.
- **Everyone:** the step done, the outcome in one line, blockers, `next_due`. No silent runs.

## Cost per run (from day one)

Every `report` carries, stored on `runs`:
- Grok usage % before and after (CheckSubscriptionUsage delta; say the method).
- Claude Code sessions and minutes, and API $ if any.
- Tokens, where visible.
- Railway $ per project: a weekly manual line the CTO reads from the Railway usage page during weekly QA and reports [M2]. No automated pull in v1.

The weekly brief has one line: cost per project (Grok % of pool, Claude sessions and minutes, Railway $) and **cost per verified customer**. Launch note, not v1: per-founder metering, budgets and alerts.

## Thresholds (`[D]`)

| Check | Value | If missed |
|---|---|---|
| Founder sittings done (top 10 cards or more) | 24 of 30 days | tell the founder plainly; not counted against the idea |
| Reply rate | 8% of delivered DMs | rewrite the message once |
| Positive replies | 5 in the first 150 delivered | the day-14 pace check flags it |
| Send to paid | 0.4% is YC's example [S9]; below 0.2% after 400 delivered with an adequate audit is a demand signal | check price, message, buyer; do not raise N |
| Refund rate | under 25% in 30 days | Chief reviews each reason; pause selling at 25% |
| Support replies drafted | within 12 hours | flag in the brief |
| Build cycle | 2 days or less | cut scope |

## Verified money

Only `verified` counts, net of refunds: a live payment EarnKit looked up in Stripe as succeeded, not refunded (money.md). `verified_test` is a test-mode payment. `stated` is anything else, shown apart. Payments under 30 days old are "in refund window". The founder's own payment is not counted.

## Steps

### build · Chief
1. Each day, read the funnel log and write the brief (format below). {#build-chief-brief daily}
2. When the exit is met (delivered to the first buyers), ask the founder for a yes. Move the stage only after the yes; no answer means remind in the daily brief and wait. {#build-chief-exit daily}

### sell · Chief
1. Each day, read the funnel log and write the brief (format below). {#sell-chief-brief daily}
2. When the exit is met (10 verified customers, or the Chief review at day 70 from the first send `[D]`), ask the founder for a yes. Move the stage only after the yes; no answer means remind in the daily brief and wait. {#sell-chief-exit daily}

### deliver · Chief
1. Each day, read the funnel log and write the brief (format below). {#deliver-chief-brief daily}
2. Record the one decision within 1 day: continue (`sell`), repeat (new offer), or stop. Ask the founder for a yes. Move the stage only after the yes; no answer means remind in the daily brief and wait. {#deliver-chief-exit daily}

### killed · Chief
1. Closing step, done once. Tell the founder in one line what was tried and why it stopped. If the roadmap has a next offer, show it once, by the pick rule (intake.md), and ask for a yes; the stage moves only after the yes. With no next offer, say so. After this step the project rests: no daily run. {#killed-chief-next-offer}

## Daily brief (Chief, 120 words max)

1. Verified money: today and total; paying customers against the target.
2. The real funnel rate against 0.4%.
3. One line per role.
4. Sittings: done or skipped, cards cleared, minutes, and yesterday's delivered count.
5. Needed from you: one item or "nothing". A pending yes (idea pick, first-offer card, stage gate, DM template, buyer list) is repeated here every day until answered; the project waits.
6. Any gap: what was missed, why, when it resumes.

Weekly line: cost per project and cost per verified customer. Plain words, same order daily.

## Exit condition

Every run has a `report`, every payment a verified flag, and the brief went out today.

# Validate: sell before building

Applies in stage `validate` (Chief, CTO, Growth). Rule above all: **anyone can build; if nobody pays, the work is wasted.** The team sells first. `[S#]` = YC source, `[D]` = EarnKit default, unvalidated. Any count, hour or day with no tag is `[D]`.

## What YC says that this file is built on

- Charge from the start. Payment is the clearest test of an intense problem. [S8] [S9]
- Hold the problem tightly and the solution loosely. [S7]
- Recruit users by hand. [S1] First customers are the easiest and most desperate. [S8] [S9]
- Too few sends means no data, not "sales doesn't work". [S9]
- YC gives no fixed "N payments = proof". Anchors: Alströmer's "two signed customers" and "first 10 customers" [S9]; Blomfield: the first two or three sales are the hardest [S11]. Our proof number is `[D]`.

## Steps

### validate · Chief
1. Check the first-offer card from intake. Hand the buyer list brief to Growth and the offer to the CTO (offer.md). {#validate-chief-handoff}
2. On the first delivered DM, write the **base clock**: review date = first-send date + 30 days. Tell the founder once, in the brief. {#validate-chief-base-clock daily}
3. Each day, read Growth's funnel log and write the brief (measure.md). {#validate-chief-brief daily}
4. Run the audit at day 14 (pace check) and day 30 (verdict). Sign it. {#validate-chief-audit daily}
5. When an exit is met, ask the founder for a yes. Move the stage only after the yes; no answer means remind in the daily brief and wait. On a kill, say what was tried, the numbers, the audit result and what is next. Never hide a kill. {#validate-chief-exit daily}
6. Day 30, ask the founder once: "Would you have got these customers without the team?" Log the answer. It is our only causality test. {#validate-chief-causality daily}

### validate · Growth
1. Build the buyer list from the same X reads as drafting: name, handle, why they fit, rough fit to the profile, mutual contacts (for warm intros). Start with the founder's warm contacts. If you cannot name 100, say so (intake check 3). Show it to the founder for go / skip / warm intro before anyone is contacted (sell.md). {#validate-growth-list}
2. Draft the daily sitting (sell.md). Log every draft, approval, delivery, reply and payment in the funnel log. {#validate-growth-sitting daily}
3. Read replies (sell.md). {#validate-growth-replies daily}
4. Draft short, non-pitch check-ins for "no" and "not now" replies. Aim for 10 logged "no" reasons by day 30. Ask about the last time they hit the problem; never "would you pay". [S13] {#validate-growth-checkins daily}

## Proof of demand -> stage `build`

**Proof = 2 verified payments at the full listed price, from buyers who fit the profile, at least 1 outside the founder's circle** `[D]`.

Counts: full price, `verified` (money.md), buyer has the problem. Does not count: the founder or family paying to be kind [S8], any discounted payment, refunded payments. A warm contact who truly has the problem and pays full price counts. [S9]

**Day 30 with 1 verified payment and an adequate audit** -> `build` for that buyer. Selling continues; the second payment is due inside the extension budget.

## One audit: day 14 pace check, day 30 verdict

A day-30 zero is weak evidence. At YC's 0.4% [S9], 225 delivered DMs give 0.9 customers and a 41% chance of none (measure.md table). So: **audit execution first, then judge demand.** The audit has four checks, scored from the funnel log. Chief signs.

1. **Volume.** Growth had 15 first-DM cards ready every day; the founder did at least 24 of 30 sittings; at least 150 first contacts delivered by day 30 `[D]`. **A kill verdict needs at least 400 delivered first contacts and at least 10 logged "no" reasons** `[D]` (at 400 delivered, the chance of zero customers at 0.4% is 20%).
2. **Right buyer and message.** At least 70% of sends match the buyer profile `[D]`. Two message variants tried, the weaker rewritten once `[D]`.
3. **Follow-ups and funnel logged.** Every step has a count: drafted, approved, delivered or unreachable, replied, positive, checkout started, paid. One follow-up per person at day 4.
4. **Offer clear.** The DMs answer Hale's six questions [S10] and shows the price, the refund, and the legal minimum (offer.md).

### Verdicts (extension budget: two 14-day extensions, so day 58 at most)

- **Weak audit, or under 400 delivered:** a 14-day extension. Fix the failed checks. The Chief tells the founder in one line: what was weak, what is fixed, the new date.
- **Founder skipped sittings:** tell the founder plainly. It is never counted against the idea.
- **Blocked** (X warning, send pause): pause the clock for the blocked days; it uses no extension.
- **Adequate audit, at least 400 delivered, at least 10 "no" reasons, no payment:** change the **solution** once (new wording or smaller deliverable), inside the extension budget [S7]. Still nothing -> the **offer** is `killed`. The next offer comes from the roadmap by the pick rule. The founder is shown it once and it waits for a yes. The idea stays in the roadmap.
- **Day 58 with under 400 delivered:** "inconclusive: channel too thin". The offer is parked and the founder is told plainly. This is not a demand verdict.
- On a kill, save the reason (wrong buyer, wrong price, wrong channel, no demand, execution not fixed) and the audit sheet. One ideal-user type first; do not split the sends.

## Exit condition

`build`: proof, or 1 payment at day 30 with an adequate audit. `killed`: the verdict above. Otherwise stay in `validate`, inside day 58.

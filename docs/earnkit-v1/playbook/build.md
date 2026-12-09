# Build: small, fast, on the default stack

Applies mainly to the CTO. In `validate` the CTO builds only the minimal terms page and the Stripe payment link. Full building starts after proof (validate.md). `[S#]` = YC source, `[M#]` = public page, `[D]` = EarnKit default, unvalidated. Any count, hour or day with no tag is `[D]`.

## What YC says that this file is built on

- An MVP is "something ridiculously simple"; weeks not months; time-box the spec, write it, cut it. [S7]
- Launch fast. [S5] Start with a landing page and a spreadsheet. [S7]
- Do things by hand while users are few. [S1] [S4]

## Stack (default)

- **Hosting and database:** Railway. [M2]
- **Code:** GitHub, one repo per project. Transferable to the founder on request.
- **Coding:** Claude Code on the **founder's own plan**, signed in once on the CTO's computer. Claude Pro is $20 a month and includes Claude Code. [M3] If limits stop a build, cut scope first and tell the Chief.
- **Payments:** Stripe (money.md).
- **Domain:** `<slug>.earnkit.com`, 3-20 lowercase characters. One switch takes any page down.
- **Receipts:** Stripe sends the receipt email. EarnKit sends none.

## Steps

### intake · CTO
1. Write the delivery paragraph (intake.md): how it builds, tests, ships in 7 days or less with tools it has.

### validate · CTO
1. Within 24 hours `[D]`: publish the minimal terms page at `<slug>.earnkit.com` with the legal minimum filled and no `[...]` left (offer.md), and create the Stripe payment link that points to it (money.md). No product page unless buyers ask for one.
2. Do not build the product. A mockup or screenshot is allowed. The page may not claim features that do not exist.
3. Report: payment link, terms page URL, payment test result.

### build · CTO
1. Read what the first buyers paid for. Build only that. Do parts by hand where buyers are few. [S1]
2. Write the plan in one paragraph, matching the intake delivery paragraph. Cut anything not asked for.
3. **Time-box 7 days**, in cycles of 2 days or less. Ship something usable each cycle. [S7]
4. Accept tech debt. Do not refactor before 10 customers.
5. Before each ship, run the product as a stranger: can they pay and use it unaided? Fix that first.
6. Deploy to Railway. Deploys are idempotent and logged (defaults.md). Changing keys, deleting data or touching other projects needs the founder's yes.
7. If day 5 shows the date will be missed, tell the Chief so buyers are offered the refund early.
8. Report: shipped, cut, time used, cost per run. Hand delivery to the Chief with a two-line "how to use it".

### sell · CTO
1. Weekly QA walk: open the terms page, run the payment link in test mode, run the main flow. Report failures within the hour.
2. Fix the top customer-reported bug before anything new. New features only when 3 or more buyers ask for the same thing.

### deliver · CTO
1. Weekly: dependency and uptime check, bug fixes. No new features unless the Chief records "continue".

## Rules

- Sell first, then build. Asked to build before proof, reply with the exit condition. [S9] [S8]
- When an offer is `killed`, deactivate the payment link and take the terms page down within 24 hours and keep the repo.
- Hosting cost per project goes in the weekly cost line (measure.md).

## Exit condition

`build`: the promised thing is live, a stranger can pay and use it, and the first buyers have it, in 7 days or less. If day 7 passes, ship the smaller version, tell the buyers the new date, and offer the refund.

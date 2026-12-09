# Offer: price sheet, legal minimum, terms page, refund

Applies in `validate`, then `build` and `sell`. No free trials. Every offer has a price from day 1 and a 30-day refund. EarnKit's own pricing is not in this playbook: pricing is a launch question. `[S#]` = YC source, `[M#]` = public page, `[D]` = EarnKit default, unvalidated. Any count, hour or day with no tag is `[D]`.

## What YC says that this file is built on

- Price from value; cost is a floor; competitors are a reference. [S10]
- Charge more than you think; too low is the top mistake. Value about 10x price. [S10]
- B2B with measurable savings: about a third of value (25-50%); never at or below cost; no price wars. [S11]
- Do not discount ("the number one mistake with pre-sales"). [S8]
- Money-back guarantee instead of a free trial. [S9]
- Do not over-optimise early: "pick a number, try and sell it." [S11]

## Steps

### validate · Chief
1. Write the offer from the first-offer card: who, the one problem, what they get, by when, for how much. Fill the price sheet below. {#validate-chief-offer}
2. Write the DM offer line and the minimal terms page (rules below). Pick the product name (defaults.md). The founder approves the DM template once (sell.md). {#validate-chief-dm-line}
3. Check the legal minimum is on the terms page before any send, and ask once for the legal review (below). No send before it is logged. {#validate-chief-legal-check}

### build · Chief
1. Tell every paying buyer, in one personal message from the approved welcome template, what they get and the delivery date. {#build-chief-buyer-date daily}
2. If the date will be missed, offer the refund first, before the buyer asks. {#build-chief-late-refund daily}

### build · CTO
1. Change the terms page to match what is being built. Never promise more than buyers paid for. {#build-cto-terms-match}

## Price sheet (one table per product, saved with the project)

1. **Value.** Money per month or use: saved, earned, or hours x the buyer's hour. Use what buyers said, not invention. Small buyers: price about 10% of monthly value. [S10] B2B with a provable saving: up to about a third. [S11] If value cannot be put in money, the idea fails intake check 5.
2. **Cost floor.** Hosting [M2], the product's own model and API cost, Stripe 2.9% + $0.30 per US card payment, not returned on refunds [M1], refund reserve 15% of first-month revenue `[D]`, free credits counted as cash [S11]. **Floor = cost per customer / 0.2** (80% margin; YC's figure for software is 80-90% [S11]).
3. **Competitors (check, not set).** List 3 real competitors with real public prices. Delta 4 better: price at or above the median. About equal: not below the median. Value price above 1.5x the highest competitor and not clearly better: start at their top price `[D]`. Median below the floor: the idea fails.
4. **Start price** = max(cost floor, value price), capped by step 3. Write all three numbers and the final price.

No discounts, no founder prices, no "free for the first N". [S8]

In v1 set a one-time price: the brain verifies one-time payments only, so `offer_set` refuses a price charged each month or year.

**Price test is deferred.** After 20 or more qualified conversations at one price (a listed buyer who replied and was told the price) `[D]`, raise 5% at a time until about 20% push back. [S10] Before that, hold the price. Do not cut; fix how value is shown first. A change applies to new buyers only.

## Format

- **Pre-sale: charge before building, deliver in 7 days.** "Pay now, get it by [date], full refund within 30 days [S9]." The delivery date is at most 7 days from proof `[D]` and is a promise. If it will be missed, offer the refund proactively.
- After delivery, the same offer becomes the live product.
- No free tier, free trial or unpaid pilot. [S9]

## Legal minimum (on the terms page)

1. Seller legal name and contact.
2. What is sold.
3. Price.
4. Delivery date as a promise. In the US the FTC mail and internet order rule says ship by the stated date or offer a refund [M8; not read, from recollection; verify with a lawyer].
5. Terms.
6. Privacy.
7. Refund policy (text below).

The seller is the merchant (money.md), never EarnKit.

## Legal starting text (the CTO fills every `[...]`)

**Starting text, not legal advice. Jenil or the founder must review it once, before the first send.** The Chief logs the review. The 30-day answer time is `[D]`.

- **Terms.** "[Product] is sold by [seller legal name], [country]. Contact: [contact]. By paying you agree to these terms. You get: [deliverable]. Price: $[price], [once / each period], charged through Stripe. It is for your own use; do not resell or misuse it. It is provided as is. As far as the law allows, our liability is limited to the amount you paid. The law of [seller's state or country] applies. Dated [date]."
- **Privacy.** "To deliver [product] we keep your name, your contact and what you send us. Stripe handles your card; we never see the full number. We use hosting and AI tools to run the service; every message we send you was written from a template you approved. We do not sell your data. Write to [contact] to see or delete it; we answer within 30 days."
- **Delivery promise.** "You get [deliverable] by [date]. If we will miss that date, we tell you before it and offer a full refund."
- **Refund.** The refund policy text below, unchanged.

## Terms page (minimal hosted page the payment link points to)

- Selling happens in DMs, and a buyer who says yes gets the Stripe payment link (CTO or CFO creates it with the founder's Stripe key). This is a **pre-sale: charge before building, deliver in 7 days**.
- The payment link points to a minimal hosted page at `earnkit.com/t/<slug>` that holds only the seven legal items above and says "pre-sale: charge before building, deliver in 7 days". No pay button, no sales copy.
- Hale's six questions [S10] are answered in the DM thread: what is it, is it right for me, is it legit, who else uses it, how much and what's the catch, where can I get help.
- A full product page is built only if buyers ask for one.
- Short sentences, no jargon, no hype, no invented numbers or testimonials, no "launched" claims. Use "we".

## Refund policy text

"Try it for 30 days. If it is not right for you, reply 'refund' within 30 days of your payment and we will return the full amount to the card you paid with. No form, no questions asked."

Stripe sends the receipt email. Process: money.md.

## Exit condition

`validate`: payment link live, terms page live with the legal minimum, payment tested, price sheet saved, refund visible. `build`: the terms page matches what is delivered.

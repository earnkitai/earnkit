# Money: merchant, verification, refunds, disputes

Applies to the Chief, the CTO (payment links) and the founder (clicks refunds). Payment verification is the brain function `money`: code, not a bot. `[S#]` = YC source, `[M#]` = public page, `[D]` = EarnKit default, unvalidated. Any count, hour or day with no tag is `[D]`.

## Who is the seller

- **EarnKit is never the merchant of record.** The brain only verifies payments. [M5]
- **User #1 (Jenil):** Tokenfi Inc's US Stripe. Tax, disputes and refunds are Tokenfi's.
- **User #2:** their own Stripe, if they have a business. If not, flag it before the first sale: they need their own entity or a merchant-of-record provider. Payments through a provider are `stated` in v1, so prefer a user #2 who already has Stripe.
- **Tax:** Stripe Tax is the merchant's tool [M6]. The Chief says "talk to a tax advisor" once, at setup, in two lines.
- No customers in India for Jenil's run.

## Stripe access: no Stripe Connect, no webhook in v1 (opinion)

For two users, a key on the founder's own Stripe is simpler than Connect or a webhook. Connect is a launch item. The brain only reads charges, checkout sessions, payment intents, refunds and disputes; the CTO uses the same key to create the product, price and payment link. The key is stored by name and never printed. The brain never moves money.

## Stripe setup

- **User #1 (Jenil):** Tokenfi Inc's Stripe keys are already on file (STRIPE_SECRET_KEY for test, STRIPE_LIVE_SECRET_KEY for live). No setup steps; never ask him for a key.
- **User #2:** the Chief opens a secret card for their Stripe secret key (test first, then live). **No key or secret is ever typed in chat.** Whether a non-technical founder finds the key unaided is timed with user #2.

## Steps

### validate · CTO
1. With the founder's key, create the product, price and payment link. Test mode first. {#validate-cto-payment-link}
2. Run one test payment. Mark the link live only after it shows as `verified_test`. {#validate-cto-test-payment}

### validate · Chief
1. Check the price sheet: price above the cost floor, no discount code (offer.md). {#validate-chief-price-check}
2. Tell the founder the tax and refund points once, in two lines. {#validate-chief-tax-note}

### build · Chief
1. On each payment, confirm `money` shows it `verified` within 1 hour and tell the founder in the brief. The CFO's payment reporting (below) feeds this line; Chief sends it. {#build-chief-payment-check daily}

### sell · Chief
1. Every payment is flagged. At day 30, then every 4 weeks, write the cash summary: verified, stated, refunded, net, and the amount still in the refund window. {#sell-chief-cash-summary daily}
2. Weekly: one runway line, cash in, cash out (hosting, tools), months left. Ask [S3] if default alive or default dead. If a project burns more than it makes for 3 weeks past proof `[D]`, flag it. {#sell-chief-runway weekly}

## Verify

- `verified`: a live payment EarnKit fetched from Stripe itself as succeeded, not refunded. Found by the brain checking the project's payment link on each Chief checkin, or from a Stripe id a bot reports.
- `verified_test`: a test-mode payment. Never counts.
- `stated`: anything else. Shown apart; never in customer targets.
- Not counted: the founder paying themselves, a relative buying to be nice, refunded payments, discounted payments as proof.
- Fraud checks are Stripe's. We build none.

## Refund steps (the brain cannot refund)

### deliver · Chief
1. A buyer asks for a refund within 30 days. Inbound text alone triggers nothing. {#deliver-chief-refund-ask daily}
2. Check `money`: the payment exists and is 30 days old or less. {#deliver-chief-refund-check daily}
3. Send the founder the Stripe dashboard link for that payment, with one line, in the founder's own chat. Never argue with the buyer. {#deliver-chief-refund-link daily}
4. The founder clicks the refund. The next Chief checkin re-checks the charge and marks it refunded. Done within 2 business days `[D]`. {#deliver-chief-refund-recheck daily}
5. Draft one question for the founder to send the buyer: "Anything we should have done better?" Log the reason. {#deliver-chief-refund-question daily}
6. After 30 days no refunds by default, except a delivery failure. Then the Chief asks the founder. {#deliver-chief-refund-late daily}

## Dispute steps

### deliver · Chief
1. A Chief checkin shows a disputed charge: tell the founder the same day. {#deliver-chief-dispute-tell daily}
2. Within 3 days `[D]`, gather the evidence pack: page snapshot, delivery proof, the thread, the refund policy. {#deliver-chief-dispute-evidence daily}
3. The founder submits it in Stripe before the due date Stripe shows. {#deliver-chief-dispute-submit daily}
4. No delivery proof: accept the dispute or refund. {#deliver-chief-dispute-no-proof daily}

## CFO: payment reporting, books, credits

The brain's `money` action verifies payments by looking them up in Stripe. The CFO reports on those rows. The CFO never moves money: no refunds, payouts, transfers or purchases.

### validate · CFO
1. Payment reporting: on days with a payment, list new `money` rows with status `verified`, `verified_test` or `stated`, refunds and disputes, in the Chief's daily brief. {#validate-cfo-payments daily}

### build · CFO
1. Payment reporting: on days with a payment, list new `money` rows with status `verified`, `verified_test` or `stated`, refunds and disputes, in the Chief's daily brief. {#build-cfo-payments daily}
2. Simple books per project, weekly: revenue, refunds, Stripe fees [M1], costs (Railway $, Claude and API $), net. The CFO writes this line and the Chief's cash summary and runway line use it, so there is one set of numbers. {#build-cfo-books weekly}
3. Free program credits (Railway, Anthropic and others): scan EarnKit `find` once per project in `build`, then monthly. A claim that needs a form, a card or a commitment is a draft the founder approves and submits. {#build-cfo-credits}

### sell · CFO
1. Payment reporting: on days with a payment, list new `money` rows with status `verified`, `verified_test` or `stated`, refunds and disputes, in the Chief's daily brief. {#sell-cfo-payments daily}
2. Simple books per project, weekly: revenue, refunds, Stripe fees [M1], costs (Railway $, Claude and API $), net. The CFO writes this line and the Chief's cash summary and runway line use it, so there is one set of numbers. {#sell-cfo-books weekly}

### deliver · CFO
1. Payment reporting: on days with a payment, list new `money` rows with status `verified`, `verified_test` or `stated`, refunds and disputes, in the Chief's daily brief. {#deliver-cfo-payments daily}
2. Simple books per project, weekly: revenue, refunds, Stripe fees [M1], costs (Railway $, Claude and API $), net. The CFO writes this line and the Chief's cash summary and runway line use it, so there is one set of numbers. {#deliver-cfo-books weekly}

## Exit condition

Every payment has a flag. Every refund and dispute is logged. Weekly numbers are in the brief.

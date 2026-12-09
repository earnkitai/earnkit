/**
 * Brain v1 C1: `offer_set`. The offer and seller fields reach the project row only through a trusted event, after
 * the founder's yes on the first-offer card, each one checked; parts add up; the result says what the terms page
 * still needs.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { UNTRUSTED_APPROVAL } from './guards';
import { EMPTY_OFFER, KILLED_OFFER, SENSITIVE_STAYS, NO_OFFER_YES, OFFER_FIELDS, TERMS_REQUIRED, missingTermsFields, readContact, readOffer, readPaymentLink, termsUrl } from './offer';
import type { Stage } from './playbook';
import { newPaymentTag } from './projects';
import { report, type EventResult, type ReportReply } from './report';
import { reportHelp } from './tool-text';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

const NOW = new Date('2026-12-09T12:00:00Z');
let n = 0;
type Seeded = { builderId: number; id: string; slug: string; tag: string };
async function seed(stage: Stage = 'validate'): Promise<Seeded> {
  n++;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${930000 + n}, ${'brain-offer-' + n}) RETURNING id`;
  const slug = `offer-${stage}-${n}`;
  const [p] = await sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage) VALUES (${b.id}, ${slug}, ${newPaymentTag()}, ${stage}) RETURNING id, payment_tag`;
  return { builderId: b.id as number, id: p.id as string, slug, tag: p.payment_tag as string };
}
type Event = { type: string; source?: string; idempotency_key?: string; payload?: Record<string, unknown> };
async function send(p: Seeded, events: Event[], now: Date = NOW): Promise<ReportReply> {
  const r = await report({ builderId: p.builderId, installationId: 1, now }, { role: 'cto', project: p.slug, outcome: 'done', events });
  assert.ok('events' in r, JSON.stringify(r));
  return r as ReportReply;
}
const one = async (p: Seeded, event: Event, now: Date = NOW): Promise<EventResult> => (await send(p, [event], now)).events[0];
const yes = (gate = 'first_offer') => ({ type: 'founder_yes', payload: { gate, quote: 'yes, sell that' } });
const set = (payload: Record<string, unknown>, more: Partial<Event> = {}): Event => ({ type: 'offer_set', payload, ...more });
const row = async (p: Seeded) => (await sql()`SELECT * FROM brain_projects WHERE id = ${p.id}`)[0];
async function rejected(p: Seeded, payload: Record<string, unknown>, reason: string | RegExp): Promise<void> {
  const r = await one(p, set(payload));
  assert.equal(r.result, 'rejected', JSON.stringify(r));
  if (typeof reason === 'string') assert.equal(r.reason, reason);
  else assert.match(r.reason!, reason);
}

const FULL = {
  product_name: 'Ledger Lint',
  promise: 'A weekly report of the mistakes in your books.',
  price_cents: 4900,
  currency: 'USD',
  period: 'month',
  delivery_days: 5,
  payment_link_url: 'https://buy.stripe.com/test_abc123',
  seller_legal_name: 'Ada Lovelace LLC',
  seller_country: 'United States',
  seller_contact: 'ada@example.com',
  governing_law: 'the State of Delaware, USA',
  sensitive_data: false,
};

test('an offer_set from an untrusted source is rejected', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  const r = await one(p, set(FULL, { source: 'untrusted' }));
  assert.deepEqual([r.result, r.reason], ['rejected', UNTRUSTED_APPROVAL]);
  const after = await row(p);
  assert.deepEqual([after.product_name, after.price_cents, after.seller_legal_name, after.offer_set_at], [null, null, null, null]);
  assert.equal((await sql()`SELECT 1 FROM brain_events WHERE project_id = ${p.id} AND type = 'offer_set'`).length, 0);
});

test('an offer_set without the founder_yes for the first-offer card is rejected; either gate name opens it, at any age', { skip }, async () => {
  const p = await seed();
  await rejected(p, FULL, NO_OFFER_YES);
  // A yes for another gate, and an untrusted yes, open nothing.
  await one(p, yes('validate>build'));
  await one(p, { ...yes(), source: 'untrusted' });
  await rejected(p, FULL, NO_OFFER_YES);
  assert.equal((await row(p)).product_name, null);
  // The yes on the card, logged long ago, still counts.
  await one(p, yes(), new Date(NOW.getTime() - 200 * 24 * 3_600_000));
  assert.equal((await one(p, set({ product_name: 'Ledger Lint' }))).result, 'stored');
  // The same yes logged as the move it opens.
  const q = await seed();
  await one(q, yes('intake>validate'));
  assert.equal((await one(q, set({ product_name: 'Ledger Lint' }))).result, 'stored');
});

test('partial sets accumulate, and the result lists the fields the terms page still needs, then its URL', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  const first = await send(p, [set({ product_name: ' Ledger Lint ', price_cents: 4900, currency: 'USD' })]);
  assert.equal(first.events[0].result, 'stored');
  assert.deepEqual(first.events[0].offer, { missing: ['promise', 'seller_legal_name', 'seller_country', 'seller_contact', 'governing_law'], payment_tag: p.tag });
  assert.equal(first.show_to_builder, 'The terms page still needs: promise, seller_legal_name, seller_country, seller_contact, governing_law.');
  let r = await row(p);
  // Stored trimmed, the currency lower-case; what was never sent keeps its default.
  assert.deepEqual([r.product_name, r.price_cents, r.currency, r.period, r.delivery_days, r.promise], ['Ledger Lint', 4900, 'usd', 'once', 7, null]);
  assert.equal(r.offer_set_at.toISOString(), NOW.toISOString());

  const later = new Date(NOW.getTime() + 3_600_000);
  const second = await one(p, set({ promise: 'A weekly report.\r\nSent every Monday.', seller_legal_name: 'Ada Lovelace LLC', seller_country: 'United States', period: 'month' }), later);
  assert.deepEqual(second.offer, { missing: ['seller_contact', 'governing_law'], payment_tag: p.tag });
  r = await row(p);
  assert.deepEqual([r.product_name, r.price_cents, r.promise, r.period, r.offer_set_at.toISOString()], ['Ledger Lint', 4900, 'A weekly report.\nSent every Monday.', 'month', later.toISOString()]);

  const third = await send(p, [set({ seller_contact: 'ada@example.com' }), set({ governing_law: 'England and Wales', payment_link_url: 'https://buy.stripe.com/test_abc123', delivery_days: 5, sensitive_data: true })]);
  assert.deepEqual(third.events[0].offer, { missing: ['governing_law'], payment_tag: p.tag });
  assert.deepEqual(third.events[1].offer, { missing: [], terms_url: `https://earnkit.com/t/${p.slug}`, payment_tag: p.tag });
  // One line for the founder: where the page stands after the last part.
  assert.equal(third.show_to_builder, `The terms page is at https://earnkit.com/t/${p.slug}.`);
  r = await row(p);
  assert.deepEqual([r.delivery_days, r.payment_link_url, r.sensitive_data, r.seller_contact], [5, 'https://buy.stripe.com/test_abc123', true, 'ada@example.com']);
  assert.deepEqual(missingTermsFields(r), []);

  // The stored event keeps what was set, and nothing else.
  const events = await sql()`SELECT payload, source, state FROM brain_events WHERE project_id = ${p.id} AND type = 'offer_set' ORDER BY id`;
  assert.deepEqual(events[0].payload, { product_name: 'Ledger Lint', price_cents: 4900, currency: 'usd' });
  assert.deepEqual(events[2].payload, { seller_contact: 'ada@example.com' });
  assert.deepEqual([events[0].source, events[0].state], ['trusted', 'done']);
  // A later change to one field keeps the rest.
  const changed = await one(p, set({ price_cents: 9900 }));
  assert.deepEqual(changed.offer, { missing: [], terms_url: termsUrl(p.slug), payment_tag: p.tag });
  assert.deepEqual([(await row(p)).price_cents, (await row(p)).product_name], [9900, 'Ledger Lint']);
});

test('a keyed offer_set is recorded once: the repeat is a duplicate and writes nothing', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  assert.equal((await one(p, set({ price_cents: 4900 }, { idempotency_key: 'offer-1' }))).result, 'stored');
  await sql()`UPDATE brain_projects SET price_cents = 100 WHERE id = ${p.id}`;
  assert.equal((await one(p, set({ price_cents: 4900 }, { idempotency_key: 'offer-1' }))).result, 'duplicate');
  assert.equal((await row(p)).price_cents, 100);
});

test('each offer field is checked: a bad value is rejected with a reason that names the field, and nothing is written', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  const bad: [Record<string, unknown>, RegExp][] = [
    [{ product_name: '' }, /payload\.product_name is plain text of 1 to 80/],
    [{ product_name: '   ' }, /payload\.product_name/],
    [{ product_name: 'x'.repeat(81) }, /payload\.product_name is plain text of 1 to 80/],
    [{ product_name: 7 }, /payload\.product_name/],
    [{ product_name: null }, /payload\.product_name/],
    [{ product_name: 'Ledger\nLint' }, /payload\.product_name holds a control character or a line break/],
    [{ product_name: 'Ledger\tLint' }, /payload\.product_name holds a control character/],
    [{ product_name: 'Ledger\u202eLint' }, /payload\.product_name holds a control character/],
    [{ product_name: 'Ledger <b>Lint</b>' }, /payload\.product_name holds < > \[ or \]/],
    [{ product_name: 'Ledger [beta]' }, /payload\.product_name holds < > \[ or \]/],
    [{ promise: 'x'.repeat(501) }, /payload\.promise is plain text of 1 to 500/],
    [{ promise: 'A report\u0007 each week' }, /payload\.promise holds a control character/],
    [{ promise: '<script>alert(1)</script>' }, /payload\.promise holds < > \[ or \]/],
    [{ price_cents: 49 }, /payload\.price_cents is a whole number from 50 to 10000000/],
    [{ price_cents: 10_000_001 }, /payload\.price_cents/],
    [{ price_cents: 49.5 }, /payload\.price_cents/],
    [{ price_cents: '4900' }, /payload\.price_cents/],
    [{ currency: 'dollars' }, /payload\.currency is three letters/],
    [{ currency: 'u$' }, /payload\.currency/],
    [{ currency: 840 }, /payload\.currency/],
    [{ period: 'week' }, /payload\.period is one of once, month, year/],
    [{ delivery_days: 0 }, /payload\.delivery_days is a whole number from 1 to 60/],
    [{ delivery_days: 61 }, /payload\.delivery_days/],
    [{ delivery_days: 2.5 }, /payload\.delivery_days/],
    [{ seller_legal_name: 'x'.repeat(121) }, /payload\.seller_legal_name is plain text of 1 to 120/],
    [{ seller_country: 'x'.repeat(61) }, /payload\.seller_country is plain text of 1 to 60/],
    [{ governing_law: 'x'.repeat(81) }, /payload\.governing_law is plain text of 1 to 80/],
    [{ seller_contact: 'not an address' }, /payload\.seller_contact is an email address or an https address/],
    [{ seller_contact: 'http://example.com/contact' }, /payload\.seller_contact/],
    [{ seller_contact: 'javascript:alert(1)' }, /payload\.seller_contact/],
    [{ seller_contact: 'mailto:ada@example.com' }, /payload\.seller_contact/],
    [{ seller_contact: 'ada@example.com, bob@example.com' }, /payload\.seller_contact/],
    [{ seller_contact: 'https://user:pw@example.com/' }, /payload\.seller_contact/],
    [{ seller_contact: 'https://example.com/"onmouseover="x' }, /payload\.seller_contact/],
    [{ sensitive_data: 'no' }, /payload\.sensitive_data is true or false/],
    [{}, /offer_set needs at least one field/],
    // One bad field refuses the whole event: the good one beside it is not written.
    [{ product_name: 'Ledger Lint', price_cents: 1 }, /payload\.price_cents/],
  ];
  for (const [payload, reason] of bad) await rejected(p, payload, reason);
  assert.equal((await one(p, { type: 'offer_set' })).reason, EMPTY_OFFER);
  const r = await row(p);
  assert.deepEqual([r.product_name, r.promise, r.price_cents, r.currency, r.period, r.delivery_days, r.seller_contact, r.offer_set_at], [null, null, null, null, 'once', 7, null, null]);
  // The edges that pass.
  const ok = await one(p, set({ product_name: 'x'.repeat(80), promise: 'y'.repeat(500), price_cents: 50, currency: 'eur', period: 'year', delivery_days: 60, seller_legal_name: 'z'.repeat(120), seller_contact: 'https://example.com/contact' }));
  assert.equal(ok.result, 'stored', JSON.stringify(ok));
  assert.equal((await one(p, set({ price_cents: 10_000_000, delivery_days: 1 }))).result, 'stored');
});

test('a link in the promise is refused, and in every other text field', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  await rejected(p, { promise: 'A weekly report. Details at https://evil.example/pay' }, /payload\.promise holds a web address/);
  for (const text of ['see http://evil.example', 'see HTTPS://evil.example', 'go to www.evil.example', 'WWW.evil.example now'])
    for (const field of ['product_name', 'promise', 'seller_legal_name', 'seller_country', 'governing_law']) await rejected(p, { [field]: text }, new RegExp(`payload\\.${field} holds a web address`));
  assert.equal((await row(p)).promise, null);
});

test('a non-Stripe payment link is refused', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  const reason = /payload\.payment_link_url is a Stripe payment link/;
  for (const url of [
    'https://evil.example/pay',
    'http://buy.stripe.com/test_abc',
    'https://buy.stripe.com.evil.example/test_abc',
    'https://evilstripe.com/test_abc',
    'https://stripe.com.evil.example/',
    'https://buy.stripe.com@evil.example/test_abc',
    'https://evil.example/?next=https://buy.stripe.com/x',
    'https://buy.stripe.com:8443/test_abc',
    'javascript:alert(1)//buy.stripe.com',
    'buy.stripe.com/test_abc',
    'https://buy.stripe.com/test abc',
    `https://buy.stripe.com/${'a'.repeat(500)}`,
    7,
  ])
    await rejected(p, { payment_link_url: url }, reason);
  assert.equal((await row(p)).payment_link_url, null);
  for (const url of ['https://buy.stripe.com/test_abc123', 'https://BUY.STRIPE.COM/abc', 'https://book.stripe.com/abc', 'https://checkout.stripe.com/c/pay/cs_test_1']) {
    const r = await one(p, set({ payment_link_url: url }));
    assert.equal(r.result, 'stored', url);
  }
  assert.equal((await row(p)).payment_link_url, 'https://checkout.stripe.com/c/pay/cs_test_1');
});

test('an unknown offer key is rejected by name, and no caller can write the Stripe key names', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  await rejected(p, { product_name: 'Ledger Lint', discount: 10 }, /offer_set does not take payload\.discount: the fields are product_name, /);
  for (const key of ['stripe_test_key_name', 'stripe_live_key_name', 'slug', 'stage', 'builder_id', 'merchant_of_record', 'offer_set_at', 'flags', 'id'])
    await rejected(p, { product_name: 'Ledger Lint', [key]: 'STRIPE_OTHER_KEY' }, new RegExp(`offer_set does not take payload\\.${key}`));
  const r = await row(p);
  assert.deepEqual([r.stripe_test_key_name, r.stripe_live_key_name, r.product_name, r.stage], ['STRIPE_SECRET_KEY', 'STRIPE_LIVE_SECRET_KEY', null, 'validate']);
  // The fields a caller can write are the offer's own, and none is a key name.
  assert.equal(OFFER_FIELDS.some((f) => /stripe|key/.test(f) && f !== 'payment_link_url'), false);
  for (const f of TERMS_REQUIRED) assert.ok((OFFER_FIELDS as readonly string[]).includes(f), f);
});

test('readOffer, readPaymentLink and readContact are pure and return the stored form', () => {
  assert.deepEqual(readOffer({ currency: ' EUR ', period: 'year', sensitive_data: true, product_name: undefined }), { ok: true, fields: { currency: 'eur', period: 'year', sensitive_data: true } });
  assert.deepEqual(readPaymentLink(' https://buy.stripe.com/abc '), { ok: true, value: 'https://buy.stripe.com/abc' });
  assert.deepEqual(readContact(' ada@example.com '), { ok: true, value: 'ada@example.com' });
  assert.deepEqual(readContact('https://example.com/contact'), { ok: true, value: 'https://example.com/contact' });
  assert.equal(readContact('ada@localhost').ok, false);
  assert.equal(readContact(`${'a'.repeat(190)}@example.com`).ok, false);
  assert.deepEqual(missingTermsFields({}), [...TERMS_REQUIRED]);
  assert.equal(termsUrl('ledger-lint'), 'https://earnkit.com/t/ledger-lint');
});

test('the report help table has a row for offer_set that names every field', () => {
  const help = reportHelp().help.events.find((e) => e.type === 'offer_set');
  assert.ok(help);
  for (const f of OFFER_FIELDS) assert.ok(help.fields.includes(f), f);
  assert.match(help.checked, /first_offer or intake>validate/);
  assert.match(help.checked, /Never accepted with source untrusted\./);
  assert.equal(/[—–]/.test(JSON.stringify(help)), false);
});

// ---- Phase B fix round ----

test('an offer_set for a project in stage killed is refused', { skip }, async () => {
  const p = await seed('killed');
  await one(p, yes());
  await rejected(p, { product_name: 'Ledger Lint' }, KILLED_OFFER);
  await rejected(p, FULL, KILLED_OFFER);
  const r = await row(p);
  assert.deepEqual([r.product_name, r.offer_set_at], [null, null]);
  assert.equal((await sql()`SELECT 1 FROM brain_events WHERE project_id = ${p.id} AND type = 'offer_set'`).length, 0);
  // Back in validate (the founder's next offer), it is taken again.
  await sql()`UPDATE brain_projects SET stage = 'validate' WHERE id = ${p.id}`;
  assert.equal((await one(p, set({ product_name: 'Ledger Lint' }))).result, 'stored');
});

test('sensitive_data goes from false to true freely, and back to false only after a privacy_review_logged event', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  // false to false and false to true need nothing.
  assert.equal((await one(p, set({ sensitive_data: false }))).result, 'stored');
  assert.equal((await one(p, set({ sensitive_data: true, product_name: 'Ledger Lint' }))).result, 'stored');
  assert.equal((await row(p)).sensitive_data, true);
  // Back to false with no privacy review: the whole event is rejected, its other fields with it.
  await rejected(p, { sensitive_data: false }, SENSITIVE_STAYS);
  await rejected(p, { sensitive_data: false, product_name: 'Another Name' }, SENSITIVE_STAYS);
  let r = await row(p);
  assert.deepEqual([r.sensitive_data, r.product_name], [true, 'Ledger Lint']);
  // So the review before build cannot be dodged: the move is still refused.
  await one(p, { type: 'founder_yes', payload: { gate: 'validate>build', quote: 'yes, build it' } });
  const move = await one(p, { type: 'stage_change', payload: { to: 'build' } });
  assert.deepEqual([move.result, /privacy_review_logged/.test(move.reason ?? '')], ['rejected', true]);
  // An untrusted privacy review does not count.
  assert.equal((await one(p, { type: 'privacy_review_logged', source: 'untrusted' })).result, 'rejected');
  await rejected(p, { sensitive_data: false }, SENSITIVE_STAYS);
  // Setting it true again, and other fields, are still taken.
  assert.equal((await one(p, set({ sensitive_data: true, price_cents: 4900 }))).result, 'stored');
  // With the review logged it may be set back.
  assert.equal((await one(p, { type: 'privacy_review_logged', payload: { note: 'no client data is kept' } })).result, 'stored');
  assert.equal((await one(p, set({ sensitive_data: false }))).result, 'stored');
  r = await row(p);
  assert.equal(r.sensitive_data, false);
});

test('the offer_set result carries the payment tag, which is not the slug and never changes', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  const r = await one(p, set({ product_name: 'Ledger Lint' }));
  assert.equal(r.offer?.payment_tag, p.tag);
  assert.match(p.tag, /^ek_[0-9a-f]{16}$/);
  assert.notEqual(p.tag, p.slug);
  // No offer field can write it.
  await rejected(p, { payment_tag: 'ek_0000000000000000' }, /offer_set does not take payload\.payment_tag/);
  assert.equal((await row(p)).payment_tag, p.tag);
});

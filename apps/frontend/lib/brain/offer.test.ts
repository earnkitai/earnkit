/**
 * Brain v1 C1: `offer_set`. The offer and seller fields reach the project row only through a trusted event, after
 * the founder's yes on the first-offer card, each one checked; parts add up; the result says what the terms page
 * still needs.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { UNTRUSTED_APPROVAL } from './guards';
import {
  EMPTY_OFFER, KILLED_OFFER, LATIN_ONLY, NO_OFFER_CHANGE_YES, NO_OFFER_YES, OFFER_CHANGE_GATE, OFFER_CHANGE_MAX_AGE_MS, OFFER_FIELDS, OFFICIAL_TEXT_LINE, ONE_TIME_ONLY, PAGE_FIELDS, SENSITIVE_STAYS, TERMS_REQUIRED, TEXT_BRAND_WORDS, WEB_ENDINGS,
  changedPageFields, foldText, isEmail, mailto, missingTermsFields, readContact, readOffer, readPaymentLink, readsAsOfficial, termsUrl, wordsOf,
  TECH_NAMES,
  holdsDomain,
} from './offer';
import { BRAND_WORDS, CURRENCIES, TRUST_WORDS, allowedCurrency, newPaymentTag, type Stage } from './projects';
import { DAY_FIRST, YES_IS_A_TAP, report, type EventResult, type EventsReply, type ReportReply } from './report';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

const NOW = new Date('2026-12-09T12:00:00Z');
let n = 0;
type Seeded = { builderId: number; id: string; slug: string; tag: string };
async function seed(stage: Stage = 'validate'): Promise<Seeded> {
  n++;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${930000 + n}, ${'brain-offer-' + n}) RETURNING id`;
  const slug = `offer-${stage}-${n}`;
  const entered = new Date(NOW.getTime() - 86_400_000);
  const [p] = await sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at, day_called_at) VALUES (${b.id}, ${slug}, ${newPaymentTag()}, ${stage}, ${entered}, ${entered}) RETURNING id, payment_tag`;
  // A report needs a served day.
  await sql()`INSERT INTO brain_days (project_id, day, served_at, orders) VALUES (${p.id}, '2026-12-08', ${entered}, '[]'::jsonb)`;
  return { builderId: b.id as number, id: p.id as string, slug, tag: p.payment_tag as string };
}
type Event = { type: string; source?: string; idempotency_key?: string; payload?: Record<string, unknown> };
/**
 * `yes()` among the events stands for the founder's tap in an earlier report: it is stored as that report would have
 * stored it, one second before `now`. The tap rules themselves are tested with real taps (`tap`).
 */
async function send(p: Seeded, all: Event[], now: Date = NOW): Promise<EventsReply> {
  const events = all.filter((e) => e.type !== 'founder_yes');
  for (const e of all.filter((x) => x.type === 'founder_yes'))
    await sql()`INSERT INTO brain_events (project_id, type, state, source, payload, created_at) VALUES (${p.id}, 'founder_yes', 'done', 'trusted', ${sql().json({ ...e.payload, call: 'earlier' } as never)}, ${new Date(now.getTime() - 1000)})`;
  if (events.length === 0) return { project: { slug: p.slug, stage: 'validate' }, events: [{ index: 0, type: 'founder_yes', result: 'stored' }] };
  const r = await report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, events });
  assert.ok('events' in r, JSON.stringify(r));
  return r as EventsReply;
}
const one = async (p: Seeded, event: Event, now: Date = NOW): Promise<EventResult> => (await send(p, [event], now)).events[0];
const tap = (p: Seeded, gate: string, now: Date = NOW, more: Record<string, unknown> = {}) => report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, taps: [{ gate, quote: 'yes', ...more }] }) as Promise<ReportReply>;
const yes = (gate = 'first_offer') => ({ type: 'founder_yes', payload: { gate, quote: 'yes, sell that' } });
const set = (payload: Record<string, unknown>, more: Partial<Event> = {}): Event => ({ type: 'offer_set', payload, ...more });
/** A character by its code point: the tests never hold an invisible or look-alike character as itself. */
const dot = (...cp: number[]): string => String.fromCodePoint(...cp);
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
  period: 'once',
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

test('an offer_set needs the founder\'s tap for first_offer from an earlier report, in the current stage, after a day reply', { skip }, async () => {
  const p = await seed();
  await rejected(p, FULL, NO_OFFER_YES);
  // A yes is a tap, never an event; a tap for another gate and an untrusted tap open nothing.
  assert.equal((await one(p, { type: 'founder_yes', payload: { gate: 'first_offer', quote: 'yes' } })).result, 'stored');
  const asEvent = await report({ builderId: p.builderId, installationId: 1, now: NOW }, { project: p.slug, events: [{ type: 'founder_yes', payload: { gate: 'first_offer', quote: 'yes' } }] }) as EventsReply;
  assert.deepEqual([asEvent.events[0].result, asEvent.events[0].reason], ['rejected', YES_IS_A_TAP]);
  const q = await seed();
  await tap(q, 'validate>build');
  assert.equal((await tap(q, 'first_offer', NOW, { source: 'untrusted' })).rejected?.[0].reason, UNTRUSTED_APPROVAL);
  await rejected(q, FULL, NO_OFFER_YES);
  // The tap and the offer in one report: refused. In the next report: stored, and again (an offer comes in parts).
  const both = await report({ builderId: q.builderId, installationId: 1, now: NOW }, { project: q.slug, taps: [{ gate: 'first_offer', quote: 'yes' }], events: [set(FULL)] }) as EventsReply;
  assert.deepEqual([both.stored, both.events[0].reason], [{ taps: 1 }, NO_OFFER_YES]);
  const later = new Date(NOW.getTime() + 1000);
  assert.equal((await one(q, set({ product_name: 'Ledger Lint' }), later)).result, 'stored');
  assert.equal((await one(q, set({ promise: FULL.promise }), later)).result, 'stored');
  // A tap is taken only after a day reply in the current stage; a yes from an earlier stage opens nothing.
  await sql()`UPDATE brain_projects SET stage = 'build', stage_entered_at = ${later} WHERE id = ${q.id}`;
  assert.equal((await one(q, set({ product_name: 'Ledger Lint Two' }), new Date(later.getTime() + 1000))).reason, NO_OFFER_YES);
  assert.equal((await tap(q, 'first_offer', new Date(later.getTime() + 2000))).rejected?.[0].reason, DAY_FIRST);
  // After the first send the first-offer yes is over.
  const r = await seed();
  await one(r, yes());
  await sql()`UPDATE brain_projects SET first_send_at = ${NOW} WHERE id = ${r.id}`;
  await rejected(r, { product_name: 'Ledger Lint' }, NO_OFFER_CHANGE_YES);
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
  const second = await one(p, set({ promise: 'A weekly report.\r\nSent every Monday.', seller_legal_name: 'Ada Lovelace LLC', seller_country: 'United States', period: 'once' }), later);
  assert.deepEqual(second.offer, { missing: ['seller_contact', 'governing_law'], payment_tag: p.tag });
  r = await row(p);
  assert.deepEqual([r.product_name, r.price_cents, r.promise, r.period, r.offer_set_at.toISOString()], ['Ledger Lint', 4900, 'A weekly report.\nSent every Monday.', 'once', later.toISOString()]);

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
    [{ currency: 'dollars' }, /payload\.currency is one of usd, eur, gbp, cad, aud, nzd, sgd, chf, inr, jpy/],
    [{ currency: 'u$' }, /payload\.currency/],
    [{ currency: 840 }, /payload\.currency/],
    [{ period: 'week' }, /payload\.period is once: v1 verifies one-time payments only/],
    // D2 review: a repeating price cannot be verified in v1.
    [{ period: 'month' }, /^v1 verifies one-time payments only\. Set a one-time price\.$/],
    [{ period: 'year' }, /^v1 verifies one-time payments only\. Set a one-time price\.$/],
    [{ delivery_days: 0 }, /payload\.delivery_days is a whole number from 1 to 30/],
    [{ delivery_days: 31 }, /payload\.delivery_days/],
    [{ delivery_days: 60 }, /payload\.delivery_days/],
    [{ delivery_days: 2.5 }, /payload\.delivery_days/],
    [{ seller_legal_name: 'x'.repeat(121) }, /payload\.seller_legal_name is plain text of 1 to 120/],
    [{ seller_country: 'x'.repeat(61) }, /payload\.seller_country is plain text of 1 to 60/],
    [{ governing_law: 'x'.repeat(81) }, /payload\.governing_law is plain text of 1 to 80/],
    [{ seller_contact: 'not an address' }, /payload\.seller_contact is an email address, like ada@example\.com/],
    [{ seller_contact: 'https://example.com/contact' }, /payload\.seller_contact/],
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
  const ok = await one(p, set({ product_name: 'x'.repeat(80), promise: 'y'.repeat(500), price_cents: 50, currency: 'eur', period: 'once', delivery_days: 30, seller_legal_name: 'z'.repeat(120), seller_contact: 'ada.l+terms@mail.example.co' }));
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
    // Phase C fix round: buy.stripe.com exactly, no other stripe.com host, and no host spelled with another full stop.
    'https://book.stripe.com/abc',
    'https://checkout.stripe.com/c/pay/cs_test_1',
    'https://stripe.com/pay',
    'https://xbuy.stripe.com/abc',
    'https://buy.stripe.com',
    `https://buy${dot(0x3002)}stripe${dot(0x3002)}com/abc`,
    `https://buy${dot(0xff0e)}stripe.com/abc`,
    `https://buy.stripe.com${dot(0x3002)}evil.example/abc`,
    'https://buy.stripe.com\\@evil.example/abc',
    'https://buy.stripe.com/abc"onclick="x',
    'javascript:alert(1)//buy.stripe.com',
    'buy.stripe.com/test_abc',
    'https://buy.stripe.com/test abc',
    `https://buy.stripe.com/${'a'.repeat(500)}`,
    7,
  ])
    await rejected(p, { payment_link_url: url }, reason);
  assert.equal((await row(p)).payment_link_url, null);
  for (const url of ['https://buy.stripe.com/test_abc123', 'https://BUY.STRIPE.COM/abc', ' https://buy.stripe.com/b/9AQ5kq?locale=en ']) {
    const r = await one(p, set({ payment_link_url: url }));
    assert.equal(r.result, 'stored', url);
  }
  assert.equal((await row(p)).payment_link_url, 'https://buy.stripe.com/b/9AQ5kq?locale=en');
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
  assert.deepEqual(readOffer({ currency: ' EUR ', period: 'once', sensitive_data: true, product_name: undefined }), { ok: true, fields: { currency: 'eur', period: 'once', sensitive_data: true } });
  for (const period of ['month', 'year']) assert.deepEqual(readOffer({ period }), { ok: false, reason: ONE_TIME_ONLY });
  assert.equal(ONE_TIME_ONLY, 'v1 verifies one-time payments only. Set a one-time price.');
  assert.deepEqual(readPaymentLink(' https://buy.stripe.com/abc '), { ok: true, value: 'https://buy.stripe.com/abc' });
  assert.deepEqual(readContact(' ada@example.com '), { ok: true, value: 'ada@example.com' });
  assert.equal(readContact('https://example.com/contact').ok, false);
  assert.equal(readContact('ada@localhost').ok, false);
  assert.equal(readContact(`${'a'.repeat(190)}@example.com`).ok, false);
  assert.deepEqual(missingTermsFields({}), [...TERMS_REQUIRED]);
  assert.equal(termsUrl('ledger-lint'), 'https://earnkit.com/t/ledger-lint');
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

// Phase C fix round: the terms page is public and on EarnKit's domain, so each field is read as a phishing page would write it.

const TEXTS = ['product_name', 'promise', 'seller_legal_name', 'seller_country', 'governing_law'] as const;

test('a brand word is refused in every text field, and an official-sounding word as a whole word in the product name', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  const official = new RegExp(`: ${OFFICIAL_TEXT_LINE.replace(/[.']/g, '\\$&')}$`);
  assert.equal(OFFICIAL_TEXT_LINE, "That text reads like an official or payment page. Use the product's and seller's own names.");
  // The reviewer's examples.
  for (const name of ['EarnKit Official Refund Portal', 'EarnKit Payments (verified)', 'EarnKit Payments', 'Stripe Inc']) for (const field of ['product_name', 'seller_legal_name']) await rejected(p, { [field]: name }, official);
  // A brand word, however it is cased, spaced or dressed, in any of the five.
  for (const text of ['EarnKit', 'earn kit', 'E a r n - K i t', 'EARN.KIT team', 'Stripe', 'S.t.r.i.p.e', 'Pay Pal', 'Not earnkit at all', dot(0xff25) + 'arnKit', 'Earn' + dot(0x212a) + 'it'])
    for (const field of TEXTS) {
      const r = await one(p, set({ [field]: text }));
      assert.equal(r.result, 'rejected', `${field}: ${text}`);
    }
  for (const field of TEXTS) await rejected(p, { [field]: 'Powered by Stripe' }, official);
  // A trust word names the page: refused in the product name only, as a whole word (D2 review), look-alike digits
  // read as letters and a final s allowed.
  for (const word of ['Official', 'Verified', 'verify', 'Secure', 'Security', 'Login', 'Signin', 'Checkout', 'Billing', 'Payment', 'Payments', 'Account', 'Accounts', 'Admin', 'Support', 'OFFICIAL', 'S3cure', '0fficial', 'L0gin'])
    await rejected(p, { product_name: `Ledger ${word} Desk` }, official);
  for (const name of ['Official Refund Portal', 'Secure Checkout', 'Secure-Checkout', 'The Login.']) await rejected(p, { product_name: name }, official);
  // A word that only holds one by chance is a product name like any other.
  for (const name of ['Blog Insights', 'Accounting Helper', 'Badminton Club', 'Supporter Kit', 'Securely Sent', 'Paymentology']) {
    const r = await one(p, set({ product_name: name }));
    assert.equal(r.result, 'stored', `${name}: ${JSON.stringify(r)}`);
  }
  // A legal name is a fact the founder cannot reword: no trust word is refused in it, only the brand words.
  for (const name of ['Tokenfi Inc', 'Smith Accounting LLC', 'Catalog Inc', 'Secure Payments Ltd', 'Official Support Co']) {
    const r = await one(p, set({ seller_legal_name: name }));
    assert.equal(r.result, 'stored', `${name}: ${JSON.stringify(r)}`);
  }
  for (const name of ['EarnKit Payments', 'Stripe Inc', 'PayPal Holdings', 'Earn Kit LLC']) await rejected(p, { seller_legal_name: name }, official);
  // The owner sells as Tokenfi Inc: the word is refused in a slug only.
  for (const field of TEXTS) assert.equal(readsAsOfficial(field, 'Tokenfi Inc'), false, field);
  // The trade mark, registered and copyright signs are kept as written in the two names, and nowhere else.
  const signed = await one(p, set({ product_name: `Ledger Lint${dot(0x2122)}`, seller_legal_name: `Ada Lovelace${dot(0xae)} LLC ${dot(0xa9)}` }));
  assert.equal(signed.result, 'stored', JSON.stringify(signed));
  const kept = await row(p);
  assert.deepEqual([kept.product_name, kept.seller_legal_name], [`Ledger Lint${dot(0x2122)}`, `Ada Lovelace${dot(0xae)} LLC ${dot(0xa9)}`]);
  await rejected(p, { product_name: dot(0x2122) }, /payload\.product_name needs at least one letter or digit/);
  await rejected(p, { product_name: `Earn${dot(0x2122)}Kit` }, official);
  await rejected(p, { promise: `A report${dot(0x2122)}` }, /payload\.promise holds an invisible character or an emoji/);
  assert.equal((await one(p, set({ promise: 'A weekly report, with support by email and a secure login to your account.' }))).result, 'stored');
  assert.equal((await one(p, set({ product_name: 'Ledger Lint', seller_legal_name: 'Ada Lovelace LLC' }))).result, 'stored');
  // Pure, on the folded text.
  assert.equal(foldText(' E-a.r n\tKit\u00ae 2 '), 'earnkit2');
  assert.deepEqual([readsAsOfficial('promise', 'support by email'), readsAsOfficial('product_name', 'Support Desk'), readsAsOfficial('governing_law', 'the law of PayPal'), readsAsOfficial('seller_legal_name', 'Support Desk Ltd')], [false, true, true, false]);
  assert.deepEqual(wordsOf('S3cure-Check0ut  v2'), ['secure', 'checkout', 'v2']);
  assert.deepEqual([...TEXT_BRAND_WORDS], ['earnkit', 'stripe', 'paypal']);
  for (const w of ['earnkit', 'stripe', 'paypal', 'tokenfi']) assert.ok(BRAND_WORDS.includes(w), w);
  for (const w of ['official', 'verified', 'verify', 'secure', 'security', 'login', 'checkout', 'billing', 'payment', 'account', 'admin', 'support']) assert.ok(TRUST_WORDS.includes(w), w);
});

test('invisible characters, emoji, other scripts and text with no letter or digit are refused', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  const unseen = [0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x00ad, 0x061c, 0xe000, 0xf8ff, 0xe0041, 0x3164, 0x115f, 0x1160, 0x0378];
  for (const cp of unseen) for (const field of TEXTS) await rejected(p, { [field]: `Ledger${dot(cp)}Lint` }, new RegExp(`payload\\.${field} holds an invisible character or an emoji`));
  // "Earn" + zero-width space + "Kit": refused, whichever rule sees it first.
  for (const field of TEXTS) assert.equal((await one(p, set({ [field]: `Earn${dot(0x200b)}Kit` }))).result, 'rejected', field);
  for (const cp of [0x1f4b8, 0x1f512, 0x2705, 0x2764, 0x1f600]) await rejected(p, { product_name: `Ledger Lint ${dot(cp)}` }, /payload\.product_name holds an invisible character or an emoji/);
  // A lone surrogate is refused before the field is read (it cannot be stored); readOffer refuses it too.
  assert.equal((await one(p, set({ product_name: 'Ledger\ud83dLint' }))).result, 'rejected');
  assert.deepEqual(readOffer({ product_name: 'Ledger\ud83dLint' }), { ok: false, reason: 'payload.product_name holds an invisible character or an emoji: send plain text' });
  // One script: every letter is Latin. Cyrillic "Е" then "arnKit Inc" reads as the brand and is no Latin text.
  const latin = /Latin letters only for now/;
  assert.equal(LATIN_ONLY, 'Latin letters only for now');
  for (const field of ['product_name', 'promise', 'seller_legal_name']) await rejected(p, { [field]: `${dot(0x0415)}arnKit Inc` }, latin);
  for (const text of [`Ledger ${dot(0x041b, 0x0438, 0x043d, 0x0442)}`, dot(0x5e33, 0x7c3f), `L${dot(0x03b5)}dger`, dot(0x0644, 0x064a, 0x062f, 0x062c, 0x0631)]) for (const field of TEXTS) assert.equal((await one(p, set({ [field]: text }))).result, 'rejected', `${field}: ${text}`);
  await rejected(p, { product_name: dot(0x5e33, 0x7c3f) }, latin);
  // At least one letter or digit.
  for (const text of ['...', '---', "' '", '!?', '(*)']) for (const field of ['product_name', 'promise', 'seller_legal_name']) await rejected(p, { [field]: text }, new RegExp(`payload\\.${field} needs at least one letter or digit`));
  for (const field of ['seller_country', 'governing_law']) assert.equal((await one(p, set({ [field]: '. - .' }))).result, 'rejected', field);
  // Latin with accents is Latin; digits and common punctuation pass.
  const ok = await one(p, set({ product_name: 'Café Ledger 2: the “books” checker', promise: 'Señor-grade reports; 100% yours & £5 off.\nEvery Monday!', seller_legal_name: 'Müller & Søn GmbH', seller_country: "Côte d'Ivoire", governing_law: 'São Paulo, Brazil' }));
  assert.equal(ok.result, 'stored', JSON.stringify(ok));
  // The old refusals still hold.
  await rejected(p, { product_name: 'Ledger\nLint' }, /control character or a line break/);
  await rejected(p, { seller_legal_name: 'Ada [LLC]' }, /holds < > \[ or \]/);
});

test('a web address in any shape is refused; "Inc." and "U.S." stay allowed in the legal name and the law', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  const web = (field: string) => new RegExp(`payload\\.${field} holds a web address`);
  await rejected(p, { promise: 'Pay now at stripe-secure.io/pay' }, web('promise'));
  for (const text of ['Pay now at refunds.io/pay', 'see evil.com', 'Ledger.app', 'go to bit.ly/x', 'Shop.Example.CO.UK', 'Evil.Net/pay', 'evil.net', 'EVIL.COM', 'Evil.Com', 'asp.net.evil.io', 'myasp.net', 'get it at ledger2.dev', 'ftp://files here', '//evil here', 'mail ada@home', 'a.co']) {
    const expectWeb = true;
    for (const field of ['product_name', 'promise', 'seller_country'] as const) {
      const r = await one(p, set({ [field]: text }));
      assert.equal(r.result, expectWeb || field === 'seller_country' ? 'rejected' : 'stored', `${field}: ${text}: ${JSON.stringify(r)}`);
      if (expectWeb && field !== 'seller_country') assert.match(r.reason!, web(field), text);
    }
  }
  for (const text of ['see https://x', 'x://y', '//evil', 'ada@home', 'www.evil']) for (const field of ['seller_legal_name', 'governing_law']) await rejected(p, { [field]: text }, web(field));
  // Second review: four technology names, as whole words in any case, and a bare .NET, are no address. Nothing else is exempt.
  for (const text of ['ASP.NET migration audit', 'A .NET starter', '.NET developer', 'A VB.NET and asp.net audit', 'ADO.NET, ML.NET and Node.js', 'An audit of your ASP.NET.']) {
    for (const field of ['product_name', 'promise'] as const) assert.equal((await one(p, set({ [field]: text }))).result, 'stored', `${field}: ${text}`);
  }
  assert.deepEqual(TECH_NAMES, ['asp.net', 'vb.net', 'ado.net', 'ml.net']);
  const refused = ['EVIL.COM', 'Evil.Com', 'evil.net', 'Evil.Net/pay', 'asp.net.evil.io', 'myasp.net', 'ASP.NET/pay', 'asp.net-evil.io', 'ASP.NET and evil.net', 'x.Com', 'AI.DEV', 'F#.NET x.net'];
  assert.deepEqual(refused.filter((t) => !holdsDomain(t)), []);
  assert.deepEqual(['ASP.NET migration audit', 'A .NET starter', '(ASP.NET)', 'Node.js', 'v2.0', 'Inc.'].filter(holdsDomain), []);
  // Targeted review: a space that is not the plain one hides a word break, and a look-alike full stop hides a dot.
  const thin = String.fromCharCode(0x2009);
  for (const text of [`ya${thin}ml.net`, `w${String.fromCharCode(0x200a)}asp.net`, `torn${String.fromCharCode(0x202f)}ado.net`, `ht${String.fromCharCode(0xa0)}ml.net`, `a${String.fromCharCode(0x3000)}b`, `a${String.fromCharCode(0x205f)}b`])
    for (const field of ['product_name', 'promise', 'seller_legal_name', 'seller_country', 'governing_law']) await rejected(p, { [field]: text }, new RegExp(`payload\\.${field} holds a space that is not a plain space`));
  for (const dot of [0x2024, 0x3002, 0xff0e, 0xff61, 0xb7])
    for (const field of ['product_name', 'promise', 'seller_legal_name', 'seller_country', 'governing_law']) await rejected(p, { [field]: `evil${String.fromCharCode(dot)}com` }, new RegExp(`payload\\.${field} holds a character that reads as a full stop`));
  // More endings; the names that are no address still pass.
  for (const text of ['evil.sh', 'evil.tv', 'Evil.PRO', 'pay at evil.money', 'x.cloud/y']) for (const field of ['product_name', 'promise'] as const) await rejected(p, { [field]: text }, web(field));
  for (const text of ['Node.js', 'Next.js audit', 'v2.0', 'ASP.NET', 'A plain space stays']) assert.equal((await one(p, set({ product_name: text }))).result, 'stored', text);
  for (const text of ['Ada U.S. Holdings Inc.', 'Lovelace S.p.A.', 'Ada B.V.']) assert.equal((await one(p, set({ seller_legal_name: text }))).result, 'stored', text);
  // Dots that are no address.
  assert.equal((await one(p, set({ seller_legal_name: 'Ada Lovelace, Inc.', governing_law: 'the State of Delaware, U.S.' }))).result, 'stored');
  assert.equal((await one(p, set({ seller_legal_name: 'A.B. Lovelace Ltd.' }))).result, 'stored');
  assert.equal((await one(p, set({ promise: 'Version 2.0 of the report. Sent by 9 a.m. each Monday.', product_name: 'Ledger Lint v1.5' }))).result, 'stored');
  // D2 review: only a common web ending makes word.tld an address, so a product can be named after its stack.
  for (const name of ['Node.js Monitor', 'Next.js Starter', 'Ledger v2.0', 'Vue.js and Three.js Kit', 'Notes.md Sync']) {
    const r = await one(p, set({ product_name: name, promise: `A setup of ${name} for your team.` }));
    assert.equal(r.result, 'stored', `${name}: ${JSON.stringify(r)}`);
  }
  for (const ending of WEB_ENDINGS) await rejected(p, { promise: `Find us at ledgerlint.${ending} today` }, web('promise'));
  assert.equal(WEB_ENDINGS.length, 55);
});

test('seller_country and governing_law take letters and a few marks only', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  for (const bad of ['United States (USA)', 'Country 1', 'UK; and more', 'UK/US', 'UK: here', 'France, EU', 'Go to "here"', 'A & B'])
    await rejected(p, { seller_country: bad }, /payload\.seller_country is letters, spaces, hyphens, apostrophes and full stops only/);
  for (const bad of ['Law (see site)', 'Title 18', 'UK; US', 'the law of "here"', 'A & B', 'England/Wales'])
    await rejected(p, { governing_law: bad }, /payload\.governing_law is letters, spaces, hyphens, apostrophes, full stops and commas only, like England and Wales/);
  await rejected(p, { seller_country: 'x'.repeat(61) }, /1 to 60/);
  for (const country of ['United Kingdom', "Côte d'Ivoire", 'Guinea-Bissau', 'U.S.', 'x'.repeat(60)]) assert.equal((await one(p, set({ seller_country: country }))).result, 'stored', country);
  for (const law of ['England and Wales', 'the State of Delaware, USA', 'New South Wales, Australia', "Hawai'i, U.S."]) assert.equal((await one(p, set({ governing_law: law }))).result, 'stored', law);
});

test('the contact is an email address only, with nothing that could add a mailto header', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  const bad = [
    'https://evil.io/earnkit-login', 'https://example.com/contact', 'a%0Abcc@b.co', 'a%0D%0Abcc:x@b.co', 'ada@example.com?subject=hi', 'ada@example.com?bcc=x@y.co', 'ada@example.com&cc=x@y.co',
    '"ada"@example.com', "ada'x@example.com", 'ada lovelace@example.com', 'ada@exa mple.com', 'ada@example', 'ada@.example.com', 'ada@example..com', 'ada..l@example.com', '.ada@example.com', 'ada@-example.com',
    'ada@example.com.', 'ada@@example.com', 'a,b@example.com', 'ada@example.com,bob@example.com', 'ada<x>@example.com', 'ada@example.com/path', 'ada:pw@example.com', 'ada#x@example.com', 'ada=x@example.com',
    `ad${dot(0x0430)}@example.com`, `ada@ex${dot(0x0430)}mple.com`, `ada${dot(0x200b)}@example.com`, 'ada@example.com\nbcc: x@y.co', 'tel:+15551234567', '@example.com', 'ada@', 'a'.repeat(65) + '@example.com',
  ];
  for (const contact of bad) {
    await rejected(p, { seller_contact: contact }, /payload\.seller_contact is an email address, like ada@example\.com/);
    assert.equal(isEmail(contact), false, contact);
  }
  assert.equal((await row(p)).seller_contact, null);
  for (const good of ['ada@example.com', 'Ada.L+terms@mail.example.co', 'a_b-c@x1.io', '  ada@example.com  ']) assert.equal((await one(p, set({ seller_contact: good }))).result, 'stored', good);
  assert.equal((await row(p)).seller_contact, 'ada@example.com');
  assert.equal(mailto('ada+x@example.com'), 'mailto:ada%2Bx@example.com');
});

test('the currency is one of ten', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  assert.deepEqual([...CURRENCIES], ['usd', 'eur', 'gbp', 'cad', 'aud', 'nzd', 'sgd', 'chf', 'inr', 'jpy']);
  const list = /payload\.currency is one of usd, eur, gbp, cad, aud, nzd, sgd, chf, inr, jpy/;
  for (const c of ['isk', 'ISK', 'btc', 'xxx', 'krw', 'usdc', 'us']) await rejected(p, { currency: c }, list);
  for (const c of CURRENCIES) assert.equal((await one(p, set({ currency: c.toUpperCase() }))).result, 'stored', c);
  assert.equal((await row(p)).currency, 'jpy');
  assert.deepEqual([allowedCurrency(' EUR '), allowedCurrency('isk'), allowedCurrency('')], ['eur', null, null]);
});

test('after the first send, each change to the offer needs its own tap for offer_change from the last 7 days', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  assert.equal((await one(p, set(FULL))).result, 'stored');
  // Before the first send the first-offer yes is enough, for any change.
  assert.equal((await one(p, set({ price_cents: 5900, product_name: 'Ledger Lint Two' }))).result, 'stored');
  await sql()`UPDATE brain_projects SET first_send_at = ${NOW} WHERE id = ${p.id}`;
  assert.deepEqual([OFFER_CHANGE_GATE, OFFER_CHANGE_MAX_AGE_MS], ['offer_change', 7 * 86_400_000]);
  const changes: Record<string, unknown>[] = [
    { product_name: 'Ledger Lint Three' }, { promise: 'Something else entirely.' }, { price_cents: 99900 }, { currency: 'eur' }, { delivery_days: 30 },
    { seller_legal_name: 'Someone Else LLC' }, { seller_country: 'Canada' }, { seller_contact: 'other@example.com' }, { governing_law: 'Ontario, Canada' },
    { payment_link_url: 'https://buy.stripe.com/other' }, { sensitive_data: true }, { customer: 'Someone else.' },
  ];
  for (const change of changes) await rejected(p, change, NO_OFFER_CHANGE_YES);
  let r = await row(p);
  assert.deepEqual([r.product_name, r.price_cents, r.currency, r.seller_contact, r.payment_link_url], ['Ledger Lint Two', 5900, 'usd', 'ada@example.com', FULL.payment_link_url]);
  // A report that repeats the stored values needs none.
  assert.equal((await one(p, set({ product_name: ' Ledger Lint Two ', price_cents: 5900, currency: 'USD', period: 'once', delivery_days: 5 }))).result, 'stored');
  // The tap and the change in one report: refused. An untrusted tap opens nothing.
  const t1 = new Date(NOW.getTime() + 1000);
  const both = await report({ builderId: p.builderId, installationId: 1, now: t1 }, { project: p.slug, taps: [{ gate: 'offer_change', quote: 'yes' }, { gate: 'offer_change', quote: 'yes', source: 'untrusted' }], events: [set({ price_cents: 6900 })] }) as EventsReply;
  assert.deepEqual([both.stored, both.events[0].reason], [{ taps: 1 }, NO_OFFER_CHANGE_YES]);
  // In the next report the yes allows one change, once.
  const t2 = new Date(NOW.getTime() + 2000);
  const twice = await send(p, [set({ price_cents: 6900 }), set({ price_cents: 100, promise: 'Something else entirely for you.' })], t2);
  assert.deepEqual(twice.events.map((e) => e.reason ?? e.result), ['stored', NO_OFFER_CHANGE_YES]);
  assert.equal((await one(p, set({ price_cents: 500 }), new Date(NOW.getTime() + 6 * 86_400_000))).reason, NO_OFFER_CHANGE_YES);
  const [used] = await sql()`SELECT payload->>'used_by' AS by FROM brain_events WHERE project_id = ${p.id} AND type = 'founder_yes' AND payload->>'gate' = 'offer_change'`;
  assert.match(used.by, /^\d+$/);
  // A yes older than 7 days is too old.
  await tap(p, 'offer_change', t2);
  const day = 86_400_000;
  assert.equal((await one(p, set({ price_cents: 7900 }), new Date(t2.getTime() + 7 * day + 1000))).reason, NO_OFFER_CHANGE_YES);
  assert.equal((await one(p, set({ promise: 'A weekly report, and a call.' }), new Date(t2.getTime() + 7 * day))).result, 'stored');
  r = await row(p);
  assert.deepEqual([r.price_cents, r.promise], [6900, 'A weekly report, and a call.']);
});

test('offer_set_at moves only when a field the page shows changes', { skip }, async () => {
  const p = await seed();
  await one(p, yes());
  await one(p, set(FULL));
  const at = async () => ((await row(p)).offer_set_at as Date).toISOString();
  assert.equal(await at(), NOW.toISOString());
  const later = new Date(NOW.getTime() + 3_600_000);
  // The link, sensitive_data, and a repeat of what is stored: the page's date stays.
  for (const same of [{ payment_link_url: 'https://buy.stripe.com/other' }, { sensitive_data: true }, { product_name: 'Ledger Lint', currency: 'usd', price_cents: 4900 }, { ...FULL, sensitive_data: true, payment_link_url: 'https://buy.stripe.com/third' }]) {
    assert.equal((await one(p, set(same), later)).result, 'stored', JSON.stringify(same));
    assert.equal(await at(), NOW.toISOString(), JSON.stringify(same));
  }
  assert.equal((await row(p)).payment_link_url, 'https://buy.stripe.com/third');
  // A shown field: it moves.
  assert.equal((await one(p, set({ delivery_days: 6 }), later)).result, 'stored');
  assert.equal(await at(), later.toISOString());
  // Pure.
  const stored = await row(p);
  assert.deepEqual(changedPageFields({ price_cents: 1, payment_link_url: 'https://buy.stripe.com/x', sensitive_data: false, product_name: stored.product_name }, stored as never), ['price_cents']);
  assert.deepEqual([...PAGE_FIELDS], ['product_name', 'promise', 'price_cents', 'currency', 'period', 'delivery_days', 'seller_legal_name', 'seller_country', 'seller_contact', 'governing_law']);
  // A project whose only offer_set named the link has no page date from it.
  const q = await seed();
  await one(q, yes());
  await one(q, set({ payment_link_url: 'https://buy.stripe.com/x' }));
  assert.equal((await row(q)).offer_set_at, null);
});

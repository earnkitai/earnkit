/**
 * Brain v1 B1: the Stripe read client (stripe-read.ts) and payment verification (money.ts), through the real
 * `report`. Stripe is never called: an injected fetch serves the hand-written fixtures in fixtures/stripe/ (JSON in
 * the shape of Stripe's charge, payment intent and checkout session objects; every id is fake and no key is stored
 * anywhere) and records each call. The key values below are made-up words, set only in the options a test passes.
 */
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from '../v5/db';
import { mcpCall, mcpListTools } from '../v5/fixtures/mcp-call';
import { isRefused } from '../v5/tool-input';
import type { CheckinRefusal } from './checkin';
import { UNTRUSTED_APPROVAL, prepare } from './guards';
import {
  ALREADY_RECORDED_PAYMENT,
  BAD_STRIPE_ID,
  DISPUTED,
  NOT_FOUND,
  NOT_SUCCEEDED,
  NO_PAYMENT_YET,
  NOT_CAPTURED,
  NOTHING_CAPTURED,
  SUBSCRIPTION_CHECKOUT,
  safeTotal,
  REFUNDED,
  STATED_NEEDS,
  STRIPE_UNREACHABLE,
  UNTRUSTED_PAYMENT,
  failureReason,
  notTagged,
  taggedFor,
  MONEY_ROWS_MAX,
  judgeCharge,
  money,
  readPayment,
  verifyPayment,
  type MoneyReply,
} from './money';
import type { Stage } from './playbook';
import { PAYMENT_TAG, newPaymentTag } from './projects';
import { PAYMENT_LOOKUPS_MAX, TOO_MANY_PAYMENTS, report, type EventResult, type ReportReply } from './report';
import * as stripeRead from './stripe-read';
import { KEY_NAME, STRIPE_ID, kindOf, readCharge, readCheckoutSession, readPaymentIntent } from './stripe-read';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
// A charge is one row across all projects, and the tests share the few fixture ids: each starts with no money rows.
beforeEach(async () => {
  tagged = FIXTURE_TAG;
  pinned = false;
  if (!skip) await sql()`DELETE FROM brain_money`;
});

const NOW = new Date('2026-12-09T12:00:00Z');
const DIR = join(process.cwd(), 'apps', 'frontend', 'lib', 'brain', 'fixtures', 'stripe');
type Fixture = { id?: string; object?: string; livemode?: boolean; error?: unknown };
const FIXTURES = new Map<string, Fixture>();
for (const f of readdirSync(DIR).filter((x) => x.endsWith('.json'))) {
  const body = JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Fixture;
  if (body.id) FIXTURES.set(body.id, body);
}
const MISSING = readFileSync(join(DIR, 'error-404.json'), 'utf8');
const BAD_KEY = readFileSync(join(DIR, 'error-401.json'), 'utf8');

/** Made-up words, not keys: they exist only to be searched for in everything the brain says. */
const TEST_KEY = 'fixture-test-mode-key-value-7f3a';
const LIVE_KEY = 'fixture-live-mode-key-value-9c1d';
const ENV = { STRIPE_SECRET_KEY: TEST_KEY, STRIPE_LIVE_SECRET_KEY: LIVE_KEY };
const KEYS = { test: 'STRIPE_SECRET_KEY', live: 'STRIPE_LIVE_SECRET_KEY' };
const CH_TEST = 'ch_FAKE_test_paid_0001';
const PI_TEST = 'pi_FAKE_test_paid_0001';
const CS_TEST = 'cs_test_FAKE_paid_0001';
const CH_LIVE = 'ch_FAKE_live_paid_0001';
const PI_LIVE = 'pi_FAKE_live_paid_0001';
const CS_LIVE = 'cs_live_FAKE_paid_0001';
/** The tag charge-live-other-project.json carries: another project's. */
const OTHER_TAG = 'ek_00000000000000ff';

/**
 * B1 fix: every fixture but the untagged and other-project ones carries metadata earnkit_project "fixture-project".
 * The stand-in serves that tag as `tagged`: the payment tag of the project the last report was for (see `rep`), so
 * each test's own project is the one the fixtures are tagged for. `pinTag` holds it on one tag instead.
 */
const FIXTURE_TAG = 'fixture-project';
let tagged = FIXTURE_TAG;
let pinned = false;
const pinTag = (tag: string) => {
  tagged = tag;
  pinned = true;
};
type Call = { url: string; method: string; auth: string | null };
/**
 * A stand-in for Stripe: serves a fixture by the id in the URL, to the key of its own mode only (the test key sees
 * test objects, the live key live ones, as at Stripe), and records every call.
 */
function fakeStripe(over: { respond?: (url: string) => Response | Promise<Response> | undefined } = {}): { calls: Call[]; options: stripeRead.ReadOptions } {
  const calls: Call[] = [];
  const fetchFake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get('authorization');
    calls.push({ url, method: init?.method ?? 'GET', auth });
    const custom = await over.respond?.(url);
    if (custom) return custom;
    const live = auth === `Bearer ${LIVE_KEY}`;
    if (!live && auth !== `Bearer ${TEST_KEY}`) return new Response(BAD_KEY, { status: 401 });
    const body = FIXTURES.get(url.split('/').at(-1)!);
    if (!body || body.livemode !== live) return new Response(MISSING, { status: 404 });
    return new Response(JSON.stringify(body).replaceAll(`"${FIXTURE_TAG}"`, JSON.stringify(tagged)), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, options: { fetch: fetchFake, env: ENV } };
}

let n = 0;
type Seeded = { builderId: number; id: string; slug: string; tag: string };
async function seed(stage: Stage = 'sell', builderId?: number): Promise<Seeded> {
  n++;
  const [b] = builderId === undefined ? await sql()`INSERT INTO builders (github_id, login) VALUES (${940000 + n}, ${'brain-money-' + n}) RETURNING id` : [{ id: builderId }];
  const slug = `money-${stage}-${n}`;
  const [p] = await sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at) VALUES (${b.id}, ${slug}, ${newPaymentTag()}, ${stage}, ${new Date(NOW.getTime() - 86_400_000)}) RETURNING id, payment_tag`;
  return { builderId: b.id as number, id: p.id as string, slug, tag: p.payment_tag as string };
}
type Stripe = { calls: Call[]; options: stripeRead.ReadOptions };
async function rep(p: Seeded, events: Record<string, unknown>[], stripe: Stripe, more: Record<string, unknown> = {}): Promise<ReportReply> {
  if (!pinned) tagged = p.tag;
  const r = await report({ builderId: p.builderId, installationId: 1, now: NOW, stripe: stripe.options }, { role: 'cfo', project: p.slug, outcome: 'done', events, ...more });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
}
const paid = (payload: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ type: 'payment_reported', payload, ...more });
const one = async (p: Seeded, payload: Record<string, unknown>, stripe: Stripe): Promise<EventResult> => (await rep(p, [paid(payload)], stripe)).events[0];
type Money = { id: string; stripe_object_id: string | null; kind: string; amount: string; currency: string; livemode: boolean | null; status: string; counts_as_proof: boolean; created_at: Date };
const moneyOf = (p: Seeded) => sql()<Money[]>`SELECT id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof, created_at FROM brain_money WHERE project_id = ${p.id} ORDER BY id`;
const eventsOf = (p: Seeded) => sql()<{ id: string; payload: Record<string, unknown>; source: string; state: string }[]>`SELECT id, payload, source, state FROM brain_events WHERE project_id = ${p.id} AND type = 'payment_reported' ORDER BY id`;
const rowCount = async (p: Seeded) => (await moneyOf(p)).length + (await eventsOf(p)).length;

test('payment reported twice with the same stripe id creates one verified_test row', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const first = await one(p, { stripe_id: CH_TEST }, stripe);
  assert.deepEqual(first, {
    index: 0,
    type: 'payment_reported',
    result: 'stored',
    duplicate: false,
    event_id: first.event_id,
    money: { status: 'verified_test', amount: 4900, currency: 'usd', livemode: false, counts_as_proof: false },
  });
  const again = await one(p, { stripe_id: CH_TEST }, stripe);
  assert.deepEqual(again, { index: 0, type: 'payment_reported', result: 'duplicate', duplicate: true, reason: ALREADY_RECORDED_PAYMENT, money: first.money });
  // Twice in one report too.
  const both = await rep(p, [paid({ stripe_id: CH_TEST }), paid({ stripe_id: CH_TEST })], stripe);
  assert.deepEqual(both.events.map((e) => e.result), ['duplicate', 'duplicate']);
  const rows = await moneyOf(p);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    [rows[0].stripe_object_id, rows[0].kind, rows[0].amount, rows[0].currency, rows[0].livemode, rows[0].status, rows[0].counts_as_proof, rows[0].created_at.toISOString()],
    [CH_TEST, 'payment', '4900', 'usd', false, 'verified_test', false, NOW.toISOString()],
  );
  // One event for the one payment; it says what was recorded.
  const events = await eventsOf(p);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].payload, { stripe_id: CH_TEST, money_id: String(rows[0].id), status: 'verified_test', amount: 4900, currency: 'usd', livemode: false, counts_as_proof: false });
  // The test key was tried first and found it: the live key was never sent.
  assert.ok(stripe.calls.length > 0 && stripe.calls.every((c) => c.auth === `Bearer ${TEST_KEY}` && c.method === 'GET'));
  // The event's own idempotency key works as for any event.
  const q = await seed();
  const keyed = await rep(q, [paid({ stripe_id: CH_LIVE }, { idempotency_key: 'pay-1' }), paid({ stripe_id: CH_LIVE }, { idempotency_key: 'pay-1' })], stripe);
  assert.deepEqual(keyed.events.map((e) => e.result), ['stored', 'duplicate']);
  assert.equal((await moneyOf(q)).length, 1);
});

test('live-mode charge fixture creates a verified row', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const r = await one(p, { stripe_id: CH_LIVE }, stripe);
  assert.equal(r.result, 'stored');
  // The fixture's currency is upper-case: stored lower-case.
  assert.deepEqual(r.money, { status: 'verified', amount: 12900, currency: 'eur', livemode: true, counts_as_proof: true });
  const [row] = await moneyOf(p);
  assert.deepEqual([row.stripe_object_id, row.status, row.livemode, row.counts_as_proof, row.amount, row.currency], [CH_LIVE, 'verified', true, true, '12900', 'eur']);
  // Test key first (not found there), then the live key.
  assert.deepEqual(stripe.calls.map((c) => [c.url, c.auth]), [
    [`https://api.stripe.com/v1/charges/${CH_LIVE}`, `Bearer ${TEST_KEY}`],
    [`https://api.stripe.com/v1/charges/${CH_LIVE}`, `Bearer ${LIVE_KEY}`],
  ]);
  // Phase B fix round: a live charge that captured nothing is no payment.
  const zero = await one(p, { stripe_id: 'ch_FAKE_live_zero_0001' }, stripe);
  assert.deepEqual(zero, { index: 0, type: 'payment_reported', result: 'rejected', reason: NOTHING_CAPTURED });
  assert.equal((await moneyOf(p)).length, 1);
});

test('unknown or unpaid stripe id is rejected', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  for (const [stripe_id, reason] of [
    ['ch_FAKE_missing_0001', NOT_FOUND],
    ['pi_FAKE_missing_0001', NOT_FOUND],
    ['cs_test_FAKE_missing_0001', NOT_FOUND],
    ['ch_FAKE_test_unpaid_0001', NOT_SUCCEEDED],
    ['pi_FAKE_test_unpaid_0002', NOT_SUCCEEDED],
    ['cs_test_FAKE_open_0001', NO_PAYMENT_YET],
  ] as const) {
    const r = await one(p, { stripe_id, amount: 4900, currency: 'usd' }, stripe);
    assert.deepEqual(r, { index: 0, type: 'payment_reported', result: 'rejected', reason }, stripe_id);
  }
  assert.equal(await rowCount(p), 0);
  // An unknown id was looked for with both keys.
  assert.deepEqual(stripe.calls.slice(0, 2).map((c) => c.auth), [`Bearer ${TEST_KEY}`, `Bearer ${LIVE_KEY}`]);
});

test('a refunded and a disputed fixture are rejected', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  assert.deepEqual(await one(p, { stripe_id: 'ch_FAKE_live_refunded_0001' }, stripe), { index: 0, type: 'payment_reported', result: 'rejected', reason: REFUNDED });
  assert.deepEqual(await one(p, { stripe_id: 'ch_FAKE_live_partrefund_0001' }, stripe), { index: 0, type: 'payment_reported', result: 'rejected', reason: REFUNDED });
  assert.deepEqual(await one(p, { stripe_id: 'ch_FAKE_live_disputed_0001' }, stripe), { index: 0, type: 'payment_reported', result: 'rejected', reason: DISPUTED });
  assert.equal(await rowCount(p), 0);
  // Pure: each way a charge is not a payment that counts.
  const ok = { id: 'ch_FAKE_x_000001', paid: true, status: 'succeeded', refunded: false, amount: 100, captured: true, amount_captured: 100, amount_refunded: 0, currency: 'usd', livemode: true, disputed: false, payment_intent: null, project_tag: null };
  assert.deepEqual(judgeCharge(ok), { ok: true, charge_id: ok.id, status: 'verified', amount: 100, currency: 'usd', livemode: true, counts_as_proof: true });
  assert.deepEqual(judgeCharge({ ...ok, livemode: false }), { ok: true, charge_id: ok.id, status: 'verified_test', amount: 100, currency: 'usd', livemode: false, counts_as_proof: false });
  for (const [over, reason] of [[{ paid: false }, NOT_SUCCEEDED], [{ status: 'pending' }, NOT_SUCCEEDED], [{ refunded: true }, REFUNDED], [{ amount_refunded: 1 }, REFUNDED], [{ disputed: true }, DISPUTED], [{ currency: 'dollars' }, STRIPE_UNREACHABLE], [{ captured: false }, NOT_CAPTURED], [{ captured: false, amount_captured: 0 }, NOT_CAPTURED], [{ amount_captured: 0 }, NOTHING_CAPTURED]] as const)
    assert.deepEqual(judgeCharge({ ...ok, ...over }), { ok: false, reason }, JSON.stringify(over));
});

test('a payment intent and its charge reported separately give one row', { skip }, async () => {
  for (const order of [[PI_TEST, CH_TEST], [CH_TEST, PI_TEST]]) {
    const p = await seed();
    const stripe = fakeStripe();
    const first = await one(p, { stripe_id: order[0] }, stripe);
    const second = await one(p, { stripe_id: order[1] }, stripe);
    assert.deepEqual([first.result, second.result, second.duplicate], ['stored', 'duplicate', true], order.join(' then '));
    const rows = await moneyOf(p);
    assert.deepEqual(rows.map((r) => [r.stripe_object_id, r.status]), [[CH_TEST, 'verified_test']], order.join(' then '));
    assert.equal((await eventsOf(p)).length, 1);
    await sql()`DELETE FROM brain_money`;
  }
  // The payment intent is read, then its latest charge, with the same key.
  const stripe = fakeStripe();
  await one(await seed(), { stripe_id: PI_LIVE }, stripe);
  assert.deepEqual(stripe.calls.map((c) => [c.url.replace('https://api.stripe.com/v1/', ''), c.auth === `Bearer ${LIVE_KEY}` ? 'live' : 'test']), [
    [`payment_intents/${PI_LIVE}`, 'test'],
    [`payment_intents/${PI_LIVE}`, 'live'],
    [`charges/${CH_LIVE}`, 'live'],
  ]);
});

test('a checkout session id resolves to its charge', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const r = await one(p, { stripe_id: CS_TEST }, stripe);
  assert.deepEqual([r.result, r.money?.status], ['stored', 'verified_test']);
  assert.equal((await moneyOf(p))[0].stripe_object_id, CH_TEST);
  // cs_test_ picks the test key directly: session, payment intent, charge, and the live key is never sent.
  assert.deepEqual(stripe.calls.map((c) => [c.url.replace('https://api.stripe.com/v1/', ''), c.auth]), [
    [`checkout/sessions/${CS_TEST}`, `Bearer ${TEST_KEY}`],
    [`payment_intents/${PI_TEST}`, `Bearer ${TEST_KEY}`],
    [`charges/${CH_TEST}`, `Bearer ${TEST_KEY}`],
  ]);
  // The session, then its payment intent, then its charge: still the one row.
  assert.equal((await one(p, { stripe_id: PI_TEST }, stripe)).result, 'duplicate');
  assert.equal((await one(p, { stripe_id: CH_TEST }, stripe)).result, 'duplicate');
  assert.equal((await moneyOf(p)).length, 1);
  // cs_live_ picks the live key directly.
  const live = fakeStripe();
  const q = await seed();
  assert.deepEqual((await one(q, { stripe_id: CS_LIVE }, live)).money, { status: 'verified', amount: 12900, currency: 'eur', livemode: true, counts_as_proof: true });
  assert.ok(live.calls.length === 3 && live.calls.every((c) => c.auth === `Bearer ${LIVE_KEY}`));
});

test('a report with no id gives stated and never counts_as_proof', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const r = await one(p, { amount: 250000, currency: ' USD ', note: 'paid by bank transfer', counts_as_proof: true, status: 'verified', livemode: true }, stripe);
  assert.equal(r.result, 'stored');
  assert.deepEqual(r.money, { status: 'stated', amount: 250000, currency: 'usd', livemode: null, counts_as_proof: false });
  const [row] = await moneyOf(p);
  assert.deepEqual([row.stripe_object_id, row.kind, row.amount, row.currency, row.livemode, row.status, row.counts_as_proof], [null, 'payment', '250000', 'usd', null, 'stated', false]);
  assert.deepEqual((await eventsOf(p))[0].payload, { amount: 250000, currency: 'usd', note: 'paid by bank transfer', money_id: String(row.id), status: 'stated', livemode: null, counts_as_proof: false });
  assert.equal(stripe.calls.length, 0);
  // Stated rows are only kept apart by the event's idempotency key.
  await one(p, { amount: 250000, currency: 'usd' }, stripe);
  assert.equal((await moneyOf(p)).length, 2);
  const keyed = await rep(p, [paid({ amount: 100, currency: 'gbp' }, { idempotency_key: 'bank-1' }), paid({ amount: 100, currency: 'gbp' }, { idempotency_key: 'bank-1' })], stripe);
  assert.deepEqual(keyed.events.map((e) => e.result), ['stored', 'duplicate']);
  assert.equal((await moneyOf(p)).length, 3);
  assert.ok((await moneyOf(p)).every((m) => m.status === 'stated' && m.counts_as_proof === false));
  // What a stated payment must say.
  for (const payload of [{}, { amount: 100 }, { currency: 'usd' }, { amount: '100', currency: 'usd' }, { amount: 1.5, currency: 'usd' }, { amount: -1, currency: 'usd' }, { amount: 1e12, currency: 'usd' }, { amount: 100, currency: 'dollars' }, { amount: 100, currency: 7 }])
    assert.deepEqual(await one(p, payload, stripe), { index: 0, type: 'payment_reported', result: 'rejected', reason: STATED_NEEDS }, JSON.stringify(payload));
  assert.match((await one(p, { amount: 100, currency: 'usd', note: 'x'.repeat(501) }, stripe)).reason!, /payload\.note is at most 500 characters/);
  assert.equal((await moneyOf(p)).length, 3);
  // Pure.
  assert.deepEqual(readPayment({ amount: 0, currency: 'EUR' }), { ok: true, claim: { amount: 0, currency: 'eur' } });
  assert.deepEqual(readPayment({ stripe_id: CH_TEST, amount: 1, currency: 'zzz', note: ' ' }), { ok: true, claim: { stripe_id: CH_TEST } });
});

test('amount and currency come from Stripe even when the bot sends different ones', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const r = await one(p, { stripe_id: CH_TEST, amount: 9_999_900, currency: 'gbp', livemode: true, status: 'verified', counts_as_proof: true }, stripe);
  assert.deepEqual(r.money, { status: 'verified_test', amount: 4900, currency: 'usd', livemode: false, counts_as_proof: false });
  const [row] = await moneyOf(p);
  assert.deepEqual([row.amount, row.currency, row.livemode, row.status, row.counts_as_proof], ['4900', 'usd', false, 'verified_test', false]);
  // Nothing of the bot's amount is kept anywhere.
  assert.equal(JSON.stringify(await eventsOf(p)).includes('9999900'), false);
});

test('a malformed id makes no fetch call', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const bad = ['ch_', 'ch_12', 'CH_FAKE_test_paid_0001', 'ch_FAKE/../../v1/refunds', 'ch_FAKE_test_paid_0001?expand[]=x', 'ch_FAKE test', 'ch_FAKE_test_paid_0001\n', 'cs_FAKE_paid_0001', 're_FAKE_refund_0001',
    'dp_FAKE_0001', `ch_${'a'.repeat(201)}`, '../charges/ch_FAKE_test_paid_0001', 'https://api.stripe.com/v1/charges/ch_FAKE_test_paid_0001', '', 7, {}, ['ch_FAKE_test_paid_0001'], true];
  for (const stripe_id of bad) {
    const r = await one(p, { stripe_id, amount: 100, currency: 'usd' }, stripe);
    assert.deepEqual(r, { index: 0, type: 'payment_reported', result: 'rejected', reason: BAD_STRIPE_ID }, JSON.stringify(stripe_id));
    assert.equal(kindOf(stripe_id), null, JSON.stringify(stripe_id));
  }
  assert.equal(stripe.calls.length, 0);
  assert.equal(await rowCount(p), 0);
  // The readers themselves refuse an id of the wrong kind or shape before any call.
  for (const read of [readCharge, readPaymentIntent, readCheckoutSession]) for (const id of ['ch_x', 'ch_FAKE/../x', 'zz_FAKE_000001']) assert.deepEqual(await read(id, KEYS.test, stripe.options), { ok: false, reason: 'bad_id' });
  assert.deepEqual(await readCharge(PI_TEST, KEYS.test, stripe.options), { ok: false, reason: 'bad_id' });
  assert.deepEqual(await readPaymentIntent(CH_TEST, KEYS.test, stripe.options), { ok: false, reason: 'bad_id' });
  assert.deepEqual(await readCheckoutSession(PI_TEST, KEYS.test, stripe.options), { ok: false, reason: 'bad_id' });
  assert.deepEqual(await verifyPayment('ch_x', KEYS, 'any-slug', stripe.options), { ok: false, reason: BAD_STRIPE_ID });
  assert.equal(stripe.calls.length, 0);
  assert.deepEqual([kindOf(CH_TEST), kindOf('py_FAKE_000001'), kindOf(PI_TEST), kindOf(CS_TEST), kindOf(CS_LIVE)], ['charge', 'charge', 'payment_intent', 'checkout_session', 'checkout_session']);
  assert.equal(String(STRIPE_ID), '/^(ch|py|pi|cs_test|cs_live)_[A-Za-z0-9_]{6,200}$/');
});

test('an unset key env var gives no_key naming only the variable', { skip }, async () => {
  const stripe = fakeStripe();
  const none = { fetch: stripe.options.fetch, env: {} };
  assert.deepEqual(await readCharge(CH_TEST, 'STRIPE_SECRET_KEY', none), { ok: false, reason: 'no_key', key_name: 'STRIPE_SECRET_KEY' });
  assert.deepEqual(await readCharge(CH_TEST, 'STRIPE_SECRET_KEY', { ...none, env: { STRIPE_SECRET_KEY: '  ' } }), { ok: false, reason: 'no_key', key_name: 'STRIPE_SECRET_KEY' });
  // A name that could be no Stripe key variable is never read from the environment, whatever it holds.
  for (const name of ['DATABASE_URL', 'stripe_secret_key', 'STRIPE_', 'PATH', 'EARNKIT_AUTH_SECRET', '']) {
    const r = await readCharge(CH_TEST, name, { fetch: stripe.options.fetch, env: { [name]: 'a-value-that-must-not-be-sent' } });
    assert.equal(r.ok === false && r.reason, 'no_key', name);
    assert.equal(JSON.stringify(r).includes('a-value-that-must-not-be-sent'), false);
  }
  assert.equal(stripe.calls.length, 0);
  assert.equal(String(KEY_NAME), '/^STRIPE_[A-Z0-9_]+$/');
  // Through report: both unset, then only the live one unset. The reason names the variable and nothing else.
  const p = await seed();
  const unset = { calls: stripe.calls, options: none } as Stripe;
  assert.equal((await one(p, { stripe_id: CH_TEST }, unset)).reason, 'the env var STRIPE_SECRET_KEY is not set; the env var STRIPE_LIVE_SECRET_KEY is not set');
  const half = { calls: stripe.calls, options: { fetch: stripe.options.fetch, env: { STRIPE_SECRET_KEY: TEST_KEY } } } as Stripe;
  assert.equal((await one(p, { stripe_id: CH_LIVE }, half)).reason, `${NOT_FOUND}; the env var STRIPE_LIVE_SECRET_KEY is not set`);
  assert.equal((await one(p, { stripe_id: CS_LIVE }, half)).reason, 'the env var STRIPE_LIVE_SECRET_KEY is not set');
  // With only the test key set, a test payment is still verified.
  assert.equal((await one(p, { stripe_id: CH_TEST }, half)).result, 'stored');
  // The names come from the project row.
  await sql()`UPDATE brain_projects SET stripe_test_key_name = 'STRIPE_USER2_TEST', stripe_live_key_name = 'STRIPE_USER2_LIVE' WHERE id = ${p.id}`;
  assert.equal((await one(p, { stripe_id: CH_LIVE }, stripe)).reason, 'the env var STRIPE_USER2_TEST is not set; the env var STRIPE_USER2_LIVE is not set');
  const theirs = { calls: stripe.calls, options: { fetch: stripe.options.fetch, env: { STRIPE_USER2_TEST: TEST_KEY, STRIPE_USER2_LIVE: LIVE_KEY } } } as Stripe;
  assert.equal((await one(p, { stripe_id: CH_LIVE }, theirs)).result, 'stored');
  // Pure: what is said when no key found it.
  assert.equal(failureReason([{ ok: false, reason: 'not_found' }, { ok: false, reason: 'not_found' }]), NOT_FOUND);
  assert.equal(failureReason([{ ok: false, reason: 'key_problem' }, { ok: false, reason: 'not_found' }]), NOT_FOUND);
  assert.equal(failureReason([{ ok: false, reason: 'key_problem' }, { ok: false, reason: 'no_key', key_name: 'STRIPE_X' }]), 'Stripe refused the key');
  assert.equal(failureReason([{ ok: false, reason: 'not_found' }, { ok: false, reason: 'unavailable' }]), STRIPE_UNREACHABLE);
});

test('the key value appears in no reply, no thrown error and no captured console output', { skip }, async () => {
  const p = await seed();
  const out: string[] = [];
  const real = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  const capture = (...a: unknown[]) => void out.push(a.map((x) => (x instanceof Error ? `${x.name} ${x.message} ${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  for (const k of Object.keys(real) as (keyof typeof real)[]) console[k] = capture;
  const said: string[] = [];
  // The key is read from the real environment by name at call time: set here, removed after.
  const saved = [process.env.STRIPE_SECRET_KEY, process.env.STRIPE_LIVE_SECRET_KEY];
  process.env.STRIPE_SECRET_KEY = TEST_KEY;
  process.env.STRIPE_LIVE_SECRET_KEY = LIVE_KEY;
  try {
    // Every kind of answer: found, not found, a refused key (whose body echoes it), a 500 carrying it, a throw carrying it, not JSON.
    const echo = `echo ${TEST_KEY} ${LIVE_KEY} Bearer`;
    const modes: ((url: string) => Response | Promise<Response> | undefined)[] = [
      () => undefined,
      () => new Response(JSON.stringify({ error: { message: `Invalid API Key provided: ${echo}` } }), { status: 401 }),
      () => new Response(JSON.stringify({ error: { message: echo } }), { status: 500 }),
      () => { throw new Error(`connect failed for Authorization: ${echo}`); },
      () => new Response(`<html>${echo}</html>`, { status: 200 }),
      () => new Response(JSON.stringify({ id: CH_TEST, object: 'charge', livemode: false, secret: echo, amount: 'x' }), { status: 200 }),
      () => new Response(JSON.stringify({ error: { message: echo } }), { status: 429 }),
    ];
    for (const respond of modes) {
      const stripe = fakeStripe({ respond });
      const withEnv = { calls: stripe.calls, options: { fetch: stripe.options.fetch } } as Stripe;
      for (const stripe_id of [CH_TEST, CH_LIVE, PI_TEST, CS_TEST, CS_LIVE, 'ch_FAKE_missing_0001', 'ch_FAKE_live_refunded_0001']) {
        try {
          said.push(JSON.stringify(await rep(p, [paid({ stripe_id })], withEnv)));
          said.push(JSON.stringify(await readCharge(CH_TEST, 'STRIPE_SECRET_KEY', withEnv.options)));
          said.push(JSON.stringify(await verifyPayment(stripe_id, KEYS, p.tag, withEnv.options)));
        } catch (err) {
          said.push(err instanceof Error ? `${err.name} ${err.message} ${err.stack}` : String(err));
        }
      }
      // The key really was sent, as the Authorization header and nowhere else.
      assert.ok(stripe.calls.some((c) => c.auth === `Bearer ${TEST_KEY}`));
      assert.ok(stripe.calls.every((c) => !c.url.includes(TEST_KEY) && !c.url.includes(LIVE_KEY)));
    }
  } finally {
    for (const k of Object.keys(real) as (keyof typeof real)[]) console[k] = real[k];
    for (const [i, name] of ['STRIPE_SECRET_KEY', 'STRIPE_LIVE_SECRET_KEY'].entries()) {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    }
  }
  const stored = JSON.stringify([await moneyOf(p), await sql()`SELECT payload FROM brain_events WHERE project_id = ${p.id}`]);
  for (const text of [...said, ...out, stored]) for (const secret of [TEST_KEY, LIVE_KEY, 'Bearer', 'Authorization', 'echo ']) assert.equal(text.includes(secret), false, text.slice(0, 300));
  // Something was said and logged: the log lines are the object type and the status, nothing more.
  assert.ok(said.length > 40 && out.length > 40);
  for (const line of out) assert.match(line, /^\[stripe\] read (charge|payment_intent|checkout_session) (\d{3}|timeout|no answer)$/);
});

test('a payment already recorded under another project is rejected without naming it', { skip }, async () => {
  const stripe = fakeStripe();
  const first = await seed();
  const other = await seed();
  const mine = await seed('sell', first.builderId);
  assert.equal((await one(first, { stripe_id: CH_LIVE }, stripe)).result, 'stored');
  // The payment is tagged for the first project: any other project, the founder's own second one too, is told it is
  // not tagged for it, in words that name only its own tag.
  pinTag(first.tag);
  for (const p of [other, mine]) {
    for (const stripe_id of [CH_LIVE, PI_LIVE, CS_LIVE]) {
      const r = await one(p, { stripe_id }, stripe);
      assert.deepEqual(r, { index: 0, type: 'payment_reported', result: 'rejected', reason: notTagged(p.tag) }, stripe_id);
      assert.equal(JSON.stringify(r).includes(first.slug) || JSON.stringify(r).includes(first.tag), false);
    }
    assert.equal(await rowCount(p), 0);
  }
  assert.equal((await moneyOf(first)).length, 1);
  // A charge row another project already holds (its tag has since been moved in Stripe): rejected, the project unnamed.
  pinned = false;
  for (const stripe_id of [CH_LIVE, PI_LIVE, CS_LIVE]) {
    const r = await one(other, { stripe_id }, stripe);
    assert.deepEqual(r, { index: 0, type: 'payment_reported', result: 'rejected', reason: ALREADY_RECORDED_PAYMENT }, stripe_id);
    assert.equal(JSON.stringify(r).includes(first.slug), false);
  }
  assert.equal(ALREADY_RECORDED_PAYMENT, 'that payment is already recorded');
  assert.equal(await rowCount(other), 0);
  // Two projects that report one charge at the same moment: one row, and neither raises.
  const a = await seed();
  const b = await seed();
  const both = await Promise.all([one(a, { stripe_id: CH_TEST }, stripe), one(b, { stripe_id: CH_TEST }, stripe)]);
  assert.deepEqual(both.map((r) => r.result).sort(), ['rejected', 'stored']);
  assert.equal((await sql()`SELECT 1 FROM brain_money WHERE stripe_object_id = ${CH_TEST} AND project_id IN (${a.id}, ${b.id})`).length, 1);
});

// ---- B1 fix: a verified payment must be tagged for the project ----

const CH_UNTAGGED = 'ch_FAKE_live_untagged_0001';
const PI_UNTAGGED = 'pi_FAKE_live_untagged_0001';
const CS_TAG_ONLY = 'cs_live_FAKE_tagonly_0001';
const CH_OTHER = 'ch_FAKE_live_other_0001';

test('an untagged succeeded charge is rejected, by its charge id and by its payment intent id', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const reason = `That payment is not tagged for this project. Add metadata earnkit_project=${p.tag} to the payment link in Stripe, then report the checkout session id.`;
  assert.equal(notTagged(p.tag), reason);
  assert.match(p.tag, PAYMENT_TAG);
  for (const stripe_id of [CH_UNTAGGED, PI_UNTAGGED]) assert.deepEqual(await one(p, { stripe_id }, stripe), { index: 0, type: 'payment_reported', result: 'rejected', reason }, stripe_id);
  assert.equal(await rowCount(p), 0);
  // The charge had no tag, so its payment intent was read for one: one extra read, and no list call.
  const paths = stripe.calls.filter((c) => c.auth === `Bearer ${LIVE_KEY}`).map((c) => c.url.replace('https://api.stripe.com/v1/', ''));
  assert.deepEqual(paths, [`charges/${CH_UNTAGGED}`, `payment_intents/${PI_UNTAGGED}`, `payment_intents/${PI_UNTAGGED}`, `charges/${CH_UNTAGGED}`]);
  assert.ok(stripe.calls.every((c) => /\/v1\/(charges|payment_intents|checkout\/sessions)\/[A-Za-z0-9_]+$/.test(c.url)));
  // A refunded payment that is not tagged says only that it is not tagged.
  pinTag('ek_1111111111111111');
  assert.equal((await one(p, { stripe_id: 'ch_FAKE_live_refunded_0001' }, stripe)).reason, reason);
});

test('a charge tagged for another project is rejected and the reply does not contain that tag or slug', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const r = await rep(p, [paid({ stripe_id: CH_OTHER })], stripe);
  assert.deepEqual(r.events, [{ index: 0, type: 'payment_reported', result: 'rejected', reason: notTagged(p.tag) }]);
  assert.equal(JSON.stringify(r).includes(OTHER_TAG), false);
  assert.equal(await rowCount(p), 0);
  assert.equal(JSON.stringify(await sql()`SELECT payload FROM brain_events WHERE project_id = ${p.id}`).includes(OTHER_TAG), false);
  // The same words as for no tag at all.
  assert.equal((await one(p, { stripe_id: CH_UNTAGGED }, stripe)).reason, r.events[0].reason);
  // The project that tag belongs to does get it.
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${948000 + ++n}, ${'brain-money-tag-' + n}) RETURNING id`;
  const [row] = await sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at) VALUES (${b.id}, 'someone-elses-project', ${OTHER_TAG}, 'sell', ${NOW}) RETURNING id`;
  const owner = { builderId: b.id as number, id: row.id as string, slug: 'someone-elses-project', tag: OTHER_TAG };
  pinTag(OTHER_TAG);
  assert.equal((await one(owner, { stripe_id: CH_OTHER }, stripe)).result, 'stored');
  // A charge's own tag wins over its payment intent's and its session's: a matching tag further out does not rescue it.
  assert.equal(taggedFor([OTHER_TAG, p.tag, p.tag], p.tag), false);
  assert.equal(taggedFor([null, OTHER_TAG, p.tag], p.tag), false);
  assert.equal(taggedFor([null, null, null], p.tag), false);
  assert.equal(taggedFor([], p.tag), false);
  assert.equal(taggedFor([null, null, p.tag], p.tag), true);
  assert.equal(taggedFor([p.tag, null, null], ` ${p.tag.toUpperCase()} `), true);
  // Phase B fix round: the tag is not the slug. A payment tagged with a project's slug is not that project's.
  assert.equal(taggedFor([p.slug, null, null], p.tag), false);
  pinTag(p.slug);
  assert.equal((await one(p, { stripe_id: CH_TEST }, stripe)).reason, notTagged(p.tag));
});

test('the tag on the checkout session alone is enough when the session id is reported', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const r = await one(p, { stripe_id: CS_TAG_ONLY }, stripe);
  assert.deepEqual([r.result, r.money], ['stored', { status: 'verified', amount: 12900, currency: 'eur', livemode: true, counts_as_proof: true }]);
  assert.equal((await moneyOf(p))[0].stripe_object_id, CH_UNTAGGED);
  // Its charge id alone still carries no tag: the bot is told to report the session, and no second row is made.
  assert.equal((await one(p, { stripe_id: CH_UNTAGGED }, stripe)).reason, notTagged(p.tag));
  assert.equal((await moneyOf(p)).length, 1);
  // The tag on the payment intent alone is enough for a charge id (payment_intent_data metadata).
  const q = await seed();
  const viaIntent = await one(q, { stripe_id: 'ch_FAKE_test_pitag_0001' }, stripe);
  assert.deepEqual([viaIntent.result, viaIntent.money?.status], ['stored', 'verified_test']);
  // The tag is read trimmed and lower-case; one that is not text is no tag.
  for (const [value, ok] of [[` ${q.tag.toUpperCase()} `, true], [q.tag + 'x', false], [q.slug, false], ['', false], [7, false], [null, false], [[q.tag], false]] as const) {
    await sql()`DELETE FROM brain_money`;
    const odd = fakeStripe({ respond: (url) => (url.endsWith(CH_TEST) ? new Response(JSON.stringify({ ...FIXTURES.get(CH_TEST), payment_intent: null, metadata: { earnkit_project: value } }), { status: 200 }) : undefined) });
    assert.equal((await one(q, { stripe_id: CH_TEST }, odd)).result, ok ? 'stored' : 'rejected', JSON.stringify(value));
  }
});

test('Stripe timing out rejects and stores nothing', { skip }, async () => {
  const p = await seed();
  // Never answers: the read gives up at its timeout (10 seconds by default; 30 ms here).
  const hung = fakeStripe({ respond: () => new Promise<Response>(() => undefined) });
  const slow = { calls: hung.calls, options: { ...hung.options, timeoutMs: 30 } } as Stripe;
  const started = Date.now();
  assert.deepEqual(await one(p, { stripe_id: CH_TEST }, slow), { index: 0, type: 'payment_reported', result: 'rejected', reason: STRIPE_UNREACHABLE });
  assert.ok(Date.now() - started < 5_000);
  assert.equal(STRIPE_UNREACHABLE, 'Stripe could not be reached; report it again later');
  assert.equal(stripeRead.TIMEOUT_MS, 10_000);
  // One try, not one per key: the other key would say nothing truer.
  assert.equal(hung.calls.length, 1);
  // A 500, a rate limit, a network error, an answer that is not JSON, and an object that is not the one asked for.
  for (const respond of [
    () => new Response('{"error":{"type":"api_error"}}', { status: 500 }),
    () => new Response('{"error":{"type":"rate_limit"}}', { status: 429 }),
    () => { throw new TypeError('fetch failed'); },
    () => new Response('<html>bad gateway</html>', { status: 200 }),
    () => new Response(JSON.stringify({ ...FIXTURES.get(CH_TEST), id: 'ch_FAKE_another_0001' }), { status: 200 }),
    () => new Response(JSON.stringify({ ...FIXTURES.get(CH_TEST), object: 'refund' }), { status: 200 }),
    () => new Response('[]', { status: 200 }),
  ]) {
    const down = fakeStripe({ respond });
    assert.deepEqual(await one(p, { stripe_id: CH_TEST }, down), { index: 0, type: 'payment_reported', result: 'rejected', reason: STRIPE_UNREACHABLE });
  }
  assert.equal(await rowCount(p), 0);
  // The rest of the report is recorded, and the same payment reported later is verified.
  const mixed = await rep(p, [{ type: 'books_done' }, paid({ stripe_id: CH_TEST })], slow);
  assert.deepEqual(mixed.events.map((e) => e.result), ['stored', 'rejected']);
  assert.equal((await one(p, { stripe_id: CH_TEST }, fakeStripe())).result, 'stored');
  // Stripe answers 401 or 403 to both keys: the key is the problem, and nothing is stored.
  const q = await seed();
  const refused = fakeStripe({ respond: () => new Response(BAD_KEY, { status: 401 }) });
  assert.equal((await one(q, { stripe_id: CH_TEST }, refused)).reason, 'Stripe refused the key');
  assert.equal(await rowCount(q), 0);
});

test('payment_reported is refused from an untrusted source, and no lookup is made for it', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const r = await rep(p, [paid({ stripe_id: CH_LIVE }, { source: 'untrusted' }), paid({ amount: 100, currency: 'usd' }, { source: 'untrusted' })], stripe);
  assert.deepEqual(r.events.map((e) => [e.result, e.reason]), [['rejected', UNTRUSTED_PAYMENT], ['rejected', UNTRUSTED_PAYMENT]]);
  assert.equal(stripe.calls.length, 0);
  assert.equal(await rowCount(p), 0);
  assert.notEqual(UNTRUSTED_PAYMENT, UNTRUSTED_APPROVAL);
  assert.deepEqual(prepare({ type: 'payment_reported', state: 'done', source: 'untrusted', payload: { stripe_id: CH_LIVE } }), { ok: false, reason: UNTRUSTED_PAYMENT });
  // No lookup either for a report whose project is not the caller's, or for a repeat of a report_key.
  const other = await seed();
  const theirs = await report({ builderId: other.builderId, installationId: 1, now: NOW, stripe: stripe.options }, { role: 'cfo', project: p.slug, outcome: 'done', events: [paid({ stripe_id: CH_LIVE })] });
  assert.equal(isRefused(theirs), true);
  assert.equal(stripe.calls.length, 0);
  const first = await rep(p, [paid({ stripe_id: CH_TEST })], stripe, { report_key: 'cfo-1' });
  const made = stripe.calls.length;
  assert.ok(made > 0);
  assert.deepEqual(await rep(p, [paid({ stripe_id: CH_TEST })], stripe, { report_key: 'cfo-1' }), { ...first, already_reported: true });
  assert.equal(stripe.calls.length, made);
  assert.equal((await moneyOf(p)).length, 1);
});

test('at most 5 lookups in one report, and the same id is looked up once', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const ids = Array.from({ length: PAYMENT_LOOKUPS_MAX + 2 }, (_, i) => `ch_FAKE_missing_${String(i).padStart(4, '0')}`);
  const r = await rep(p, [...ids.map((stripe_id) => paid({ stripe_id })), paid({ stripe_id: ids[0] })], stripe);
  assert.deepEqual(r.events.map((e) => e.reason), [...Array(PAYMENT_LOOKUPS_MAX).fill(NOT_FOUND), TOO_MANY_PAYMENTS, TOO_MANY_PAYMENTS, NOT_FOUND]);
  // Two keys tried for each of the 5 ids, and nothing for the rest.
  assert.equal(stripe.calls.length, PAYMENT_LOOKUPS_MAX * 2);
  assert.equal(PAYMENT_LOOKUPS_MAX, 5);
});

test('the Stripe client has no write: only the three reads are exported, each a GET to api.stripe.com, and without an injected fetch the test guard refuses the call', { skip }, async () => {
  const exported = Object.entries(stripeRead).filter(([, v]) => typeof v === 'function').map(([k]) => k).sort();
  assert.deepEqual(exported, ['kindOf', 'readCharge', 'readCheckoutSession', 'readPaymentIntent']);
  const source = readFileSync(join(process.cwd(), 'apps', 'frontend', 'lib', 'brain', 'stripe-read.ts'), 'utf8');
  assert.deepEqual(source.match(/method: '[A-Z]+'/g), ["method: 'GET'"]);
  assert.equal(/\b(POST|DELETE|PUT|PATCH)\b/.test(source), false);
  const stripe = fakeStripe();
  await readCharge(CH_TEST, KEYS.test, stripe.options);
  await readPaymentIntent(PI_TEST, KEYS.test, stripe.options);
  await readCheckoutSession(CS_TEST, KEYS.test, stripe.options);
  assert.deepEqual(stripe.calls.map((c) => [c.method, c.url]), [
    ['GET', `https://api.stripe.com/v1/charges/${CH_TEST}`],
    ['GET', `https://api.stripe.com/v1/payment_intents/${PI_TEST}`],
    ['GET', `https://api.stripe.com/v1/checkout/sessions/${CS_TEST}`],
  ]);
  // What a read returns is a few named fields, never Stripe's body.
  assert.deepEqual(await readCharge(CH_TEST, KEYS.test, stripe.options), {
    ok: true,
    object: { id: CH_TEST, paid: true, status: 'succeeded', refunded: false, amount: 4900, captured: true, amount_captured: 4900, amount_refunded: 0, currency: 'usd', livemode: false, disputed: false, payment_intent: PI_TEST, project_tag: FIXTURE_TAG },
  });
  assert.deepEqual(await readPaymentIntent(PI_TEST, KEYS.test, stripe.options), { ok: true, object: { id: PI_TEST, status: 'succeeded', livemode: false, latest_charge: CH_TEST, project_tag: FIXTURE_TAG } });
  assert.deepEqual(await readCheckoutSession(CS_TEST, KEYS.test, stripe.options), { ok: true, object: { id: CS_TEST, mode: 'payment', payment_status: 'paid', livemode: false, payment_intent: PI_TEST, project_tag: FIXTURE_TAG } });
  // With the default fetch the call goes to the global one, which the test guard refuses: no test reaches Stripe.
  const real = console.log;
  console.log = () => undefined;
  try {
    assert.deepEqual(await readCharge(CH_TEST, KEYS.test, { env: ENV }), { ok: false, reason: 'unavailable' });
  } finally {
    console.log = real;
  }
});

// ---- Phase B fix round ----

test('a live, correctly tagged charge that was authorised and never captured is rejected', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const r = await one(p, { stripe_id: 'ch_FAKE_live_uncaptured_0001' }, stripe);
  assert.deepEqual(r, { index: 0, type: 'payment_reported', result: 'rejected', reason: NOT_CAPTURED });
  assert.equal(NOT_CAPTURED, 'that payment was authorised but not captured');
  assert.equal(await rowCount(p), 0);
  // The fixture is what such a charge looks like at Stripe: paid, succeeded, and nothing taken.
  const read = await readCharge('ch_FAKE_live_uncaptured_0001', KEYS.live, stripe.options);
  assert.ok(read.ok);
  assert.deepEqual([read.object.paid, read.object.status, read.object.captured, read.object.amount, read.object.amount_captured, read.object.project_tag], [true, 'succeeded', false, 4900, 0, p.tag]);
  // A charge that does not say what was captured is read as nothing captured.
  const { captured: _c, amount_captured: _a, ...bare } = FIXTURES.get(CH_LIVE) as Record<string, unknown>;
  void _c;
  void _a;
  const silent = fakeStripe({ respond: (url) => (url.endsWith(CH_LIVE) ? new Response(JSON.stringify({ ...bare, payment_intent: null, metadata: { earnkit_project: p.tag } }), { status: 200 }) : undefined) });
  assert.equal((await one(p, { stripe_id: CH_LIVE }, silent)).reason, NOT_CAPTURED);
  assert.equal(await rowCount(p), 0);
});

test('a partially captured charge records the captured amount', { skip }, async () => {
  const p = await seed();
  const r = await one(p, { stripe_id: 'ch_FAKE_live_partcapture_0001', amount: 10000, currency: 'usd' }, fakeStripe());
  assert.deepEqual([r.result, r.money], ['stored', { status: 'verified', amount: 6000, currency: 'usd', livemode: true, counts_as_proof: true }]);
  const [row] = await moneyOf(p);
  assert.deepEqual([row.amount, row.status, row.counts_as_proof], ['6000', 'verified', true]);
});

test('a paid subscription checkout is rejected: v1 verifies one-time payments only', { skip }, async () => {
  const p = await seed();
  const stripe = fakeStripe();
  const r = await one(p, { stripe_id: 'cs_live_FAKE_subscription_0001' }, stripe);
  assert.deepEqual(r, { index: 0, type: 'payment_reported', result: 'rejected', reason: SUBSCRIPTION_CHECKOUT });
  assert.equal(SUBSCRIPTION_CHECKOUT, 'That is a subscription checkout. v1 verifies one-time payments only.');
  assert.equal(await rowCount(p), 0);
  // One read, the session: there is no new Stripe endpoint behind it.
  assert.deepEqual(stripe.calls.map((c) => c.url.replace('https://api.stripe.com/v1/', '')), ['checkout/sessions/cs_live_FAKE_subscription_0001']);
  // An open payment checkout still says it has no payment yet.
  assert.equal((await one(p, { stripe_id: 'cs_test_FAKE_open_0001' }, stripe)).reason, NO_PAYMENT_YET);
});

test('a Stripe outage holds a report for one request: 5 ids with a hanging fetch make exactly one request', { skip }, async () => {
  const p = await seed();
  const hung = fakeStripe({ respond: () => new Promise<Response>(() => undefined) });
  const slow = { calls: hung.calls, options: { ...hung.options, timeoutMs: 30 } } as Stripe;
  const ids = Array.from({ length: PAYMENT_LOOKUPS_MAX }, (_, i) => `ch_FAKE_outage_${String(i).padStart(4, '0')}`);
  const started = Date.now();
  const r = await rep(p, [...ids.map((stripe_id) => paid({ stripe_id })), { type: 'books_done' }], slow);
  assert.ok(Date.now() - started < 2_000);
  assert.deepEqual(r.events.map((e) => [e.result, e.reason]), [...ids.map(() => ['rejected', STRIPE_UNREACHABLE]), ['stored', undefined]]);
  assert.equal(hung.calls.length, 1);
  assert.equal(await rowCount(p), 0);
  // A 500 stops the rest the same way; an id Stripe does not have stops nothing.
  const down = fakeStripe({ respond: () => new Response('{"error":{"type":"api_error"}}', { status: 500 }) });
  await rep(p, ids.map((stripe_id) => paid({ stripe_id })), down);
  assert.equal(down.calls.length, 1);
  const up = fakeStripe();
  const found = await rep(p, [paid({ stripe_id: 'ch_FAKE_missing_0001' }), paid({ stripe_id: CH_TEST })], up);
  assert.deepEqual(found.events.map((e) => e.result), ['rejected', 'stored']);
  // verifyPayment marks the outage, and nothing else, as unavailable.
  assert.deepEqual(await verifyPayment(CH_TEST, KEYS, p.tag, slow.options), { ok: false, reason: STRIPE_UNREACHABLE, unavailable: true });
  assert.deepEqual(await verifyPayment('ch_FAKE_missing_0001', KEYS, p.tag, up.options), { ok: false, reason: NOT_FOUND });
});

test('money totals past the safe integer range come back as a string of digits', { skip }, async () => {
  const p = await seed();
  const big = '9000000000000000';
  for (let i = 0; i < 3; i++) await sql()`INSERT INTO brain_money (project_id, kind, amount, currency, status) VALUES (${p.id}, 'payment', ${big}, 'usd', 'stated')`;
  await sql()`INSERT INTO brain_money (project_id, kind, amount, currency, status) VALUES (${p.id}, 'payment', 4900, 'eur', 'stated')`;
  const r = (await money({ builderId: p.builderId, installationId: 1, now: NOW }, { project: p.slug })) as MoneyReply;
  assert.deepEqual(r.totals, [
    { status: 'stated', currency: 'eur', amount: 4900, count: 1 },
    { status: 'stated', currency: 'usd', amount: '27000000000000000', count: 3 },
  ]);
  assert.deepEqual([safeTotal('0'), safeTotal('9007199254740991'), safeTotal('9007199254740992'), safeTotal('x')], [0, 9007199254740991, '9007199254740992', 0]);
});

// ---- B2: the `money` tool ----

const ask = (builderId: number | null, args: unknown = {}) => money({ builderId, installationId: 1, now: NOW }, args);
async function list(p: Seeded, args: Record<string, unknown> = {}): Promise<MoneyReply> {
  const r = await ask(p.builderId, { project: p.slug, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as MoneyReply;
}
const addMoney = (p: Seeded, row: { id?: string | null; amount: number; currency?: string; status: string; live?: boolean | null; proof?: boolean; at?: Date }) =>
  sql()`INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof, created_at)
        VALUES (${p.id}, ${row.id ?? null}, 'payment', ${row.amount}, ${row.currency ?? 'usd'}, ${row.live ?? null}, ${row.status}, ${row.proof ?? false}, ${row.at ?? NOW})`;

test('money: the rows newest first, the totals by status and currency, and verified_payments', { skip }, async () => {
  const p = await seed();
  const empty = await list(p);
  assert.deepEqual(empty, { project: { slug: p.slug, stage: 'sell' }, rows: [], totals: [], verified_payments: 0 });
  const t = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
  await addMoney(p, { id: 'ch_FAKE_list_live_0001', amount: 4900, status: 'verified', live: true, proof: true, at: t(1) });
  await addMoney(p, { id: 'ch_FAKE_list_live_0002', amount: 12900, status: 'verified', live: true, proof: true, at: t(2) });
  await addMoney(p, { id: 'ch_FAKE_list_live_0003', amount: 0, status: 'verified', live: true, proof: false, at: t(3) });
  await addMoney(p, { id: 'ch_FAKE_list_live_0004', amount: 9900, currency: 'eur', status: 'verified', live: true, proof: true, at: t(4) });
  await addMoney(p, { id: 'ch_FAKE_list_test_0005', amount: 4900, status: 'verified_test', live: false, at: t(5) });
  await addMoney(p, { amount: 250000, status: 'stated', at: t(6) });
  await addMoney(p, { amount: 100, status: 'stated', at: t(7) });
  const r = await list(p);
  assert.deepEqual(r.project, { slug: p.slug, stage: 'sell' });
  assert.deepEqual(r.rows.map((x) => [x.status, x.amount, x.currency, x.livemode, x.counts_as_proof, x.stripe_id_last4, x.created_at, x.kind]), [
    ['stated', 100, 'usd', null, false, null, t(7).toISOString(), 'payment'],
    ['stated', 250000, 'usd', null, false, null, t(6).toISOString(), 'payment'],
    ['verified_test', 4900, 'usd', false, false, '0005', t(5).toISOString(), 'payment'],
    ['verified', 9900, 'eur', true, true, '0004', t(4).toISOString(), 'payment'],
    ['verified', 0, 'usd', true, false, '0003', t(3).toISOString(), 'payment'],
    ['verified', 12900, 'usd', true, true, '0002', t(2).toISOString(), 'payment'],
    ['verified', 4900, 'usd', true, true, '0001', t(1).toISOString(), 'payment'],
  ]);
  assert.deepEqual(Object.keys(r.rows[0]).sort(), ['amount', 'counts_as_proof', 'created_at', 'currency', 'id', 'kind', 'livemode', 'status', 'stripe_id_last4']);
  assert.deepEqual(r.totals, [
    { status: 'stated', currency: 'usd', amount: 250100, count: 2 },
    { status: 'verified', currency: 'eur', amount: 9900, count: 1 },
    { status: 'verified', currency: 'usd', amount: 17800, count: 3 },
    { status: 'verified_test', currency: 'usd', amount: 4900, count: 1 },
  ]);
  assert.equal(r.verified_payments, 3);
  assert.equal('more_rows' in r, false);
  // Only the last 4 characters of a Stripe id ever leave: the id itself is nowhere in the reply.
  assert.equal(JSON.stringify(r).includes('ch_FAKE'), false);
  // A payment recorded through report shows up the same way.
  const q = await seed();
  await one(q, { stripe_id: CH_LIVE }, fakeStripe());
  const live = await list(q);
  assert.deepEqual([live.rows.length, live.rows[0].status, live.rows[0].stripe_id_last4, live.verified_payments, live.totals], [1, 'verified', '0001', 1, [{ status: 'verified', currency: 'eur', amount: 12900, count: 1 }]]);
  // The founder's only live project needs no name.
  assert.deepEqual(((await ask(q.builderId)) as MoneyReply).project.slug, q.slug);
  assert.deepEqual(((await ask(q.builderId, null)) as MoneyReply).project.slug, q.slug);
});

test("money: another founder's project is not found and returns no rows", { skip }, async () => {
  const mine = await seed();
  const theirs = await seed();
  await addMoney(theirs, { id: 'ch_FAKE_theirs_0001', amount: 777700, status: 'verified', live: true, proof: true });
  await addMoney(mine, { amount: 100, status: 'stated' });
  const r = (await ask(mine.builderId, { project: theirs.slug })) as CheckinRefusal;
  assert.equal(isRefused(r), true);
  assert.equal(r.reason, 'not_found');
  // The same answer as for a name nobody has, and nothing of the other project in it.
  const unknown = (await ask(mine.builderId, { project: 'no-such-project' })) as CheckinRefusal;
  assert.deepEqual(r, unknown);
  assert.match(r.agent_note, /Call money with no project/);
  for (const leak of ['rows', 'totals', 'verified_payments', '777700', theirs.slug]) assert.equal(JSON.stringify(r).includes(leak), false, leak);
  // With no name: only the caller's own project, never the other founder's rows.
  const own = (await ask(mine.builderId)) as MoneyReply;
  assert.deepEqual([own.project.slug, own.rows.length, own.rows[0].amount, own.verified_payments], [mine.slug, 1, 100, 0]);
  // A second project of the same founder keeps its own rows.
  const second = await seed('sell', mine.builderId);
  assert.deepEqual((await list(second)).rows, []);
  assert.equal(((await ask(mine.builderId)) as CheckinRefusal).reason, 'which_project');
  // No founder, no project, and input that is not the tool's.
  assert.equal(((await ask(null)) as CheckinRefusal).reason, 'sign_in');
  const [lone] = await sql()`INSERT INTO builders (github_id, login) VALUES (${949000 + ++n}, ${'brain-money-lone-' + n}) RETURNING id`;
  assert.equal(((await ask(lone.id as number)) as CheckinRefusal).reason, 'no_project');
  for (const args of [{ project: 7 }, { extra: 1 }, { project: theirs.slug, builder_id: theirs.builderId }, 'x', [1]]) assert.equal(((await ask(mine.builderId, args)) as CheckinRefusal).reason, 'bad_input', JSON.stringify(args));
  for (const project of ['a\u0000', '\ud83d', "x' OR 1=1 --", '../' + theirs.slug]) assert.equal(((await ask(mine.builderId, { project })) as CheckinRefusal).reason, 'not_found', JSON.stringify(project));
});

test('money: reads only, and shows at most 200 rows with the totals of all', { skip }, async () => {
  const p = await seed();
  await sql()`
    INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof, created_at)
    SELECT ${p.id}, 'ch_FAKE_many_' || lpad(i::text, 6, '0'), 'payment', 100, 'usd', true, 'verified', true, ${NOW}::timestamptz + (i || ' seconds')::interval
    FROM generate_series(1, ${MONEY_ROWS_MAX + 5}) AS i`;
  const snapshot = async () => (await sql()`
    SELECT (SELECT count(*)::int FROM brain_money) AS money, (SELECT count(*)::int FROM brain_events) AS events, (SELECT count(*)::int FROM brain_runs) AS runs,
      (SELECT md5(string_agg(p::text, ',' ORDER BY id)) FROM brain_projects p) AS projects`)[0];
  const before = await snapshot();
  const r = await list(p);
  assert.equal(r.rows.length, 200);
  assert.equal(MONEY_ROWS_MAX, 200);
  assert.equal(r.rows[0].stripe_id_last4, '0205');
  assert.equal(r.more_rows, 5);
  assert.deepEqual(r.totals, [{ status: 'verified', currency: 'usd', amount: 20500, count: 205 }]);
  assert.equal(r.verified_payments, 205);
  assert.deepEqual(await snapshot(), before);
});

test('money: absent with the flag off; registered and callable with the flag on', { skip }, async () => {
  const saved = process.env.EARNKIT_FLAGS;
  const p = await seed();
  await addMoney(p, { id: 'ch_FAKE_mcp_live_0009', amount: 4900, status: 'verified', live: true, proof: true });
  const [inst] = await sql()`INSERT INTO installations (token_hash, builder_id) VALUES (${'brain-money-mcp-' + Math.random()}, ${p.builderId}) RETURNING id`;
  const c = { installationId: inst.id as number, builderId: p.builderId, now: NOW, gh: (async () => new Response('', { status: 404 })) as typeof fetch };
  try {
    process.env.EARNKIT_FLAGS = '';
    assert.deepEqual((await mcpListTools(c)).map((t) => t.name), ['find', 'track', 'record', 'screen']);
    const off = await mcpCall(c, 'money', { project: p.slug });
    const unknown = await mcpCall(c, 'no-such-tool', {});
    assert.deepEqual([off.isError, off.text], [true, unknown.text.replaceAll('no-such-tool', 'money')]);
    assert.equal(off.text.includes('4900'), false);
    process.env.EARNKIT_FLAGS = 'brain';
    const tool = (await mcpListTools(c)).find((t) => t.name === 'money')!;
    assert.deepEqual([tool.title, tool.annotations?.readOnlyHint], ['Money this project has earned', true]);
    const on = await mcpCall(c, 'money', { project: p.slug });
    assert.equal(on.isError, false, on.text);
    const reply = on.reply as unknown as MoneyReply;
    assert.deepEqual([reply.project.slug, reply.rows.length, reply.rows[0].stripe_id_last4, reply.verified_payments], [p.slug, 1, '0009', 1]);
    // No arguments at all, and with reply_fields on too: the reply is the tool's own JSON.
    assert.equal((await mcpCall(c, 'money', {})).isError, false);
    process.env.EARNKIT_FLAGS = 'brain,reply_fields';
    const plain = (await mcpCall(c, 'money', {})).reply!;
    assert.equal('status' in plain || 'state' in plain, false);
    // A refusal is isError true with its own JSON.
    const refusedCall = await mcpCall(c, 'money', { project: 'no-such-project' });
    assert.deepEqual([refusedCall.isError, refusedCall.reply!.reason], [true, 'not_found']);
  } finally {
    if (saved === undefined) delete process.env.EARNKIT_FLAGS;
    else process.env.EARNKIT_FLAGS = saved;
  }
});

test("second review: nothing is said about another project's session or intent: the tag is checked before its state", { skip }, async () => {
  const p = await seed();
  const words = notTagged(p.tag);
  for (const tag of [OTHER_TAG, null]) {
    // The fixtures are served tagged for another project, or with no tag at all.
    const stripe = fakeStripe({
      respond: (url) => {
        const body = FIXTURES.get(url.split('/').at(-1)!) as (Fixture & { metadata?: Record<string, string> }) | undefined;
        if (!body) return undefined;
        return new Response(JSON.stringify({ ...body, metadata: tag === null ? {} : { earnkit_project: tag } }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    for (const stripe_id of ['cs_live_FAKE_subscription_0001', 'cs_test_FAKE_open_0001', 'pi_FAKE_test_unpaid_0002']) {
      const r = await one(p, { stripe_id }, stripe);
      assert.deepEqual(r, { index: 0, type: 'payment_reported', result: 'rejected', reason: words }, `${stripe_id} ${tag}`);
      for (const said of [SUBSCRIPTION_CHECKOUT, NO_PAYMENT_YET, NOT_SUCCEEDED, 'subscription', 'no payment yet', 'not succeeded']) assert.equal(JSON.stringify(r).includes(said), false, `${stripe_id}: ${said}`);
    }
  }
  assert.equal(await rowCount(p), 0);
  // The project's own: its state is said, as before.
  const own = fakeStripe();
  assert.equal((await one(p, { stripe_id: 'cs_live_FAKE_subscription_0001' }, own)).reason, SUBSCRIPTION_CHECKOUT);
  assert.equal((await one(p, { stripe_id: 'cs_test_FAKE_open_0001' }, own)).reason, NO_PAYMENT_YET);
  assert.equal((await one(p, { stripe_id: 'pi_FAKE_test_unpaid_0002' }, own)).reason, NOT_SUCCEEDED);
});

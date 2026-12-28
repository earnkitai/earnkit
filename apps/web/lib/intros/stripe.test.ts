import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { fake, fakeStripeOn } from './fake-stripe'
import { getStripe } from './pay'
import { refused, returnUrls, StripeError, stripeKey, stripeOver } from './stripe'

const KEY = 'sk_test_abc123'
const NEW = { code: 'abcdefghij', email: 'f+1@example.com', cents: 40_000 }
const PI = { id: 'pi_1', metadata: { intro: NEW.code }, latest_charge: { id: 'ch_1', amount_refunded: 0, disputed: false, payment_method_details: { card: { fingerprint: 'fp_1' } } } }
const SESSION = {
  id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1', status: 'open', expires_at: 1_800_000_000, payment_status: 'unpaid', mode: 'payment',
  amount_total: 40_000, currency: 'usd', metadata: { intro: NEW.code }, payment_intent: null as unknown,
}
const PAID = { ...SESSION, url: null, status: 'complete', payment_status: 'paid', payment_intent: PI }

type Sent = { url: string; init: RequestInit; form: URLSearchParams }
function over(answer: unknown, status = 200) {
  const sent: Sent[] = []
  const stripe = stripeOver(KEY, (async (url: string, init: RequestInit) => {
    sent.push({ url, init, form: new URLSearchParams(init.method === 'GET' ? url.split('?')[1] : String(init.body)) })
    if (answer instanceof Error) throw answer
    return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer), { status })
  }) as typeof fetch)
  return { stripe, sent }
}
const env = { ...process.env }
afterEach(() => {
  for (const k of ['NODE_ENV', 'KIT_STRIPE_KEY', 'KIT_FAKE_STRIPE', 'KIT_SITE_URL']) {
    if (env[k] === undefined) delete process.env[k]
    else process.env[k as 'KIT_SITE_URL'] = env[k]
  }
})

test('a page asks for one card payment in dollars, and says which intro it is for', async () => {
  process.env.KIT_SITE_URL = 'https://site.example'
  const { stripe, sent } = over(SESSION)
  const page = await stripe.createPage(NEW, 'key-1')
  assert.deepEqual([page.id, page.url, page.status, page.paid, page.intro, page.expiresAt.getTime()], ['cs_1', SESSION.url, 'open', false, NEW.code, 1_800_000_000_000])
  const [{ url, init, form }] = sent
  assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions')
  assert.deepEqual(init.headers, { Authorization: `Bearer ${KEY}`, 'Stripe-Version': '2026-12-16.endive', 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': 'key-1' })
  assert.equal(init.redirect, 'error')
  assert.ok(init.signal)
  // All of it, so nothing about the person the founder will meet can slip in.
  assert.deepEqual(Object.fromEntries(form), {
    mode: 'payment', 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': '40000',
    'line_items[0][price_data][product_data][name]': 'EarnKit intro',
    'line_items[0][price_data][product_data][description]': "All of it back if they're not the right person, or if you don't meet.",
    'allowed_payment_method_types[0]': 'card', 'wallet_options[link][display]': 'never', 'adaptive_pricing[enabled]': 'false', customer_email: NEW.email,
    'metadata[intro]': NEW.code, 'payment_intent_data[metadata][intro]': NEW.code, 'payment_intent_data[statement_descriptor_suffix]': 'EARNKIT',
    success_url: `https://site.example/i/${NEW.code}?paid=1`, cancel_url: `https://site.example/i/${NEW.code}`, 'expand[0]': 'payment_intent.latest_charge',
  })
})

test('a paid page says which payment, how much and which card', async () => {
  const { stripe, sent } = over(PAID)
  const page = await stripe.readPage('cs_1')
  assert.deepEqual([page.paid, page.amount, page.currency, page.paymentId, page.card, page.undone, page.intro], [true, 40_000, 'usd', 'pi_1', 'fp_1', false, NEW.code])
  assert.equal(sent[0].url, 'https://api.stripe.com/v1/checkout/sessions/cs_1?expand%5B0%5D=payment_intent.latest_charge')
  assert.equal(sent[0].init.body, undefined)
  const charge = (c: object) => over({ ...PAID, payment_intent: { ...PI, latest_charge: { ...PI.latest_charge, ...c } } }).stripe.readPage('cs_1')
  assert.equal((await charge({ amount_refunded: 1 })).undone, true)
  assert.equal((await charge({ disputed: true })).undone, true)
  assert.equal((await charge({ payment_method_details: null })).card, null)
})

test('a page names an intro only when page and payment agree, and it is a one-off payment', async () => {
  for (const s of [{ ...PAID, metadata: {} }, { ...PAID, payment_intent: { ...PI, metadata: { intro: 'other' } } }, { ...PAID, payment_intent: { ...PI, metadata: {} } }, { ...PAID, mode: 'subscription' }, { ...PAID, mode: 'setup', payment_intent: null }])
    assert.equal((await over(s).stripe.readPage('cs_1')).intro, null)
})

test('half an answer is no answer', async () => {
  for (const s of [{}, { ...PAID, payment_intent: 'pi_1' }, { ...PAID, payment_intent: null }, { ...PAID, payment_intent: { ...PI, latest_charge: 'ch_1' } }, { ...SESSION, status: null }, 'not json'])
    await assert.rejects(over(s).stripe.readPage('cs_1'), (e) => e instanceof StripeError && e.status === 0)
  await assert.rejects(over({}).stripe.refundsOf('pi_1'), (e) => e instanceof StripeError && e.status === 0)
})

test('expiring and refunding', async () => {
  const gone = over({ ...SESSION, status: 'expired', url: null })
  assert.equal((await gone.stripe.expirePage('cs_1')).status, 'expired')
  assert.equal(gone.sent[0].url, 'https://api.stripe.com/v1/checkout/sessions/cs_1/expire')
  const back = over({ id: 're_1', status: 'pending', amount: 40_000, pending_reason: 'insufficient_funds' })
  assert.deepEqual(await back.stripe.refund('pi_1', 'k'), { id: 're_1', status: 'pending', amount: 40_000, short: true, disputed: false })
  assert.deepEqual([Object.fromEntries(back.sent[0].form), (back.sent[0].init.headers as Record<string, string>)['Idempotency-Key']], [{ payment_intent: 'pi_1' }, 'k'], 'no amount: whatever is left')
  const list = over({ data: [{ id: 're_1', status: 'succeeded', amount: 1 }] })
  assert.deepEqual(await list.stripe.refundsOf('pi_1'), [{ id: 're_1', status: 'succeeded', amount: 1, short: false, disputed: false }])
  assert.equal(list.sent[0].url, 'https://api.stripe.com/v1/refunds?payment_intent=pi_1&limit=100')
  const failed = over({ data: [{ id: 're_1', status: 'failed', amount: 1, failure_reason: 'charge_for_pending_refund_disputed' }] })
  assert.equal((await failed.stripe.refundsOf('pi_1'))[0].disputed, true)
  const disputes = over({ data: [{ id: 'dp_1', status: 'lost', amount: 40_000, reason: 'general' }] })
  assert.deepEqual(await disputes.stripe.disputesOf('pi_1'), [{ status: 'lost', amount: 40_000 }])
  assert.equal(disputes.sent[0].url, 'https://api.stripe.com/v1/disputes?payment_intent=pi_1&limit=100')
})

test('an error says how it failed and nothing else', async () => {
  const secret = `${KEY} f+1@example.com`
  const fails = async (answer: unknown, status?: number) => {
    const e = await over(answer, status).stripe.createPage(NEW, 'k').then(() => null, (x) => x)
    assert.ok(e instanceof StripeError)
    assert.ok(!JSON.stringify([e.message, e.stack, e]).includes(KEY) && !e.message.includes('@') && e.cause === undefined)
    return [e.status, e.code, refused(e)]
  }
  assert.deepEqual(await fails(new Error(secret)), [0, null, false])
  assert.deepEqual(await fails({ error: { message: secret, code: 'charge_disputed', type: 'invalid_request_error' } }, 400), [400, 'charge_disputed', true])
  assert.deepEqual(await fails({ error: { message: secret, type: 'idempotency_error' } }, 400), [400, 'idempotency_error', true])
  assert.deepEqual(await fails({ error: { code: secret } }, 401), [401, null, true])
  assert.deepEqual(await fails('<html>', 502), [502, null, false])
  assert.deepEqual(await fails({}, 409), [409, null, false])
  assert.deepEqual(await fails({}, 429), [429, null, false])
})

test('live keys only in production, test keys only outside it, and none means payments are off', () => {
  const logs: string[] = []
  const was = console.error
  console.error = (m: string) => void logs.push(m)
  try {
    for (const [NODE_ENV, key, ok] of [
      ['production', 'sk_live_abc1', true], ['production', 'rk_live_abc1', true], ['production', 'sk_test_abc1', false], ['production', 'pk_live_abc1', false], ['production', 'x sk_live_abc1', false],
      ['development', 'sk_test_abc1', true], ['test', ' rk_test_abc1 ', true], [undefined, 'sk_live_abc1', false], ['development', 'rk_live_abc1', false],
    ] as const) assert.equal(stripeKey({ NODE_ENV, KIT_STRIPE_KEY: key }), ok ? key.trim() : null, `${NODE_ENV} ${key}`)
    assert.equal(logs.length, 5)
    assert.ok(!logs.join().includes('abc1'), 'never the key')
    assert.equal(stripeKey({}), null)
    assert.equal(stripeKey({ KIT_STRIPE_KEY: '  ' }), null)
    assert.equal(logs.length, 5)
  } finally {
    console.error = was
  }
})

test('the fake cannot be turned on in production', () => {
  process.env.KIT_FAKE_STRIPE = '1'
  delete process.env.KIT_STRIPE_KEY
  assert.equal(fakeStripeOn(), true)
  assert.ok(getStripe())
  ;(process.env as Record<string, string>).NODE_ENV = 'production'
  assert.equal(fakeStripeOn(), false)
  assert.equal(getStripe(), null)
})

test('the fake keeps to the rules of the real one', async () => {
  process.env.KIT_FAKE_STRIPE = '1'
  fake.reset()
  const s = getStripe()!
  const status = (n: number, code?: string) => (e: unknown) => e instanceof StripeError && e.status === n && (code === undefined || e.code === code)
  const page = await s.createPage(NEW, 'k')
  assert.equal((await s.createPage(NEW, 'k')).id, page.id)
  await assert.rejects(s.createPage({ ...NEW, email: 'new@example.com' }, 'k'), status(400, 'idempotency_error'))
  const both = await Promise.allSettled([s.createPage(NEW, 'k2'), s.createPage(NEW, 'k2')])
  assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'rejected'])
  assert.ok(page.url!.startsWith(returnUrls(NEW.code).cancel))
  await assert.rejects(s.readPage('cs_none'), status(404))
  assert.equal(fake.pay(page.id), true)
  assert.equal(fake.pay(page.id), false)
  await assert.rejects(s.expirePage(page.id), status(400))
  const { paymentId } = await s.readPage(page.id)
  assert.equal((await s.refund(paymentId!, 'r')).id, (await s.refund(paymentId!, 'r')).id)
  await assert.rejects(s.refund(paymentId!, 'r2'), status(400, 'charge_already_refunded'))
  assert.equal((await s.readPage(page.id)).undone, true)
  fake.reset()
})

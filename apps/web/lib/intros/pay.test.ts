import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import type { Asker } from './base'
import { fake, noAnswer } from './fake-stripe'
import { approveRefund, askRefund, expireDue, markPaid, MOVED_ON, NOT_FOUND, pass, TOO_LATE, UNREACHABLE, type Moved } from './intro'
import { CHECKING, confirmPayment, doRefund, getStripe, NO_PAGE, PAYMENTS_OFF, SENT_BACK, settleOpen, startPayment } from './pay'
import { StripeError } from './stripe'
import { dueEmails, later, linkTo, OWNER, seedIntro, seedNeeder, seedPerson, stop } from './test-people'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
process.env.KIT_OWNER_X_IDS = OWNER
process.env.KIT_FAKE_STRIPE = '1'
const [FOUNDER, PERSON, OTHER, BOSS]: Asker[] = [{ xUserId: 'x-f' }, { xUserId: 'x-p' }, { xUserId: 'x-else' }, { xUserId: OWNER }]
const ENDED = ['expired', 'passed', 'dropped', 'no']

let f = 0
let p = 0
let code = ''
const quiet = console.error
beforeEach(async () => {
  if (db.skip) return
  await migrate()
  await fresh()
})
async function fresh(state = 'yes') {
  await resetKitForTests()
  fake.reset()
  fake.state.now = () => NOW
  console.error = () => {}
  f = await seedPerson({ x: 'x-f', email: 'f@example.com' })
  p = await seedNeeder({ x: 'x-p', email: 'p@example.com' })
  code = await seedIntro(f, p, state, NOW)
}
after(async () => {
  console.error = quiet
  if (!db.skip) await resetKitForTests()
  await sql.end()
})

const row = async (c = code) => (await sql`select * from intros where code = ${c}`)[0]
const returns = async () => (await sql`select why, cents, refund_id is not null as done from intro_returns order by created_at, payment_id`).map((r) => ({ ...r }))
const said = (r: object): string => ('error' in r ? String(r.error) : 'url' in r ? 'url' : `moved to ${(r as { state: string }).state}`)
const calls = (op: string) => fake.state.calls.filter((c) => c === op).length
const pages = () => [...fake.state.pages.values()]
/** Everything Stripe holds of ours: paid less what went back. */
const kept = () => pages().reduce((n, x) => n + (x.paid ? x.amount! : 0), 0) - [...fake.state.refunds.values()].flat().filter((r) => r.status === 'succeeded').reduce((n, r) => n + r.amount, 0)
/** The founder opens the page. Its id. */
async function open(c = code, now = NOW): Promise<string> {
  const r = await startPayment(c, FOUNDER, now)
  assert.equal(said(r), 'url')
  const id = (await row(c)).checkout_id
  assert.ok((r as { url: string }).url.endsWith(id))
  return id
}
/** The next call of this kind goes wrong, once. */
function failNext(op: string, when: 'before' | 'after', error: () => Error = noAnswer) {
  let done = false
  fake.state.on = (o, w) => {
    if (done || o !== op || w !== when) return
    done = true
    throw error()
  }
}
/** Something happens between Stripe's answer and what we do with it, once. */
function meanwhile(op: string, run: () => unknown) {
  let done = false
  fake.state.on = async (o, w) => {
    if (done || o !== op || w !== 'after') return
    done = true
    await run()
  }
}
const COUNTS = { off: false, paid: 0, closed: 0, refunded: 0, waiting: 0, errors: 0, owner: [] as string[] }

// ---- opening the page ----

test('a founder pays, comes back, and is told so', db, async () => {
  const id = await open()
  assert.deepEqual([pages()[0].amount, pages()[0].intro], [40_000, code])
  assert.equal(said(await confirmPayment(code, FOUNDER, NOW)), 'moved to yes', 'back without paying')
  fake.pay(id, { card: 'card_1' })
  assert.deepEqual(await confirmPayment(code, FOUNDER, NOW), { state: 'paid' })
  const r = await row()
  assert.deepEqual([r.state, r.payment_id, r.card_fingerprint, r.paid_at], ['paid', pages()[0].paymentId, 'card_1', NOW])
  assert.deepEqual(await confirmPayment(code, FOUNDER, NOW), { state: 'paid' }, 'and again')
  assert.equal(said(await startPayment(code, FOUNDER, NOW)), MOVED_ON)
  assert.equal(pages().length, 1)
})

test('only the founder may start or confirm', db, async () => {
  const id = await open()
  fake.pay(id)
  const strangers = [PERSON, OTHER, BOSS, {}, { link: await linkTo('intro', p, code) }, { link: await linkTo('off', f) }]
  const { length } = fake.state.calls
  for (const who of strangers) {
    assert.equal(said(await startPayment(code, who, NOW)), NOT_FOUND)
    assert.equal(said(await confirmPayment(code, who, NOW)), NOT_FOUND)
  }
  for (const c of ['aaaaaaaaaa', '', null as unknown as string]) {
    assert.equal(said(await startPayment(c, FOUNDER, NOW)), NOT_FOUND)
    assert.equal(said(await confirmPayment(c, FOUNDER, NOW)), NOT_FOUND)
  }
  assert.equal(fake.state.calls.length, length, 'Stripe is not asked')
  assert.equal((await row()).state, 'yes')
  assert.equal(said(await confirmPayment(code, { link: await linkTo('intro', f, code) }, NOW)), 'moved to paid')
})

test('a double click, two tabs and five at once: one page', db, async () => {
  for (const n of [2, 5]) {
    await fresh()
    const out = await Promise.all(Array.from({ length: n }, () => startPayment(code, FOUNDER, NOW)))
    assert.deepEqual(new Set(out.map(said)), new Set(['url']))
    assert.equal(new Set(out.map((r) => (r as { url: string }).url)).size, 1)
    assert.equal(pages().length, 1)
  }
  await open()
  assert.equal(pages().length, 1, 'a tab opened later')
  // Stripe is still at the first click when the second arrives.
  await fresh()
  fake.state.on = (op, when) => (op === 'createPage' && when === 'before' ? new Promise((r) => setTimeout(r, 100)) : undefined)
  const slow = await Promise.all([startPayment(code, FOUNDER, NOW), startPayment(code, FOUNDER, NOW)])
  assert.deepEqual([slow.map(said), pages().length], [['url', 'url'], 1])
})

test('a new page only after the old one can no longer be paid', db, async () => {
  const first = await open()
  fake.expire(first)
  const second = await open()
  assert.notEqual(second, first)
  assert.equal(fake.pay(first), false)
  fake.pay(second)
  assert.equal(said(await startPayment(code, FOUNDER, NOW)), 'moved to paid', 'paid in the other tab')
  assert.equal(kept(), 40_000)
})

test('pay is refused when the intro is over, and that end is kept', db, async () => {
  assert.equal(said(await startPayment(code, FOUNDER, later(NOW, 7))), TOO_LATE)
  assert.equal((await row()).state, 'expired')
  await fresh()
  await stop('p@example.com')
  assert.equal(said(await startPayment(code, FOUNDER, NOW)), UNREACHABLE)
  assert.equal((await row()).state, 'dropped')
  assert.equal(calls('createPage'), 0)
})

test('an intro that ends while Stripe makes the page: nobody gets that page', db, async () => {
  meanwhile('createPage', () => pass(code, FOUNDER, NOW))
  assert.equal(said(await startPayment(code, FOUNDER, NOW)), MOVED_ON)
  assert.equal((await row()).checkout_id, null)
})

test('no answer while making the page: the next try finds the same one', db, async () => {
  for (const when of ['before', 'after'] as const) {
    await fresh()
    failNext('createPage', when)
    assert.equal(said(await startPayment(code, FOUNDER, NOW)), NO_PAGE)
    assert.equal((await row()).checkout_id, null)
    await open()
    assert.equal(pages().length, 1, when)
  }
})

test('cut off between Stripe and our row: the page is found again', db, async () => {
  failNext('createPage', 'after', () => new Error('killed'))
  await assert.rejects(startPayment(code, FOUNDER, NOW), /killed/)
  assert.ok((await row()).checkout_key)
  await open()
  assert.equal(pages().length, 1)
  assert.equal((await row()).checkout_key, null)
})

test('an answer that Stripe would only repeat does not lock the founder out', db, async () => {
  failNext('createPage', 'before', () => new StripeError(500))
  assert.equal(said(await startPayment(code, FOUNDER, NOW)), NO_PAGE)
  assert.equal((await row()).checkout_key, null, 'a failure of theirs is kept with the key for a day')
  await open()

  await fresh()
  failNext('createPage', 'after')
  await startPayment(code, FOUNDER, NOW)
  await sql`update intro_people set email = 'new@example.com' where id = ${f}`
  await open() // the same key with another address is refused

  await fresh()
  failNext('createPage', 'after')
  await startPayment(code, FOUNDER, NOW)
  const old = pages()[0].id
  fake.state.now = () => later(NOW, 2)
  assert.notEqual(await open(code, later(NOW, 2)), old, 'the answer kept with the key is of a page that has expired since')
})

test('a page made with an older key is never given out', db, async () => {
  let other = ''
  meanwhile('createPage', async () => {
    await sql`update intros set checkout_key = null where code = ${code}`
    other = await open()
  })
  const r = await startPayment(code, FOUNDER, NOW)
  assert.ok((r as { url: string }).url.endsWith(other))
  assert.equal((await row()).checkout_id, other)
})

test('Stripe is never asked while the row is held', db, async () => {
  fake.state.on = async () => void (await sql`select 1 from intros where code = ${code} for update nowait`)
  const id = await open()
  fake.pay(id)
  await confirmPayment(code, FOUNDER, NOW)
  await askRefund(code, FOUNDER, 'not_right', NOW)
  assert.equal(said(await doRefund(code, NOW)), 'moved to refunded')
  assert.ok(fake.state.calls.length >= 4)
})

test('without a key payments are off, and nothing breaks', db, async () => {
  const id = await open()
  fake.pay(id)
  const refunding = await seedIntro(f, await seedPerson(), 'refunding', NOW)
  delete process.env.KIT_FAKE_STRIPE
  try {
    assert.equal(getStripe(), null)
    assert.equal(said(await startPayment(code, FOUNDER, NOW)), PAYMENTS_OFF)
    assert.equal(said(await confirmPayment(code, FOUNDER, NOW)), CHECKING)
    assert.equal(said(await doRefund(refunding, NOW)), 'moved to refunding')
    assert.deepEqual(await settleOpen(NOW), { ...COUNTS, off: true })
  } finally {
    process.env.KIT_FAKE_STRIPE = '1'
  }
  assert.equal(said(await confirmPayment(code, FOUNDER, NOW)), 'moved to paid')
})

// ---- counting it ----

test('the wrong amount or currency goes back in full and never counts', db, async () => {
  for (const wrong of [{ amount: 100 }, { amount: 40_001 }, { amount: 50_000 }, { currency: 'eur' }]) {
    await fresh()
    fake.pay(await open(), wrong)
    assert.deepEqual(await confirmPayment(code, FOUNDER, NOW), { error: SENT_BACK })
    const r = await row()
    assert.deepEqual([r.state, r.payment_id, r.checkout_id, kept()], ['yes', null, null, 0])
    assert.deepEqual(await returns(), [{ why: 'amount', cents: wrong.amount ?? 40_000, done: true }])
    fake.pay(await open())
    assert.equal(said(await confirmPayment(code, FOUNDER, NOW)), 'moved to paid', 'they can still pay')
  }
})

test("a page of another intro counts for neither, and is the owner's to look at", db, async () => {
  const other = await seedIntro(f, await seedPerson(), 'yes', NOW)
  const theirs = await open(other)
  fake.pay(theirs)
  await sql`update intros set checkout_id = null where code = ${other}`
  await sql`update intros set checkout_id = ${theirs} where code = ${code}`
  assert.deepEqual(await confirmPayment(code, FOUNDER, NOW), { error: CHECKING })
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, owner: [code] })
  assert.deepEqual([(await row()).state, (await row(other)).state, calls('refund')], ['yes', 'yes', 0])
  await fresh()
  fake.pay(await open(), { intro: null })
  assert.deepEqual(await confirmPayment(code, FOUNDER, NOW), { error: CHECKING })
  assert.equal((await row()).state, 'yes')
})

test('the return page and the sweep at the same moment: counted once', db, async () => {
  for (let round = 0; round < 5; round++) {
    await fresh()
    fake.pay(await open())
    const [back, sweep, again] = await Promise.all([confirmPayment(code, FOUNDER, NOW), settleOpen(NOW), confirmPayment(code, FOUNDER, NOW)])
    assert.deepEqual([said(back), said(again), sweep.errors, sweep.owner], ['moved to paid', 'moved to paid', 0, []])
    assert.deepEqual([(await row()).state, kept(), await returns()], ['paid', 40_000, []])
  }
})

test('the wrong amount seen twice at once goes back once', db, async () => {
  fake.pay(await open(), { amount: 50_000 })
  await Promise.all([confirmPayment(code, FOUNDER, NOW), settleOpen(NOW), confirmPayment(code, FOUNDER, NOW)])
  await settleOpen(NOW)
  assert.deepEqual([kept(), await returns()], [0, [{ why: 'amount', cents: 50_000, done: true }]])
})

test('a closed tab is found by the sweep, also long after the seven days', db, async () => {
  fake.pay(await open())
  assert.equal(await expireDue(later(NOW, 9)), 0)
  assert.deepEqual(await settleOpen(later(NOW, 9)), { ...COUNTS, paid: 1 })
  assert.equal((await row()).state, 'paid')
  assert.deepEqual(await settleOpen(later(NOW, 9)), COUNTS)
})

test('a page nobody paid: kept while it is open, let go of once it expired', db, async () => {
  const id = await open()
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, waiting: 1 })
  assert.equal((await row()).checkout_id, id)
  fake.state.now = () => later(NOW, 8)
  assert.deepEqual(await settleOpen(later(NOW, 8)), { ...COUNTS, closed: 1 })
  assert.equal((await row()).checkout_id, null)
  assert.equal(await expireDue(later(NOW, 8)), 1)
})

test('money that lands after the intro ended goes back by itself, whichever way it ended', db, async () => {
  for (const end of ENDED) {
    for (const by of ['sweep', 'founder']) {
      await fresh()
      fake.pay(await open())
      await sql`update intros set state = ${end}, ended_at = ${NOW} where code = ${code}`
      if (by === 'sweep') assert.deepEqual(await settleOpen(NOW), { ...COUNTS, refunded: 1 })
      else assert.equal(said(await confirmPayment(code, FOUNDER, NOW)), 'moved to refunded')
      const r = await row()
      assert.deepEqual([r.state, r.refund_why, kept(), await dueEmails()], ['refunded', 'late', 0, [`refund:${code}`]], `${end} ${by}`)
    }
  }
})

test('a pass, or a stop, with the page still open: the sweep closes the page', db, async () => {
  const id = await open()
  await pass(code, FOUNDER, NOW)
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, closed: 1 })
  assert.deepEqual([fake.pay(id), (await row()).checkout_id, (await row()).state], [false, null, 'passed'])
  await fresh()
  const other = await open()
  await stop('p@example.com')
  assert.equal(said(await startPayment(code, FOUNDER, NOW)), UNREACHABLE)
  await settleOpen(NOW)
  assert.equal(fake.pay(other), false)
})

test('paid just as the sweep closes the page: the money goes back', db, async () => {
  const id = await open()
  await pass(code, FOUNDER, NOW)
  meanwhile('readPage', () => fake.pay(id))
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, refunded: 1 })
  assert.deepEqual([(await row()).state, kept()], ['refunded', 0])
})

test('no answer while reading: nothing changes, and the next look finds it', db, async () => {
  fake.pay(await open())
  for (const when of ['before', 'after'] as const) {
    failNext('readPage', when)
    assert.equal(said(await confirmPayment(code, FOUNDER, NOW)), CHECKING)
    failNext('readPage', when)
    assert.deepEqual(await settleOpen(NOW), { ...COUNTS, errors: 1 })
    failNext('readPage', when)
    assert.equal(said(await startPayment(code, FOUNDER, NOW)), NO_PAGE)
  }
  assert.equal((await row()).state, 'yes')
  assert.equal(said(await confirmPayment(code, FOUNDER, NOW)), 'moved to paid')
})

test('one intro that fails does not stop the sweep', db, async () => {
  fake.pay(await open())
  const other = await seedIntro(f, await seedPerson(), 'yes', NOW)
  fake.pay(await open(other))
  failNext('readPage', 'before', () => new Error('killed'))
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, errors: 1, paid: 1 })
  assert.deepEqual([(await row()).state, (await row(other)).state], ['yes', 'paid'])
})

test("a page Stripe doesn't know is the owner's to look at", db, async () => {
  await sql`update intros set checkout_id = 'cs_unknown' where code = ${code}`
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, owner: [code] })
  assert.equal((await row()).checkout_id, 'cs_unknown')
})

// ---- two payments, and payments undone at Stripe ----

/** Paid with one payment, while the page we are reading says another. */
const second = async () => {
  fake.pay(await open())
  meanwhile('readPage', () => markPaid(code, { checkoutId: 'cs_other', paymentId: 'pi_other' }, NOW))
}

test('a second payment goes back in full, and the first stays', db, async () => {
  await second()
  assert.deepEqual(await confirmPayment(code, FOUNDER, NOW), { error: SENT_BACK })
  const r = await row()
  assert.deepEqual([r.state, r.payment_id, kept(), await returns()], ['paid', 'pi_other', 0, [{ why: 'second', cents: 40_000, done: true }]])
})

test('a return that was cut off is finished by the sweep, once', db, async () => {
  for (const [op, when] of [['refundsOf', 'before'], ['refund', 'before'], ['refund', 'after']] as const) {
    await fresh()
    await second()
    const read = fake.state.on
    let done = false
    fake.state.on = async (o, w) => {
      await read(o, w)
      if (done || o !== op || w !== when) return
      done = true
      throw new Error('killed')
    }
    await assert.rejects(confirmPayment(code, FOUNDER, NOW), /killed/)
    assert.deepEqual(await returns(), [{ why: 'second', cents: 40_000, done: false }])
    fake.state.keys.clear() // Stripe forgets keys after a day
    assert.deepEqual(await settleOpen(later(NOW, 2)), { ...COUNTS, refunded: 1 })
    assert.deepEqual([kept(), pages().length, [...fake.state.refunds.values()].flat().length], [0, 1, 1], `${op} ${when}`)
    assert.deepEqual(await settleOpen(later(NOW, 2)), COUNTS)
  }
})

test('refunded by hand, or disputed, before we counted it: no name for it', db, async () => {
  const id = await open()
  fake.pay(id)
  fake.refundByHand(pages()[0].paymentId!, 10_000)
  assert.deepEqual(await confirmPayment(code, FOUNDER, NOW), { error: SENT_BACK })
  assert.deepEqual([(await row()).state, kept(), await returns()], ['yes', 0, [{ why: 'undone', cents: 40_000, done: true }]], 'the rest goes back too')
  await fresh()
  fake.pay(await open())
  fake.dispute(pages()[0].paymentId!)
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, owner: [code] })
  assert.deepEqual([(await row()).state, (await returns())[0].done], ['yes', false])
})

test('counted by one and seen undone by the other: only one of the two', db, async () => {
  // The return page counts it, then it is refunded by hand, then the sweep reads it.
  const id = await open()
  fake.pay(id)
  const { paymentId } = pages()[0]
  fake.refundByHand(paymentId!, 1)
  meanwhile('readPage', () => markPaid(code, { checkoutId: id, paymentId: paymentId! }, NOW))
  await settleOpen(NOW)
  assert.deepEqual([(await row()).state, await returns()], ['paid', []])
  // The other way round: it is on its way back when the slower one wants to count it.
  await fresh()
  const other = await open()
  fake.pay(other)
  await sql`insert into intro_returns (payment_id, intro_id, why, cents) select ${pages()[0].paymentId}, id, 'undone', 40000 from intros`
  assert.equal(said(await markPaid(code, { checkoutId: other, paymentId: pages()[0].paymentId! }, NOW)), MOVED_ON)
  assert.equal((await row()).state, 'yes')
})

test('refunded by hand after it counted: asking for it back never pays twice', db, async () => {
  for (const [byHand, left] of [[40_000, 0], [15_000, 0]]) {
    const pay = await paid()
    fake.refundByHand(pay, byHand)
    assert.deepEqual(await settleOpen(NOW), COUNTS, 'we do not watch paid ones')
    assert.equal((await row()).state, 'paid')
    await askRefund(code, FOUNDER, 'not_right', NOW)
    assert.deepEqual(await doRefund(code, NOW), { state: 'refunded' })
    assert.equal(kept(), left)
    await fresh()
  }
})

test("a disputed payment is not refunded on top: it is the owner's", db, async () => {
  fake.dispute(await paid())
  await askRefund(code, FOUNDER, 'not_right', NOW)
  assert.deepEqual(await doRefund(code, NOW), { state: 'refunding', owner: true })
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, owner: [code] })
  assert.deepEqual([(await row()).state, await dueEmails()], ['refunding', []])
})

// ---- giving it back ----

/** A paid intro. Its payment. */
async function paid(c = code, card = 'card_1'): Promise<string> {
  fake.pay(await open(c), { card })
  assert.equal(said(await confirmPayment(c, FOUNDER, NOW)), 'moved to paid')
  return (await row(c)).payment_id
}

test('money goes back once, whoever is at it', db, async () => {
  await paid()
  assert.deepEqual(await doRefund(code, NOW), { state: 'paid' }, 'nobody asked for it')
  assert.equal(calls('refundsOf'), 0)
  await askRefund(code, FOUNDER, 'not_right', NOW)
  await Promise.all([doRefund(code, NOW), doRefund(code, NOW), settleOpen(NOW)])
  await settleOpen(NOW)
  const r = await row()
  const all = [...fake.state.refunds.values()].flat()
  assert.deepEqual([r.state, all.length, all[0].amount, r.refund_id, await dueEmails()], ['refunded', 1, 40_000, all[0].id, [`refund:${code}`]])
  assert.deepEqual(await doRefund(code, NOW), { state: 'refunded' })
  assert.equal(said(await doRefund('aaaaaaaaaa', NOW)), NOT_FOUND)
})

test('a refund cut off anywhere is finished by the sweep, once, also after Stripe forgot the key', db, async () => {
  for (const error of [noAnswer, () => new Error('killed')]) {
    for (const [op, when] of [['refundsOf', 'before'], ['refund', 'before'], ['refund', 'after']] as const) {
      await fresh()
      await paid()
      await askRefund(code, FOUNDER, 'not_right', NOW)
      failNext(op, when, error)
      const r = await doRefund(code, NOW).then(said, (e) => e.message)
      assert.equal(r, error === noAnswer ? 'moved to refunding' : 'killed')
      assert.deepEqual([(await row()).state, await dueEmails()], ['refunding', []])
      fake.state.keys.clear()
      assert.deepEqual(await settleOpen(later(NOW, 2)), { ...COUNTS, refunded: 1 })
      assert.deepEqual([(await row()).state, kept(), [...fake.state.refunds.values()].flat().length], ['refunded', 0, 1], `${op} ${when}`)
    }
  }
})

test('a refund on its way is not done until Stripe says so', db, async () => {
  const pay = await paid()
  await askRefund(code, FOUNDER, 'not_right', NOW)
  fake.state.refundStatus = 'pending'
  assert.deepEqual(await doRefund(code, NOW), { state: 'refunding' })
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, waiting: 1 })
  assert.deepEqual([(await row()).state, await dueEmails(), calls('refund')], ['refunding', [], 1])
  fake.settleRefund(pay, 'succeeded')
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, refunded: 1 })
  assert.deepEqual(await dueEmails(), [`refund:${code}`])
})

test("a refund that fails, or waits for money we don't have, is the owner's", db, async () => {
  for (const [status, short] of [['failed', false], ['canceled', false], ['requires_action', false], ['pending', true]] as const) {
    await fresh()
    const pay = await paid()
    await askRefund(code, FOUNDER, 'not_right', NOW)
    Object.assign(fake.state, { refundStatus: status, short })
    assert.deepEqual(await doRefund(code, NOW), { state: 'refunding', owner: true }, status)
    assert.deepEqual(await settleOpen(NOW), { ...COUNTS, owner: [code] }, 'every hour')
    assert.deepEqual([calls('refund'), await dueEmails()], [1, []], 'not tried again by itself')
    // The owner sends it from Stripe's dashboard, or the money arrives.
    if (short) fake.settleRefund(pay, 'succeeded')
    else fake.refundByHand(pay, 40_000)
    assert.deepEqual(await settleOpen(NOW), { ...COUNTS, refunded: 1 })
  }
})

test('a return that fails is told to the owner too', db, async () => {
  fake.state.refundStatus = 'failed'
  fake.pay(await open(), { amount: 50_000 })
  assert.deepEqual(await confirmPayment(code, FOUNDER, NOW), { error: SENT_BACK })
  assert.deepEqual(await settleOpen(NOW), { ...COUNTS, owner: [code] })
})

test('a second refund by the same card waits for the owner, though the founder is another', db, async () => {
  await paid()
  await askRefund(code, FOUNDER, 'not_right', NOW)
  await doRefund(code, NOW)
  await seedPerson({ x: 'x-2', email: 'two@example.com' })
  const [two] = await sql`select id from intro_people where x_user_id = 'x-2'`
  const next = await seedIntro(Number(two.id), await seedPerson(), 'yes', NOW)
  const who = { xUserId: 'x-2' }
  await startPayment(next, who, NOW)
  fake.pay((await row(next)).checkout_id, { card: 'card_1' })
  assert.equal(said(await confirmPayment(next, FOUNDER, NOW)), NOT_FOUND, 'another founder')
  assert.equal(said(await confirmPayment(next, who, NOW)), 'moved to paid')
  assert.equal(said(await askRefund(next, who, 'not_right', NOW)), 'moved to refund_asked')
  assert.deepEqual(await doRefund(next, NOW), { state: 'refund_asked' })
  assert.deepEqual(await settleOpen(NOW), COUNTS)
  assert.equal(kept(), 40_000)
  await approveRefund(next, BOSS, NOW)
  assert.deepEqual(await doRefund(next, NOW), { state: 'refunded' })
  assert.equal(kept(), 0)
})

test('what we log names nobody', db, async () => {
  const lines: string[] = []
  console.error = (...a: unknown[]) => void lines.push(a.join(' '))
  fake.state.on = () => { throw new StripeError(500, 'api_error') }
  await startPayment(code, FOUNDER, NOW)
  await sql`update intros set checkout_id = 'cs_x' where code = ${code}`
  await confirmPayment(code, FOUNDER, NOW)
  await settleOpen(NOW)
  assert.deepEqual(lines, ['open', 'confirm', 'sweep'].map((s) => `intros: ${s} failed Stripe failed: 500 api_error`))
})

import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { chainConfig } from '../chain/config'
import { EscrowError } from '../chain/escrow'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { notificationsIdle, noticeCopy, notify, remindDue, setNotifyHook, type NotifyKind } from '../notify'
import { creatorNeedsYou } from '../home'
import { act, authorizeAndFund, freeFirstUsed, fundLanded, getBooking, insertRequest, lockRow, noticeKind, settle, submitPost } from './store'
import { bookingsNeedingOwner, ownerRefund, ownerRelease } from './admin'
import { flagBooking } from './flag'
import { fundFromLock, prepareLock } from './lock'
import { firstBookingFree, preparePayment, submitSignature } from './pay'
import { checkPost, rereadPost, verifySubmitted } from './post-check'
import { publicViewFor, receiptFor } from './public'
import { payQuote } from './quote'
import { answer, takeCounter } from './request'
import { sweep } from './sweep'
import { seedAccept, seedPayment, seedRequest } from './test-seed'
import type { Booking, Event, EventInput } from './machine'

/**
 * v8.0 calls end to end on the fake escrow: who ends up with the money on every path, and that no path moves it twice.
 */

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const M = 60_000
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const SIG = `0x${'11'.repeat(65)}` as const
/** The person who takes calls, the founder who books one, the owner, a stranger. */
const ANA = { xUserId: 'fx-ana' }
const BEN = { xUserId: 'fx-ben' }
const OWNER = { xUserId: 'fx-owner' }
const EVE = { xUserId: 'fx-eve' }
const CANT = { error: "This booking can't do that now." }
const NOT_YOU = { error: "You can't do that on this booking." }
const PAID_OUT = { error: 'This booking was already paid out.' }
const saved = { owners: process.env.KIT_OWNER_X_IDS }

let ana = 0
let ben = 0
let sent: NotifyKind[] = []
async function person(xId: string, handle: string, payout: string | null): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, live, payout_address) values (${xId}, ${handle}, ${handle}, ${handle}, true, ${payout}) returning id`
  return Number(r.id)
}
beforeEach(async () => {
  fakeEscrowControl.reset()
  process.env.KIT_OWNER_X_IDS = OWNER.xUserId
  if (!run) return
  await migrate()
  await resetKitForTests()
  ana = await person(ANA.xUserId, 'ana', WALLET)
  ben = await person(BEN.xUserId, 'ben', null)
  await person(EVE.xUserId, 'eve', null)
  sent = []
  setNotifyHook(async (k) => void sent.push(k))
})
after(async () => {
  setNotifyHook(null)
  if (saved.owners === undefined) delete process.env.KIT_OWNER_X_IDS
  else process.env.KIT_OWNER_X_IDS = saved.owners
  fakeEscrowControl.reset()
  if (run) await resetKitForTests()
  await sql.end()
})

/** Any X read in this file is a failure. */
const noX = {
  ready: () => true,
  async tweetById(): Promise<never> {
    throw new Error('a call must never read X')
  },
}
const plus = (t: Date, ms: number) => new Date(t.getTime() + ms)
const good = (r: Booking | { error: string }): Booking => {
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  return r
}
/** act at `t`, with the fake chain's clock there too. */
async function doAt(t: Date, code: string, who: { xUserId: string }, e: Event, i: EventInput = {}) {
  fakeEscrowControl.setClock(() => t)
  return act(code, who, e, i, t)
}
async function settleAt(t: Date, code: string) {
  fakeEscrowControl.setClock(() => t)
  return settle(code, t, { provider: noX })
}
const request = (t: Date, priceCents = 20000) => seedRequest({ creatorId: ana, founderId: ben, format: 'call', brief: 'Pricing advice', priceCents, now: t })
async function accepted(t: Date, priceCents = 20000): Promise<Booking> {
  const b = await request(t, priceCents)
  return good(await act(b.code, ANA, 'accept', { receiver: WALLET }, t))
}
async function funded(t: Date, priceCents = 20000): Promise<Booking> {
  const b = await accepted(t, priceCents)
  await seedPayment(b.code, t, { payer: PAYER })
  fakeEscrowControl.setClock(() => t)
  const f = good(await authorizeAndFund(b.code, BEN.xUserId, SIG, PAYER, t))
  assert.equal(f.state, 'funded')
  return f
}
/** Paid at `t`, the call at t + 3d. */
const CALL = 3 * D
const PAYOUT = CALL + 15 * M + 24 * H
async function live(t: Date, priceCents = 20000, call = CALL): Promise<Booking> {
  const b = await funded(t, priceCents)
  return good(await doAt(plus(t, H), b.code, BEN, 'set_time', { callAt: plus(t, call) }))
}
async function reported(t: Date, by: { xUserId: string }, report: 'no_show' | 'other' = 'no_show'): Promise<Booking> {
  const b = await live(t)
  return good(await doAt(plus(t, CALL + H), b.code, by, 'report', { report, note: 'Waited 10 minutes' }))
}

const usdc = (cents: number) => BigInt(cents) * 10_000n
const mined = (op: string) => fakeEscrowControl.mined.filter((m) => m.op === op && m.status === 'success').length
/** Where the money is: what each address got, and how many captures and voids there ever were. */
function money() {
  return { person: fakeEscrowControl.balance(WALLET), fee: fakeEscrowControl.balance(chainConfig().feeReceiver), payer: fakeEscrowControl.balance(PAYER), captures: mined('capture'), voids: mined('void') }
}
const PAID = { person: usdc(20000), fee: usdc(5000), payer: -usdc(25000), captures: 1, voids: 0 }
const BACK = { person: 0n, fee: 0n, payer: 0n, captures: 0, voids: 1 }
const HELD = { person: 0n, fee: 0n, payer: -usdc(25000), captures: 0, voids: 0 }
/** /admin's last line for a dispute whose turn started at `since`. */
const decideBy = (since: Date) =>
  `Decide by ${plus(since, 7 * D).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' })} UTC, or the founder is refunded in full.`
/** Every later action and clock leaves the money where it is. */
async function closed(code: string, t: Date) {
  const was = money()
  for (const [who, e, i] of [
    [OWNER, 'release', {}],
    [OWNER, 'refund', {}],
    [ANA, 'call_off', {}],
    [BEN, 'call_off', {}],
    [BEN, 'confirm', {}],
    [BEN, 'report', { report: 'no_show' }],
    [ANA, 'answer_report', { answer: 'agree' }],
    [BEN, 'set_time', { callAt: plus(t, D) }],
  ] as const)
    assert.ok('error' in (await doAt(t, code, who, e, i)), e)
  await settleAt(plus(t, 40 * D), code)
  assert.deepEqual(money(), was)
}

// ---- asking and paying ----

test('a request is a call at the 25% fee, with a topic and no post fields', db, async () => {
  const t = clockNow()
  const b = await insertRequest({
    code: 'aaaaaaaaaa', creatorId: ana, founderId: ben, format: 'call', brief: 'Hi', priceCents: 20000, callTopic: 'pitch', now: t,
    preferredAt: plus(t, 10 * D), link: 'https://a.example', mustTag: 'x', target: { postId: '1', url: 'u' },
  })
  assert.deepEqual([b.state, b.priceCents, b.feeCents, b.totalCents, b.callTopic], ['requested', 20000, 5000, 25000, 'pitch'])
  assert.deepEqual([b.link, b.mustTag, b.targetPostId, b.targetUrl, b.preferredAt], [null, null, null, null, null])
  const bad = { code: 'aaaaaaaaab', creatorId: ana, founderId: ben, format: 'call' as const, brief: 'Hi', priceCents: 20000, now: t, preferredAt: null, link: null, mustTag: null }
  await assert.rejects(insertRequest(bad), /not a valid call request/)
  await assert.rejects(insertRequest({ ...bad, callTopic: 'pitch', unclaimed: true }), /not a valid call request/)
  await assert.rejects(insertRequest({ ...bad, callTopic: 'pitch', brief: 'x'.repeat(281) }), /not a valid call request/)
})

test('pay after the yes: the real prepare and sign path asks for $250 with a 2000 bps cap, never free', db, async () => {
  const t = clockNow()
  const b = good(await answer((await request(t)).code, ANA.xUserId, 'accept', {}, t, () => ({})))
  assert.equal(b.dueAt, null)
  assert.equal(await firstBookingFree(BEN.xUserId), true)
  assert.deepEqual(await payQuote(sql, b, t), { priceCents: 20000, feeCents: 5000, totalCents: 25000, feeWaived: false })
  const p = await preparePayment(b.code, BEN.xUserId, t)
  assert.ok(!('error' in p), 'error' in p ? p.error : '')
  assert.deepEqual([p.priceCents, p.feeCents, p.totalCents, p.feeWaived], [20000, 5000, 25000, false])
  assert.deepEqual([p.paymentInfo.maxFeeBps, p.paymentInfo.minFeeBps, p.paymentInfo.maxAmount, p.paymentInfo.receiver], [2000, 0, '250000000', WALLET])
  assert.equal(p.typedData.message.value, '250000000')
  // A second tap signs the same payment.
  assert.deepEqual(await preparePayment(b.code, BEN.xUserId, t), p)
  assert.deepEqual(await submitSignature(b.code, BEN.xUserId, PAYER, SIG), { ok: true })
  const f = (await getBooking(b.code))!
  assert.equal(f.state, 'funded')
  assert.equal(f.dueAt!.getTime() - f.fundedAt!.getTime(), 14 * D)
  assert.deepEqual(money(), HELD)
})

test('a counter is one other price; the taken price is what the founder pays, plus 25%', db, async () => {
  const t = clockNow()
  const r = await request(t)
  assert.deepEqual(await answer(r.code, ANA.xUserId, 'counter', {}, t, () => ({ dueAt: new Date('2027-02-01') })), { error: 'Pick another price.' })
  good(await answer(r.code, ANA.xUserId, 'counter', {}, t, () => ({ priceCents: 30001 })))
  const b = good(await takeCounter(r.code, BEN.xUserId, t))
  // $300.01: the part cent is dropped, so the fee stays inside the escrow's cap.
  assert.deepEqual([b.state, b.priceCents, b.feeCents, b.totalCents, b.dueAt], ['accepted', 30001, 7500, 37501, null])
  await seedPayment(b.code, t, { payer: PAYER })
  const f = good(await authorizeAndFund(b.code, BEN.xUserId, SIG, PAYER, t))
  good(await doAt(plus(t, H), f.code, BEN, 'set_time', { callAt: plus(t, D) }))
  assert.equal(good(await doAt(plus(t, D), f.code, BEN, 'confirm')).state, 'released')
  assert.deepEqual([money().person, money().fee], [usdc(30001), usdc(7500)])
})

test('a payment whose fee or cap is not the call rule is refused before anything is sent', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  const p = await seedPayment(b.code, t, { payer: PAYER })
  const MISMATCH = { error: "The payment doesn't match this booking." }
  const tryWith = async (cols: Record<string, unknown>) => {
    await sql`update bookings set ${sql(cols as never)} where id = ${b.id}`
    const r = await authorizeAndFund(b.code, BEN.xUserId, SIG, PAYER, t)
    await sql`update bookings set payment_info = ${sql.json({ ...p.paymentInfo, maxAmount: p.paymentInfo!.maxAmount.toString(), salt: p.salt } as never)}, fee_cents = 5000, total_cents = 25000 where id = ${b.id}`
    return r
  }
  const info = (o: Record<string, unknown>) => ({ payment_info: sql.json({ ...p.paymentInfo, maxAmount: p.paymentInfo!.maxAmount.toString(), salt: p.salt, ...o } as never) })
  assert.deepEqual(await tryWith(info({ maxFeeBps: 1000 })), MISMATCH)
  assert.deepEqual(await tryWith(info({ maxFeeBps: 2001 })), MISMATCH)
  assert.deepEqual(await tryWith({ ...info({ maxAmount: '220000000' }), fee_cents: 2000, total_cents: 22000 }), MISMATCH)
  // An authorization too short for the longest call path.
  const short = Math.floor(plus(t, 39 * D).getTime() / 1000)
  assert.deepEqual(await tryWith(info({ authorizationExpiry: short, refundExpiry: short })), MISMATCH)
  assert.equal(fakeEscrowControl.calls.length, 0)
  assert.equal(good(await authorizeAndFund(b.code, BEN.xUserId, SIG, PAYER, t)).state, 'funded')
})

test('a post never takes the call rule: its payment with a 2000 bps cap is refused', db, async () => {
  const t = clockNow()
  const r = await seedRequest({ creatorId: ana, founderId: ben, format: 'post', priceCents: 20000, now: t })
  await seedAccept(r.code, ANA.xUserId, WALLET, t)
  const p = await seedPayment(r.code, t, { payer: PAYER })
  assert.deepEqual([p.feeCents, p.paymentInfo!.maxFeeBps], [2000, 1000])
  await sql`update bookings set payment_info = payment_info || '{"maxFeeBps": 2000}'::jsonb where id = ${r.id}`
  assert.deepEqual(await authorizeAndFund(r.code, BEN.xUserId, SIG, PAYER, t), { error: "The payment doesn't match this booking." })
})

test('a call never uses up the free first post booking, and a used one changes nothing for a call', db, async () => {
  const t = clockNow()
  const c = await funded(t)
  assert.equal(await freeFirstUsed(sql, ben), false)
  assert.equal(await firstBookingFree(BEN.xUserId), true)
  const post = async () => {
    const r = await seedRequest({ creatorId: ana, founderId: ben, format: 'post', priceCents: 20000, now: t })
    await seedAccept(r.code, ANA.xUserId, WALLET, t)
    return preparePayment(r.code, BEN.xUserId, t)
  }
  const free = await post()
  assert.ok(!('error' in free) && free.feeWaived && free.totalCents === 20000)
  await sql`update bookings set funded_at = ${t} where format = 'post'`
  const second = await post()
  assert.ok(!('error' in second) && !second.feeWaived && second.totalCents === 22000)
  assert.equal(c.totalCents, 25000)
})

test('a call is never locked on yes', db, async () => {
  const t = clockNow()
  const r = await request(t)
  assert.ok('error' in (await prepareLock(r.code, BEN.xUserId, t)))
  await act(r.code, ANA, 'accept', { receiver: WALLET }, t)
  assert.deepEqual(await fundFromLock(r.code, t), { fallback: 'none' })
  assert.equal(fakeEscrowControl.calls.length, 0)
})

test('an authorize that lands late starts the 14 days from the payment as recorded', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  await seedPayment(b.code, t, { payer: PAYER })
  fakeEscrowControl.setClock(() => t)
  fakeEscrowControl.slowNext('authorize')
  assert.ok('error' in (await authorizeAndFund(b.code, BEN.xUserId, SIG, PAYER, t)))
  fakeEscrowControl.mineNext()
  const later = plus(t, 3 * D)
  const f = await settleAt(later, b.code)
  assert.equal(f.state, 'funded')
  assert.deepEqual([f.fundedAt, f.dueAt], [later, plus(later, 14 * D)])
  assert.equal(await sql.begin(async (tx) => fundLanded(tx, (await lockRow(tx, b.code))!, later, 'test')), 'no')
})

// ---- paid out ----

test('the payout clock pays the price to the person and 25% to the fee address, with no X read', db, async () => {
  const t = clockNow()
  const b = await live(t)
  assert.equal((await settleAt(plus(t, PAYOUT - 1), b.code)).state, 'live')
  assert.deepEqual(money(), HELD)
  fakeEscrowControl.setClock(() => plus(t, PAYOUT))
  const c = await sweep(plus(t, PAYOUT), { provider: noX })
  assert.deepEqual([c.moved, c.checked, c.impressions, c.errors], [1, 0, 0, 0])
  assert.equal((await getBooking(b.code))!.state, 'released')
  assert.deepEqual(money(), PAID)
  assert.equal((await sql`select 1 from x_spend_day`).length, 0)
  // Day 7 reads no impressions either.
  const w = await sweep(plus(t, PAYOUT + 8 * D), { provider: noX })
  assert.deepEqual([w.impressions, w.errors], [0, 0])
  await closed(b.code, plus(t, PAYOUT + D))
})

test('"it went fine": the founder pays at once, the person changes nothing, a stranger is refused', db, async () => {
  const t = clockNow()
  const b = await live(t)
  assert.deepEqual(await doAt(plus(t, CALL - 1), b.code, BEN, 'confirm'), { error: "The call hasn't started yet." })
  assert.deepEqual(await doAt(plus(t, CALL + H), b.code, EVE, 'confirm'), NOT_YOU)
  assert.deepEqual(await doAt(plus(t, CALL + H), b.code, OWNER, 'confirm'), NOT_YOU)
  // input.by is never taken from the caller.
  assert.equal(good(await doAt(plus(t, CALL + H), b.code, ANA, 'confirm', { by: 'founder' })).state, 'live')
  assert.deepEqual(money(), HELD)
  assert.equal(good(await doAt(plus(t, CALL + H), b.code, BEN, 'confirm')).state, 'released')
  assert.deepEqual(money(), PAID)
  await closed(b.code, plus(t, CALL + 2 * H))
})

test("the person's no-show report: agreed or unanswered pays them", db, async () => {
  const t = clockNow()
  const a = await reported(t, ANA)
  assert.equal(good(await doAt(plus(t, CALL + 2 * H), a.code, BEN, 'answer_report', { answer: 'agree' })).state, 'released')
  assert.deepEqual(money(), PAID)
  await closed(a.code, plus(t, CALL + 3 * H))

  fakeEscrowControl.reset()
  await sql`delete from operator_txs`
  const u = await reported(t, ANA)
  assert.equal((await settleAt(plus(t, CALL + 25 * H - 1), u.code)).state, 'flagged')
  fakeEscrowControl.setClock(() => plus(t, CALL + 25 * H))
  assert.equal((await sweep(plus(t, CALL + 25 * H), { provider: noX })).moved, 1)
  assert.equal((await getBooking(u.code))!.state, 'released')
  assert.deepEqual(money(), PAID)
})

// ---- refunded ----

test('no time picked in 14 days: the full total goes back', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  assert.equal((await settleAt(plus(t, 14 * D - 1), b.code)).state, 'funded')
  fakeEscrowControl.setClock(() => plus(t, 14 * D))
  await sweep(plus(t, 14 * D), { provider: noX })
  assert.equal((await getBooking(b.code))!.state, 'missed')
  assert.deepEqual(money(), BACK)
  await closed(b.code, plus(t, 15 * D))
})

test('called off: the person until it starts, the founder until 24h before and a day later, before a time is picked too', db, async () => {
  const t = clockNow()
  for (const [who, make, ms, due] of [
    [ANA, funded, H, H],
    [BEN, funded, H, H + D],
    [ANA, live, CALL - 1, CALL - 1],
    [BEN, live, CALL - 48 * H, CALL - 24 * H],
    [BEN, live, CALL - 24 * H, PAYOUT],
  ] as const) {
    fakeEscrowControl.reset()
    await sql`delete from operator_txs`
    const b = await make(t)
    assert.deepEqual(await doAt(plus(t, ms), b.code, EVE, 'call_off'), NOT_YOU)
    const r = good(await doAt(plus(t, ms), b.code, who, 'call_off'))
    if (who === BEN) {
      // Saved, not sent: the person has 24 hours, or until the call has passed, to say it happened.
      assert.deepEqual([r.state, r.callDecision!.by, r.callDecision!.dueAt], [b.state, 'founder', plus(t, due).toISOString()])
      assert.deepEqual(money(), HELD)
      assert.equal((await settleAt(plus(t, due - 1), b.code)).state, b.state)
      fakeEscrowControl.setClock(() => plus(t, due))
      await sweep(plus(t, due), { provider: noX })
    }
    assert.equal((await getBooking(b.code))!.state, 'refunded')
    assert.deepEqual(money(), BACK)
    await closed(b.code, plus(t, due))
  }
  fakeEscrowControl.reset()
  await sql`delete from operator_txs`
  const b = await live(t)
  assert.ok('error' in (await doAt(plus(t, CALL - 24 * H + 1), b.code, BEN, 'call_off')))
  assert.ok('error' in (await doAt(plus(t, CALL), b.code, ANA, 'call_off')))
  assert.deepEqual(money(), HELD)
})

test("the founder's no-show report: agreed or unanswered refunds the full total", db, async () => {
  const t = clockNow()
  const a = await reported(t, BEN)
  assert.deepEqual(await doAt(plus(t, CALL + 2 * H), a.code, BEN, 'answer_report', { answer: 'agree' }), NOT_YOU)
  assert.equal(good(await doAt(plus(t, CALL + 2 * H), a.code, ANA, 'answer_report', { answer: 'agree' })).state, 'refunded')
  assert.deepEqual(money(), BACK)
  await closed(a.code, plus(t, CALL + 3 * H))

  fakeEscrowControl.reset()
  await sql`delete from operator_txs`
  const u = await reported(t, BEN)
  // The old payout time passes while it is flagged: nothing pays.
  assert.equal((await settleAt(plus(t, CALL + 25 * H - 1), u.code)).state, 'flagged')
  assert.equal((await settleAt(plus(t, CALL + 25 * H), u.code)).state, 'refunded')
  assert.deepEqual(money(), BACK)
  await closed(u.code, plus(t, CALL + 26 * H))
})

// ---- disputed ----

test('disputed: no clock moves it for 7 days, the owner sees both sides and releases or refunds once', db, async () => {
  const t = clockNow()
  for (const [decide, want, state] of [
    [ownerRelease, PAID, 'released'],
    [ownerRefund, BACK, 'refunded'],
  ] as const) {
    fakeEscrowControl.reset()
    await sql`delete from operator_txs`
    const b = await reported(t, BEN)
    good(await doAt(plus(t, CALL + 2 * H), b.code, ANA, 'answer_report', { answer: 'disagree', note: 'I was there' }))
    const late = plus(t, CALL + 7 * D)
    fakeEscrowControl.setClock(() => late)
    await sweep(late, { provider: noX })
    assert.equal((await getBooking(b.code))!.state, 'flagged')
    assert.deepEqual(money(), HELD)
    const [item] = await bookingsNeedingOwner(late)
    assert.deepEqual([item.code, item.why, item.note, item.canRelease, item.canRefund], [b.code, 'flagged', 'No-show: Waited 10 minutes', true, true])
    assert.deepEqual(item.sides, ['The founder: the other side didn\'t show up. "Waited 10 minutes"', 'The person: disagrees. "I was there"', decideBy(plus(t, CALL + 2 * H))])
    assert.deepEqual(await decide(b.code, BEN.xUserId, late), { error: "You can't do that." })
    assert.deepEqual(await decide(b.code, OWNER.xUserId, late), { ok: true })
    assert.equal((await getBooking(b.code))!.state, state)
    assert.deepEqual(money(), want)
    await closed(b.code, late)
  }
})

test('something else went wrong goes straight to the owner and waits for them', db, async () => {
  const t = clockNow()
  const b = await reported(t, ANA, 'other')
  assert.deepEqual([b.state, b.flagReason, b.callReport!.answerBy], ['flagged', 'other', null])
  const last = plus(t, CALL + H + 7 * D - 1)
  assert.equal((await settleAt(last, b.code)).state, 'flagged')
  assert.deepEqual(await ownerRefund(b.code, OWNER.xUserId, last), { ok: true })
  assert.deepEqual(money(), BACK)
})

test('the longest path still pays on chain: last time, last report, last answer, a week for the owner', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  good(await doAt(t, b.code, BEN, 'set_time', { callAt: plus(t, 30 * D) }))
  const last = plus(t, 30 * D + 15 * M + 24 * H - 1)
  good(await doAt(last, b.code, ANA, 'report', { report: 'no_show' }))
  good(await doAt(plus(last, 24 * H - 1), b.code, BEN, 'answer_report', { answer: 'disagree' }))
  const end = plus(last, 8 * D - 2)
  fakeEscrowControl.setClock(() => end)
  assert.deepEqual(await ownerRelease(b.code, OWNER.xUserId, end), { ok: true })
  assert.deepEqual(money(), PAID)
})

// ---- the same moment, failures ----

test('a report and the payout at the same moment end one way only', db, async () => {
  const t = clockNow()
  for (let i = 0; i < 12; i++) {
    fakeEscrowControl.reset()
    await sql`delete from operator_txs`
    const b = await live(t)
    fakeEscrowControl.setClock(() => plus(t, PAYOUT))
    // One request came in a millisecond before the payout, the sweep and a page view run at it.
    const report = () => act(b.code, BEN, 'report', { report: 'no_show' }, plus(t, PAYOUT - 1))
    // Started a little later each round, so both orders of the row lock come up.
    const pay = async () => {
      await new Promise((r) => setTimeout(r, i))
      return settle(b.code, plus(t, PAYOUT), { provider: noX })
    }
    const [r] = i % 2 ? await Promise.all([report(), pay(), pay()]) : (await Promise.all([pay(), report(), pay()])).slice(1)
    let end = (await getBooking(b.code))!
    // The report took the lock between the payout being decided and being sent: it is refused, and the next look pays.
    if (end.state === 'live') {
      assert.equal(end.callDecision!.to, 'released')
      end = await settle(b.code, plus(t, PAYOUT), { provider: noX })
    }
    if (end.state === 'flagged') {
      assert.ok(!('error' in r))
      assert.deepEqual(money(), HELD)
      await settleAt(plus(t, PAYOUT - 1 + 24 * H), b.code)
      assert.deepEqual(money(), BACK)
    } else {
      assert.equal(end.state, 'released')
      assert.ok('error' in r)
      assert.equal(end.callReport, null)
      assert.deepEqual(money(), PAID)
    }
  }
  // In order, each way.
  const late = await live(t)
  assert.deepEqual(await doAt(plus(t, PAYOUT), late.code, BEN, 'report', { report: 'no_show' }), PAID_OUT)
})

test('a payout in flight blocks a report, and completes when it lands', db, async () => {
  const t = clockNow()
  const b = await live(t)
  fakeEscrowControl.slowNext('capture')
  assert.equal((await settleAt(plus(t, PAYOUT), b.code)).state, 'live')
  assert.deepEqual(await doAt(plus(t, PAYOUT - 1), b.code, BEN, 'report', { report: 'no_show' }), { error: 'A payment is still confirming. Try again in a moment.' })
  fakeEscrowControl.mineNext()
  assert.equal((await settleAt(plus(t, PAYOUT + M), b.code)).state, 'released')
  assert.deepEqual(money(), PAID)
})

test('an answer whose refund is in flight keeps the answer once it lands', db, async () => {
  const t = clockNow()
  const b = await reported(t, BEN)
  fakeEscrowControl.slowNext('void')
  const w = good(await doAt(plus(t, CALL + 2 * H), b.code, ANA, 'answer_report', { answer: 'agree', note: 'Sorry' }))
  assert.deepEqual([w.state, w.callDecision!.to, w.pendingTx!.op], ['flagged', 'refunded', 'void'])
  fakeEscrowControl.mineNext()
  const e = await settleAt(plus(t, CALL + 3 * H), b.code)
  assert.deepEqual([e.state, e.callReport!.answer, e.callReport!.answerNote], ['refunded', 'agree', 'Sorry'])
  assert.deepEqual(money(), BACK)
})

test('a payout that keeps failing is listed for the owner, who can still refund', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const f = await reported(t, ANA)
  fakeEscrowControl.failNext('capture', new EscrowError('reverted', 'refused'), 99)
  for (let i = 0; i < 6; i++) {
    const at = plus(t, PAYOUT + i * H)
    fakeEscrowControl.setClock(() => at)
    // The owner can't step in before it has really kept failing.
    if (i < 5) assert.deepEqual(await bookingsNeedingOwner(at), [])
    if (i < 4) assert.ok('error' in (await ownerRefund(b.code, OWNER.xUserId, at)))
    await sweep(at, { provider: noX })
  }
  const late = plus(t, PAYOUT + 6 * H)
  fakeEscrowControl.setClock(() => late)
  const items = await bookingsNeedingOwner(late)
  assert.deepEqual(items.map((i) => [i.code, i.why, i.note, i.canRefund]).sort(), [
    [b.code, 'overdue', 'The payout is decided but has not gone through (6 failed tries). It keeps trying on its own.', true],
    [f.code, 'overdue', 'The payout is decided but has not gone through (5 failed tries). It keeps trying on its own.', true],
  ].sort())
  assert.deepEqual(await ownerRefund(b.code, OWNER.xUserId, late), { ok: true })
  assert.deepEqual(await ownerRefund(f.code, OWNER.xUserId, late), { ok: true })
  assert.deepEqual([money().captures, money().voids, money().payer], [0, 2, 0n])
})

// ---- changing the time ----

test('the time: either picks it, either moves it, the payout follows', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  assert.ok('error' in (await doAt(plus(t, H), b.code, ANA, 'set_time', { callAt: plus(t, D) })))
  assert.equal(good(await doAt(plus(t, H), b.code, ANA, 'set_time', { callAt: plus(t, 5 * D) })).callAgreed, false)
  assert.deepEqual(await doAt(plus(t, H), b.code, EVE, 'set_time', { callAt: plus(t, 2 * D) }), NOT_YOU)
  good(await doAt(plus(t, H), b.code, BEN, 'set_time', { callAt: plus(t, 2 * D) }))
  // Inside its last 24h the founder can neither move it nor call it off; the person can move it, a day out at least.
  assert.ok('error' in (await doAt(plus(t, D + 1), b.code, BEN, 'set_time', { callAt: plus(t, 9 * D) })))
  assert.ok('error' in (await doAt(plus(t, D + 1), b.code, BEN, 'call_off')))
  assert.ok('error' in (await doAt(plus(t, D + 1), b.code, ANA, 'set_time', { callAt: plus(t, D + 5 * M) })))
  const m = good(await doAt(plus(t, D + H), b.code, ANA, 'set_time', { callAt: plus(t, 6 * D) }))
  assert.deepEqual([m.callAt, m.flagBy, m.callOffBy], [plus(t, 6 * D), plus(t, 7 * D + 15 * M), plus(t, 6 * D)])
  assert.deepEqual(await doAt(plus(t, D + H), b.code, ANA, 'set_time', { callAt: plus(t, 6 * D) }), { error: "That's already the time." })
  assert.equal((await settleAt(plus(t, 3 * D + H), b.code)).state, 'live')
  assert.deepEqual(money(), HELD)
  assert.equal(good(await doAt(plus(t, 6 * D - 1), b.code, BEN, 'call_off')).state, 'live')
  assert.equal((await settleAt(plus(t, 7 * D), b.code)).state, 'live')
  assert.equal((await settleAt(plus(t, 7 * D + 15 * M), b.code)).state, 'refunded')
  assert.deepEqual(money(), BACK)
})

// ---- calls EarnKit wasn't told about ----

test("the founder took the call and never said so: cancelling or waiting no longer refunds over the person's word", db, async () => {
  const t = clockNow()
  const far = async (at: Date) => {
    const b = await funded(at)
    return good(await doAt(plus(at, H), b.code, BEN, 'set_time', { callAt: plus(at, 29 * D) }))
  }
  for (const make of [funded, far])
    for (const [answer, state, want] of [['agree', 'released', PAID], ['disagree', 'flagged', HELD], [null, 'flagged', HELD]] as const) {
      fakeEscrowControl.reset()
      await sql`delete from operator_txs`
      const b = await make(t)
      good(await doAt(plus(t, 13 * D), b.code, BEN, 'call_off'))
      assert.deepEqual(await doAt(plus(t, 13 * D + H), b.code, BEN, 'had_call'), NOT_YOU)
      const c = good(await doAt(plus(t, 14 * D - 1), b.code, ANA, 'had_call', { note: 'We spoke on Tuesday' }))
      assert.deepEqual([c.state, c.callDecision], ['flagged', null])
      const due = plus(t, 15 * D - 1)
      assert.ok('error' in (await ownerRefund(b.code, OWNER.xUserId, plus(due, -1))))
      assert.deepEqual(await bookingsNeedingOwner(plus(due, -1)), [])
      if (answer) good(await doAt(plus(due, -2), b.code, BEN, 'answer_report', { answer }))
      fakeEscrowControl.setClock(() => plus(t, 21 * D))
      await sweep(plus(t, 21 * D), { provider: noX })
      assert.equal((await getBooking(b.code))!.state, state)
      assert.deepEqual(money(), want)
      if (state === 'released') continue
      const items = (await bookingsNeedingOwner(due)).filter((i) => i.code === b.code)
      assert.deepEqual(items.map((i) => [i.why, i.canRelease, i.canRefund]), [['flagged', true, true]])
      assert.deepEqual(items[0].sides!.slice(0, 2), ['The person: we already had the call. "We spoke on Tuesday"', `The founder: ${answer ? 'disagrees' : 'has not answered'}`])
      assert.deepEqual(await ownerRelease(b.code, OWNER.xUserId, plus(t, 21 * D)), { ok: true })
      assert.deepEqual(money(), PAID)
    }
})

test("a time only the person picked never pays on the founder's silence: the owner gets it straight away", db, async () => {
  const t = clockNow()
  const entered = async () => good(await doAt(plus(t, H), (await funded(t)).code, ANA, 'set_time', { callAt: plus(t, CALL) }))
  const moved = async () => good(await doAt(plus(t, 2 * H), (await live(t, 20000, CALL + H)).code, ANA, 'set_time', { callAt: plus(t, CALL) }))
  for (const make of [entered, moved]) {
    const reset = async () => {
      fakeEscrowControl.reset()
      await sql`delete from operator_txs`
      return make()
    }
    // Silence to the payout time.
    let b = await reset()
    assert.equal(b.callAgreed, false)
    fakeEscrowControl.setClock(() => plus(t, PAYOUT))
    await sweep(plus(t, PAYOUT), { provider: noX })
    const f = (await getBooking(b.code))!
    assert.deepEqual([f.state, f.flagReason], ['flagged', 'time_not_agreed'])
    assert.deepEqual(money(), HELD)
    const [item] = (await bookingsNeedingOwner(plus(t, PAYOUT))).filter((i) => i.code === b.code)
    assert.deepEqual([item.why, item.note, item.sides, item.canRelease, item.canRefund], ['flagged', 'The payout is due, but the founder never agreed to the time', ['The founder never agreed to the time.', decideBy(plus(t, PAYOUT))], true, true])
    assert.deepEqual(await ownerRefund(b.code, OWNER.xUserId, plus(t, PAYOUT)), { ok: true })
    assert.deepEqual(money(), BACK)
    // The person's own no-show report, unanswered.
    b = await reset()
    good(await doAt(plus(t, CALL), b.code, ANA, 'report', { report: 'no_show' }))
    assert.equal((await settleAt(plus(t, CALL + 9 * D), b.code)).state, 'flagged')
    assert.deepEqual(money(), HELD)
    assert.equal((await bookingsNeedingOwner(plus(t, CALL + D))).filter((i) => i.code === b.code).length, 1)
    // "That works" makes silence pay again.
    b = await reset()
    assert.deepEqual(await doAt(plus(t, D), b.code, ANA, 'agree_time', { callAt: b.callAt! }), NOT_YOU)
    good(await doAt(plus(t, D), b.code, BEN, 'agree_time', { callAt: b.callAt! }))
    assert.equal((await settleAt(plus(t, PAYOUT), b.code)).state, 'released')
    assert.deepEqual(money(), PAID)
  }
})

test('a founder who enters a time a minute away and reports a no-show is not refunded on silence', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  good(await doAt(t, b.code, BEN, 'set_time', { callAt: plus(t, M) }))
  good(await doAt(plus(t, M), b.code, BEN, 'report', { report: 'no_show' }))
  const due = plus(t, M + D)
  fakeEscrowControl.setClock(() => due)
  await sweep(due, { provider: noX })
  assert.equal((await getBooking(b.code))!.state, 'flagged')
  assert.deepEqual(money(), HELD)
  const [item] = await bookingsNeedingOwner(due)
  assert.deepEqual(item.sides, ["The founder: the other side didn't show up", 'The person: has not answered', 'The founder entered the time less than 24 hours before the call.', decideBy(due)])
  assert.deepEqual(await ownerRelease(b.code, OWNER.xUserId, due), { ok: true })
  assert.deepEqual(money(), PAID)
})

// ---- a cancel is never lost ----

const RPC = () => new EscrowError('unknown', 'rpc down')

test("a cancel pressed while the chain can't be read is saved, and beats the payout", db, async () => {
  const t = clockNow()
  const b = await live(t)
  fakeEscrowControl.failNext('state', RPC(), 999)
  // Minutes before the cutoff, then for days nothing can be read.
  assert.equal(good(await doAt(plus(t, CALL - 24 * H - 5 * M), b.code, BEN, 'call_off')).callDecision!.to, 'refunded')
  for (const ms of [CALL, PAYOUT - 1, PAYOUT, PAYOUT + D]) assert.equal((await settleAt(plus(t, ms), b.code)).state, 'live')
  assert.ok('error' in (await doAt(plus(t, PAYOUT), b.code, BEN, 'confirm')))
  assert.deepEqual(await ownerRelease(b.code, OWNER.xUserId, plus(t, PAYOUT + D)), { error: 'A refund is already on its way.' })
  assert.deepEqual(money(), HELD)
  fakeEscrowControl.failNext('state', RPC(), 1)
  await settleAt(plus(t, PAYOUT + 2 * D), b.code)
  assert.equal((await settleAt(plus(t, PAYOUT + 2 * D + H), b.code)).state, 'refunded')
  assert.deepEqual(money(), BACK)
})

test('a refund that reverts and fails again and again is never replaced by the payout, and page views try nothing extra', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const off = plus(t, 2 * D - H)
  fakeEscrowControl.slowNext('void')
  assert.equal(good(await doAt(off, b.code, ANA, 'call_off')).pendingTx!.op, 'void')
  fakeEscrowControl.revert((await sql`select hashes from operator_txs where booking_id = ${b.id} and op = 'void'`)[0].hashes[0])
  fakeEscrowControl.failNext('state', RPC(), 999)
  // 60 page views in the pause after the revert: one try counted, no write sent.
  const read = fakeEscrowControl.escrow.state
  let reads = 0
  fakeEscrowControl.escrow.state = async (...a: Parameters<typeof read>) => (reads++, read.apply(fakeEscrowControl.escrow, a))
  try {
    for (let i = 0; i < 60; i++) await settleAt(plus(off, i * 1000), b.code)
  } finally {
    fakeEscrowControl.escrow.state = read
  }
  assert.equal(reads, 0, 'a page view inside the pause reads nothing')
  assert.deepEqual([(await getBooking(b.code))!.callTries, fakeEscrowControl.mined.filter((m) => m.op === 'void').length], [1, 1])
  // Hourly sweeps, far past every old retry limit and the payout.
  for (let h = 1; h < 40; h++) {
    fakeEscrowControl.setClock(() => plus(off, h * H))
    await sweep(plus(off, h * H), { provider: noX })
  }
  const s = (await getBooking(b.code))!
  assert.deepEqual([s.state, s.callDecision!.to, s.callTries, s.pendingTx], ['live', 'refunded', 40, null])
  assert.equal((await sql`select 1 from booking_events where booking_id = ${b.id} and kind = 'needs_owner'`).length, 1)
  let late = plus(off, 40 * H)
  const [item] = await bookingsNeedingOwner(late)
  assert.deepEqual([item.why, item.canRelease, item.canRefund], ['overdue', false, true])
  assert.deepEqual(money(), HELD)
  // The chain is back: the next failure is the last one.
  fakeEscrowControl.failNext('state', RPC(), 1)
  await sweep(late, { provider: noX })
  late = plus(late, H)
  fakeEscrowControl.setClock(() => late)
  await sweep(late, { provider: noX })
  assert.equal((await getBooking(b.code))!.state, 'refunded')
  assert.deepEqual(money(), BACK)
})

test('a refund that landed but can\'t be read back counts one try, however many page views', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const off = plus(t, D)
  fakeEscrowControl.slowNext('void')
  good(await doAt(off, b.code, ANA, 'call_off'))
  fakeEscrowControl.mineNext()
  fakeEscrowControl.failNext('state', RPC(), 999)
  for (let i = 0; i < 20; i++) await settleAt(plus(off, i * 1000), b.code)
  assert.equal((await getBooking(b.code))!.callTries, 1)
  fakeEscrowControl.clearFailures()
  assert.equal((await settleAt(plus(off, H), b.code)).state, 'refunded')
  assert.deepEqual(money(), BACK)
})

/** The node has not seen the payment yet. */
const BEHIND = () => ({ collected: false, capturable: 0n, refundable: 0n })

test('a node that has not seen the payment yet never turns into a refund that did not happen', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  fakeEscrowControl.staleReads(BEHIND)
  const off = good(await doAt(plus(t, M), b.code, ANA, 'call_off'))
  assert.deepEqual([off.state, off.callDecision!.to, off.callTries], ['funded', 'refunded', 1])
  assert.deepEqual(money(), HELD)
  fakeEscrowControl.staleReads(null)
  assert.equal((await settleAt(plus(t, H), b.code)).state, 'refunded')
  assert.deepEqual(money(), BACK)
  // The same for a post, on the owner's refund.
  const p = await seedRequest({ creatorId: ana, founderId: ben, format: 'post', priceCents: 20000, now: t })
  await seedAccept(p.code, ANA.xUserId, WALLET, t)
  await seedPayment(p.code, t, { payer: PAYER })
  fakeEscrowControl.setClock(() => t)
  good(await authorizeAndFund(p.code, BEN.xUserId, SIG, PAYER, t))
  const due = plus((await getBooking(p.code))!.dueAt!, D)
  fakeEscrowControl.staleReads(BEHIND)
  assert.equal((await settleAt(due, p.code)).state, 'funded')
  fakeEscrowControl.staleReads(null)
  assert.equal((await settleAt(due, p.code)).state, 'missed')
  assert.deepEqual([money().payer, money().voids], [0n, 2])
})

test('a payment that landed but was never recorded is not lapsed on a read that is behind', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  await seedPayment(b.code, t, { payer: PAYER })
  fakeEscrowControl.setClock(() => t)
  fakeEscrowControl.slowNext('authorize')
  assert.ok('error' in (await authorizeAndFund(b.code, BEN.xUserId, SIG, PAYER, t)))
  fakeEscrowControl.mineNext()
  fakeEscrowControl.staleReads(BEHIND)
  assert.equal((await settleAt(plus(t, 3 * D), b.code)).state, 'accepted')
  fakeEscrowControl.staleReads(null)
  assert.equal((await settleAt(plus(t, 3 * D + H), b.code)).state, 'funded')
})

test('a call whose remainder void fails after the payout keeps trying it', db, async () => {
  const t = clockNow()
  const b = await live(t)
  // A call never pays less than it holds; a lower total is seeded so the remainder exists.
  await sql`update bookings set price_cents = 10000, fee_cents = 2500, total_cents = 12500 where id = ${b.id}`
  fakeEscrowControl.failNext('void', RPC(), 1)
  const r = await settleAt(plus(t, PAYOUT), b.code)
  assert.deepEqual([r.state, r.pendingTx?.effect], ['released', 'void_rest'])
  assert.equal((await settleAt(plus(t, PAYOUT + H), b.code)).pendingTx, null)
  assert.deepEqual([money().person, money().fee, money().payer, money().voids], [usdc(10000), usdc(2500), -usdc(12500), 1])
})

test('moved far away, then cancelled: the refund still waits for the first time to pass', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const now = plus(t, CALL - 30 * H)
  good(await doAt(now, b.code, BEN, 'set_time', { callAt: plus(t, CALL + 9 * D) }))
  assert.equal(good(await doAt(plus(now, M), b.code, BEN, 'call_off')).callDecision!.dueAt, plus(t, PAYOUT).toISOString())
  assert.equal((await settleAt(plus(t, PAYOUT - 1), b.code)).state, 'live')
  assert.deepEqual(money(), HELD)
  assert.equal((await settleAt(plus(t, PAYOUT), b.code)).state, 'refunded')
  assert.deepEqual(money(), BACK)
})

// ---- the owner's 7 days ----

const alerts = async (code: string) => (await sql`select title, dedupe_key, email->>'subject' as subject from notifications where booking_code = ${code} and kind = 'owner_alert' and user_x_id = ${OWNER.xUserId} order by id`).map((r) => String(r.dedupe_key).split(':').at(-1))

test('a turn that starts only by time passing: alerts at once and on days 3, 5 and 6, then a full refund', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  good(await doAt(plus(t, H), b.code, ANA, 'set_time', { callAt: plus(t, CALL) }))
  good(await doAt(plus(t, CALL), b.code, ANA, 'report', { report: 'no_show' }))
  const turn = plus(t, CALL + D)
  const at = async (ms: number) => {
    fakeEscrowControl.setClock(() => plus(turn, ms))
    // Twice, as a rerun cron would.
    await sweep(plus(turn, ms), { provider: noX })
    await sweep(plus(turn, ms), { provider: noX })
    return alerts(b.code)
  }
  assert.deepEqual(await at(-1), [])
  assert.deepEqual(await at(0), ['day0'])
  assert.deepEqual(await at(3 * D - 1), ['day0'])
  assert.deepEqual(await at(3 * D), ['day0', 'day3'])
  assert.deepEqual(await at(5 * D), ['day0', 'day3', 'day5'])
  assert.deepEqual(await at(6 * D), ['day0', 'day3', 'day5', 'day6'])
  good(await doAt(plus(turn, 6 * D), b.code, ANA, 'add_note', { note: 'I waited' }))
  assert.deepEqual(await doAt(plus(turn, 6 * D), b.code, EVE, 'add_note', { note: 'Me too' }), NOT_YOU)
  assert.ok((await bookingsNeedingOwner(plus(turn, 6 * D)))[0].sides!.includes('The person added: "I waited"'))
  assert.equal((await settleAt(plus(turn, 7 * D - 1), b.code)).state, 'flagged')
  assert.deepEqual(money(), HELD)
  assert.equal((await at(7 * D)).length, 4)
  assert.equal((await getBooking(b.code))!.state, 'refunded')
  assert.deepEqual(money(), BACK)
})

test('a page view can start the turn too, and the owner is told right then; after a stopped cron, once', db, async () => {
  const t = clockNow()
  const b = await reported(t, ANA, 'other')
  assert.deepEqual(await alerts(b.code), ['day0'])
  const c = await funded(t)
  good(await doAt(plus(t, D), c.code, ANA, 'had_call'))
  // The answer time passed days ago and nothing ran: the owner still gets their whole 7 days.
  const late = plus(t, 9 * D)
  const seen = await settleAt(late, c.code)
  assert.deepEqual([seen.state, seen.callOwnerSince], ['flagged', late])
  assert.deepEqual(await alerts(c.code), ['day0'])
  fakeEscrowControl.setClock(() => plus(late, 5 * D + H))
  await sweep(plus(late, 5 * D + H), { provider: noX })
  assert.deepEqual(await alerts(c.code), ['day0', 'day5'])
})

test('each decision that keeps failing alerts the owner again, not once per booking for good', db, async () => {
  const t = clockNow()
  const b = await reported(t, ANA, 'other')
  fakeEscrowControl.failNext('capture', RPC(), 999)
  fakeEscrowControl.failNext('void', RPC(), 999)
  const from = plus(t, CALL + 2 * H)
  const fail = async (start: Date) => {
    for (let h = 0; h < 6; h++) {
      fakeEscrowControl.setClock(() => plus(start, h * H))
      await sweep(plus(start, h * H), { provider: noX })
    }
  }
  fakeEscrowControl.setClock(() => from)
  assert.deepEqual(await ownerRelease(b.code, OWNER.xUserId, from), { ok: true })
  await fail(plus(from, H))
  assert.equal((await alerts(b.code)).length, 2)
  // They refund it instead: a new decision, and its failures are told too.
  assert.deepEqual(await ownerRefund(b.code, OWNER.xUserId, plus(from, 8 * H)), { ok: true })
  await fail(plus(from, 9 * H))
  assert.equal((await alerts(b.code)).length, 3)
  await fail(plus(from, 15 * H + 3 * D))
  assert.deepEqual((await alerts(b.code)).at(-1), 'day3')
  assert.deepEqual(money(), HELD)
})

test('the decision is committed before anything is sent', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const send = fakeEscrowControl.escrow.state
  let seen: unknown = 'no read'
  fakeEscrowControl.escrow.state = async (...a: Parameters<typeof send>) => {
    // Another connection sees it while the settlement's own transaction is still open.
    seen = (await sql`select call_decision->>'to' as d from bookings where id = ${b.id}`)[0].d
    return send.apply(fakeEscrowControl.escrow, a)
  }
  try {
    assert.equal((await settleAt(plus(t, PAYOUT), b.code)).state, 'released')
  } finally {
    fakeEscrowControl.escrow.state = send
  }
  assert.equal(seen, 'released')
})

// ---- nothing post-shaped ----

test('no post check, flag or submission touches a call', db, async () => {
  const t = clockNow()
  const f = await funded(t)
  const url = 'https://x.com/ana/status/1870000000000000001'
  assert.deepEqual(await checkPost(f, url, { provider: noX, now: t }), CANT)
  assert.deepEqual(await submitPost(f.code, ANA, url, t), CANT)
  assert.equal(await verifySubmitted(f.code, { provider: noX, now: t }), 'none')
  assert.deepEqual(await creatorNeedsYou(ANA.xUserId, t), [])
  const l = await live(t)
  assert.equal(await rereadPost({ ...l, postId: '1' }, { provider: noX, now: t }), 'unknown')
  assert.deepEqual(await flagBooking(l.code, BEN.xUserId, 'deleted', undefined, plus(t, CALL + H)), CANT)
  assert.deepEqual(await flagBooking(l.code, BEN.xUserId, 'no_show', undefined, plus(t, CALL + H)), { error: 'Pick what is wrong.' })
})

test('a call has no public receipt', db, async () => {
  const t = clockNow()
  const b = await live(t)
  good(await doAt(plus(t, CALL), b.code, BEN, 'confirm'))
  assert.equal(await publicViewFor(b.code), null)
  assert.equal(await receiptFor(b.code), null)
})

test('a call never sends a notice worded for a post: only its own', db, async () => {
  const t = clockNow()
  const a = await reported(t, BEN)
  await settleAt(plus(t, CALL + 26 * H), a.code)
  const m = await funded(t)
  await remindDue(plus(t, 14 * D - H))
  await settleAt(plus(t, 14 * D), m.code)
  const c = await live(t)
  await settleAt(plus(t, PAYOUT), c.code)
  await request(t)
  await remindDue(plus(t, 71 * H))
  await notify('requested', c)
  await notificationsIdle()
  assert.deepEqual(sent.filter((k) => k !== 'requested'), [])
  assert.equal(sent.length, 1, 'only the direct call above')
  const all = await sql`select kind, title, body from notifications`
  assert.ok(all.length > 5 && all.every((n) => /^call_/.test(n.kind) && !/\bpost\b/i.test(n.title)), JSON.stringify(all))
  assert.equal(noticeKind('clock', 'live', 'released', 'call'), null)
  assert.equal(noticeKind('clock', 'live', 'released', 'post'), 'paid')
  // The founder's side of an unanswered counter states the call's own total.
  const n = noticeCopy('lapsed', { booking: { ...c, state: 'lapsed', counter: { priceCents: 30000, dueAt: null, answer: null } }, founder: { name: 'Ben', handle: 'ben' }, creator: { name: 'Ana', handle: 'ana' } }, 'founder')
  assert.equal(n.amount, '$375')
})

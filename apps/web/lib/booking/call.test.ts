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
import { acceptRequest, counterRequest, takeCounter } from './request'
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
async function live(t: Date, priceCents = 20000): Promise<Booking> {
  const b = await funded(t, priceCents)
  return good(await doAt(plus(t, H), b.code, BEN, 'set_time', { callAt: plus(t, CALL) }))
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
  const b = good(await acceptRequest((await request(t)).code, ANA.xUserId, { dueAt: '' }, t))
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
  assert.deepEqual(await counterRequest(r.code, ANA.xUserId, { dueAt: '2027-02-01' }, t), { error: 'Pick another price.' })
  good(await counterRequest(r.code, ANA.xUserId, { priceCents: 30001 }, t))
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

test('called off: the person until it starts, the founder until 24h before, before a time is picked too', db, async () => {
  const t = clockNow()
  for (const [who, make, ms] of [
    [ANA, funded, H],
    [BEN, funded, H],
    [ANA, live, CALL - 1],
    [BEN, live, CALL - 24 * H],
  ] as const) {
    fakeEscrowControl.reset()
    await sql`delete from operator_txs`
    const b = await make(t)
    assert.deepEqual(await doAt(plus(t, ms), b.code, EVE, 'call_off'), NOT_YOU)
    assert.equal(good(await doAt(plus(t, ms), b.code, who, 'call_off')).state, 'refunded')
    assert.deepEqual(money(), BACK)
    await closed(b.code, plus(t, ms))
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

test('disputed: no clock moves it, the owner sees both sides and releases or refunds once', db, async () => {
  const t = clockNow()
  for (const [decide, want, state] of [
    [ownerRelease, PAID, 'released'],
    [ownerRefund, BACK, 'refunded'],
  ] as const) {
    fakeEscrowControl.reset()
    await sql`delete from operator_txs`
    const b = await reported(t, BEN)
    good(await doAt(plus(t, CALL + 2 * H), b.code, ANA, 'answer_report', { answer: 'disagree', note: 'I was there' }))
    const late = plus(t, CALL + 10 * D)
    fakeEscrowControl.setClock(() => late)
    await sweep(late, { provider: noX })
    assert.equal((await getBooking(b.code))!.state, 'flagged')
    assert.deepEqual(money(), HELD)
    const [item] = await bookingsNeedingOwner(late)
    assert.deepEqual([item.code, item.why, item.note, item.canRelease, item.canRefund], [b.code, 'flagged', 'No-show: Waited 10 minutes', true, true])
    assert.deepEqual([item.report!.by, item.report!.note, item.report!.answer, item.report!.answerNote], ['founder', 'Waited 10 minutes', 'disagree', 'I was there'])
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
  assert.equal((await settleAt(plus(t, 20 * D), b.code)).state, 'flagged')
  fakeEscrowControl.setClock(() => plus(t, 20 * D))
  assert.deepEqual(await ownerRefund(b.code, OWNER.xUserId, plus(t, 20 * D)), { ok: true })
  assert.deepEqual(money(), BACK)
})

test('the longest path still pays on chain: last time, last report, last answer, a week for the owner', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  good(await doAt(t, b.code, BEN, 'set_time', { callAt: plus(t, 30 * D) }))
  const last = plus(t, 30 * D + 15 * M + 24 * H - 1)
  good(await doAt(last, b.code, ANA, 'report', { report: 'no_show' }))
  good(await doAt(plus(last, 24 * H - 1), b.code, BEN, 'answer_report', { answer: 'disagree' }))
  const end = plus(last, 8 * D)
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
    const end = (await getBooking(b.code))!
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
  assert.ok('error' in (await doAt(plus(t, CALL + 2 * H), b.code, ANA, 'answer_report', { answer: 'agree', note: 'Sorry' })))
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
  const late = plus(t, PAYOUT + 3 * D)
  fakeEscrowControl.setClock(() => late)
  await sweep(late, { provider: noX })
  const items = await bookingsNeedingOwner(late)
  assert.deepEqual(items.map((i) => [i.code, i.why, i.note, i.canRefund]).sort(), [
    [b.code, 'overdue', 'Payout waiting. The sweep has not finished it.', true],
    [f.code, 'flagged', 'No-show: Waited 10 minutes', true],
  ].sort())
  assert.deepEqual(await ownerRefund(b.code, OWNER.xUserId, late), { ok: true })
  assert.deepEqual(await ownerRefund(f.code, OWNER.xUserId, late), { ok: true })
  assert.deepEqual([money().captures, money().voids, money().payer], [0, 2, 0n])
})

// ---- changing the time ----

test('the time: the founder picks first, either moves it, the payout follows', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  assert.ok('error' in (await doAt(plus(t, H), b.code, ANA, 'set_time', { callAt: plus(t, 2 * D) })))
  assert.deepEqual(await doAt(plus(t, H), b.code, EVE, 'set_time', { callAt: plus(t, 2 * D) }), NOT_YOU)
  good(await doAt(plus(t, H), b.code, BEN, 'set_time', { callAt: plus(t, 2 * D) }))
  // Inside its last 24h the founder can neither move it nor call it off; the person can move it, a day out at least.
  assert.ok('error' in (await doAt(plus(t, D + 1), b.code, BEN, 'set_time', { callAt: plus(t, 9 * D) })))
  assert.ok('error' in (await doAt(plus(t, D + 1), b.code, BEN, 'call_off')))
  assert.ok('error' in (await doAt(plus(t, D + 1), b.code, ANA, 'set_time', { callAt: plus(t, D + 5 * M) })))
  const m = good(await doAt(plus(t, D + H), b.code, ANA, 'set_time', { callAt: plus(t, 6 * D) }))
  assert.deepEqual([m.callAt, m.flagBy, m.callOffBy], [plus(t, 6 * D), plus(t, 7 * D + 15 * M), plus(t, 6 * D)])
  assert.equal((await settleAt(plus(t, 3 * D + H), b.code)).state, 'live')
  assert.deepEqual(money(), HELD)
  assert.equal(good(await doAt(plus(t, 6 * D - 1), b.code, BEN, 'call_off')).state, 'refunded')
  assert.deepEqual(money(), BACK)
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

test('a call sends no notice yet: every one is worded for a post', db, async () => {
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
  assert.equal((await sql`select 1 from notifications`).length, 0)
  assert.equal(noticeKind('clock', 'live', 'released', 'call'), null)
  assert.equal(noticeKind('clock', 'live', 'released', 'post'), 'paid')
  // The founder's side of an unanswered counter states the call's own total.
  const n = noticeCopy('lapsed', { booking: { ...c, state: 'lapsed', counter: { priceCents: 30000, dueAt: null, answer: null } }, founder: { name: 'Ben', handle: 'ben' }, creator: { name: 'Ana', handle: 'ana' } }, 'founder')
  assert.equal(n.amount, '$375')
})

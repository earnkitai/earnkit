import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zeroAddress } from 'viem'
import { feeRule, FORMATS_ON_SALE, type Format } from '../formats'
import { AUTHORIZATION_SECONDS, buildPaymentInfo, PRE_APPROVAL_SECONDS, usdcUnits } from '../chain/payment-info'
import {
  apply,
  CALL_AHEAD_MS,
  CALL_ANSWER_MS,
  CALL_OWNER_MS,
  CALL_PAYOUT_MS,
  CALL_PICK_MS,
  confirmSubmitted,
  feeCents,
  liveOverdue,
  nextOnClock,
  PAID_OUT,
  paymentWindowOk,
  payWindowEnd,
  type Applied,
  type Booking,
  type EventInput,
} from './machine'
import { statusOf } from './status'

/** v8.0 calls: every row of the state table and every clock, on the pure machine. */

const M = 60_000
const H = 3600_000
const D = 24 * H
const T0 = new Date('2027-01-04T12:00:00Z')
const at = (ms: number) => new Date(T0.getTime() + ms)
const PERSON_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const
const CANT = { error: "This booking can't do that now." }
const MOVED = { error: 'This booking has moved on. Refresh to see where it is.' }

/** A $200 call asked for at T0. */
function requested(over: Partial<Booking> = {}): Booking {
  return {
    id: 1, code: 'abcdefghij', creatorId: 1, founderId: 2, format: 'call', brief: 'Ten minutes on pricing', link: null, mustTag: null,
    targetPostId: null, targetUrl: null, preferredAt: null, priceCents: 20000, feeCents: 5000, totalCents: 25000, feeWaived: false,
    state: 'requested', counter: null, receiver: null, paymentBuiltAt: null, flagReason: null, postRecheckedAt: null, postGoneAt: null,
    fundedAt: null, replyBy: at(72 * H), unclaimed: false, dueAt: null, acceptedAt: null, liveAt: null, flagBy: null, releasedAt: null,
    closedAt: null, liveUrl: null, postId: null, postText: null, postedAt: null, postSubmittedUrl: null, postSubmittedAt: null,
    postRejectReason: null, dueBeforeGrace: null, payer: null, paymentInfo: null, salt: null, authTx: null, captureTx: null, voidTx: null,
    pendingTx: null, pendingNonce: null, declineReason: null, flagNote: null, impressions: null, impressionsD7: null,
    callTopic: 'feedback', callAt: null, callOffBy: null, callReport: null, createdAt: T0, updatedAt: T0, ...over,
  }
}
const pi = buildPaymentInfo({ payer: PAYER, receiver: PERSON_WALLET, totalCents: 25000, salt: 1n, now: T0, maxFeeBps: 2000 })
function ok(r: Applied | { error: string }): Applied {
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  return r
}
const step = (b: Booking, r: Applied): Booking => ({ ...b, ...r.patch, state: r.state })
const go = (b: Booking, e: Parameters<typeof apply>[1], now: Date, i: EventInput = {}) => step(b, ok(apply(b, e, now, i)))
const accepted = () => go(requested(), 'accept', T0, { receiver: PERSON_WALLET })
/** Paid at T0. */
const funded = () => go({ ...accepted(), payer: PAYER, paymentInfo: pi, salt: '1', paymentBuiltAt: T0 }, 'authorized', T0)
/** Paid at T0, the founder picked T0 + 5d. */
const CALL = 5 * D
const live = () => go(funded(), 'set_time', at(H), { by: 'founder', callAt: at(CALL) })
const PAYOUT = CALL + 15 * M + 24 * H
const noShow = (by: 'creator' | 'founder', ms = CALL + H) => go(live(), 'report', at(ms), { by, report: 'no_show', note: 'Waited 10 minutes' })

test('fee rule: a call is 25% on top with a 2000 bps cap, every other format 10% and 1000', () => {
  assert.deepEqual(feeRule('call'), { feeBps: 2500, maxFeeBps: 2000 })
  for (const f of ['post', 'video', 'podcast', 'reply', 'quote'] as Format[]) assert.deepEqual(feeRule(f), { feeBps: 1000, maxFeeBps: 1000 })
  assert.ok(!(FORMATS_ON_SALE as readonly string[]).includes('call'))
  assert.equal(feeCents(20000, false, 'call'), 5000)
  assert.equal(feeCents(20000, false, 'post'), 2000)
  // A call is never free: the waiver does nothing.
  assert.equal(feeCents(20000, true, 'call'), 5000)
  assert.equal(feeCents(20000, true, 'post'), 0)
  assert.throws(() => feeCents(99, false, 'call'))
})

test('the fee fits the escrow cap for every price from $1 to $1,000 in cents, and at the top', () => {
  const fits = (p: number, f: Format) => {
    const fee = feeCents(p, false, f)
    // The contract's own arithmetic, in USDC units.
    const cap = (usdcUnits(p + fee) * BigInt(feeRule(f).maxFeeBps)) / 10_000n
    if (usdcUnits(fee) > cap) assert.fail(`${f} ${p}: ${fee} over the cap`)
    return fee
  }
  const prices = Array.from({ length: 100_000 - 100 + 1 }, (_, i) => i + 100)
  for (const p of [...prices, 99_999_99, 100_000_00]) {
    // 25% on top is exactly 20% of the total, so a part cent is always dropped, never rounded up.
    if (fits(p, 'call') !== Math.floor(p / 4)) assert.fail(`call ${p}`)
    if (fits(p, 'post') !== Math.round(p / 10)) assert.fail(`post ${p}`)
  }
})

test('requested: 72h, then expired; yes needs a wallet and no date', () => {
  assert.equal(nextOnClock(requested(), at(72 * H - 1)), null)
  assert.deepEqual(nextOnClock(requested(), at(72 * H)), { state: 'expired' })
  assert.deepEqual(apply(requested(), 'accept', T0, {}), { error: 'Add a payout wallet.' })
  const b = accepted()
  assert.equal(b.state, 'accepted')
  assert.equal(b.dueAt, null)
  assert.deepEqual(b.replyBy, at(48 * H))
  assert.deepEqual(nextOnClock(b, at(48 * H)), { state: 'lapsed', effect: 'void' })
  assert.equal(go(requested(), 'decline', T0, { reason: 'Not a fit' }).state, 'declined')
})

test('countered: one other price, no date, 48h; the taken price carries the 25% fee', () => {
  const c = (i: EventInput, b = requested()) => apply(b, 'counter', T0, { receiver: PERSON_WALLET, ...i })
  assert.deepEqual(c({}), { error: 'Pick another price.' })
  assert.deepEqual(c({ dueAt: at(10 * D) }), { error: 'Pick another price.' })
  assert.deepEqual(c({ priceCents: 20000 }), { error: 'Pick another price.' })
  assert.deepEqual(c({ priceCents: 4999 }), { error: 'Pick a price of $50 or more.' })
  assert.deepEqual(c({ priceCents: 100_000_01 }), { error: 'Pick a price of $100,000 or less.' })
  const b = step(requested(), ok(c({ priceCents: 30000, dueAt: at(10 * D) })))
  assert.equal(b.counter!.dueAt, null)
  assert.deepEqual(nextOnClock(b, at(48 * H)), { state: 'lapsed' })
  assert.deepEqual(apply({ ...requested(), counter: b.counter }, 'counter', T0, { priceCents: 1, receiver: PERSON_WALLET }), { error: 'One counter per request.' })
  const t = go(b, 'take_counter', at(H))
  assert.deepEqual([t.state, t.priceCents, t.feeCents, t.totalCents, t.dueAt], ['accepted', 30000, 7500, 37500, null])
  assert.equal(go(b, 'refuse_counter', at(H)).state, 'cancelled')
})

test('funded with no time: 14 days, then missed with a full refund', () => {
  const b = funded()
  assert.deepEqual(b.dueAt, at(CALL_PICK_MS))
  assert.equal(CALL_PICK_MS, 14 * D)
  assert.equal(nextOnClock(b, at(14 * D - 1)), null)
  assert.deepEqual(nextOnClock(b, at(14 * D)), { state: 'missed', effect: 'void' })
  assert.deepEqual(apply(b, 'set_time', at(14 * D), { by: 'founder', callAt: at(15 * D) }), MOVED)
})

test('set_time: the founder picks first, in the future, at most 30 days after paying', () => {
  const b = funded()
  const set = (callAt: Date | undefined, now = at(H), by: 'founder' | 'creator' = 'founder') => apply(b, 'set_time', now, { by, callAt })
  assert.deepEqual(set(undefined), { error: 'Pick a time.' })
  assert.deepEqual(set(new Date(NaN)), { error: 'Pick a time.' })
  assert.deepEqual(set(at(H)), { error: 'Pick a time in the future.' })
  assert.deepEqual(set(at(30 * D + 1)), { error: 'Pick a time within 30 days of the payment.' })
  assert.deepEqual(set(at(5 * D), at(H), 'creator'), { error: 'The person who booked picks the first time.' })
  assert.deepEqual(apply(b, 'set_time', at(H), { callAt: at(5 * D) }), CANT)
  const l = step(b, ok(set(at(30 * D))))
  assert.equal(l.state, 'live')
  assert.deepEqual(l.callAt, at(30 * D))
  assert.deepEqual(l.flagBy, at(30 * D + 15 * M + 24 * H))
  assert.deepEqual(l.callOffBy, at(29 * D))
})

test('set_time: the founder moves it until 24h before, the person until it starts, to at least 24h away', () => {
  const b = live()
  const late = { error: "It's less than 24 hours away, so you can't move it now." }
  const cutoff = CALL - 24 * H
  const f = go(b, 'set_time', at(cutoff), { by: 'founder', callAt: at(20 * D) })
  assert.deepEqual([f.state, f.callAt, f.flagBy, f.callOffBy], ['live', at(20 * D), at(21 * D + 15 * M), at(19 * D)])
  assert.deepEqual(apply(b, 'set_time', at(cutoff + 1), { by: 'founder', callAt: at(20 * D) }), late)
  const soon = { error: 'Pick a time at least 24 hours from now.' }
  for (const now of [D, cutoff + 1, CALL - 1]) {
    assert.deepEqual(apply(b, 'set_time', at(now), { by: 'creator', callAt: at(now + 24 * H - 1) }), soon)
    const p = go(b, 'set_time', at(now), { by: 'creator', callAt: at(now + 24 * H) })
    // Whatever they pick, the founder may call it off until it starts.
    assert.deepEqual([p.callAt, p.callOffBy, p.flagBy], [at(now + 24 * H), at(now + 24 * H), at(now + 48 * H + 15 * M)])
  }
  for (const by of ['creator', 'founder'] as const) {
    assert.deepEqual(apply(b, 'set_time', at(CALL), { by, callAt: at(20 * D) }), { error: 'This call has already started.' })
    assert.deepEqual(apply(b, 'set_time', at(D), { by, callAt: at(30 * D + 1) }), { error: 'Pick a time within 30 days of the payment.' })
  }
})

test('with under 24h left of the 30 days, the person can only call it off', () => {
  const b = go(funded(), 'set_time', at(H), { by: 'founder', callAt: at(30 * D) })
  assert.equal(go(b, 'set_time', at(29 * D), { by: 'creator', callAt: at(30 * D) }).state, 'live')
  for (const t of [at(30 * D), at(30 * D + H), at(31 * D)])
    assert.deepEqual(apply(b, 'set_time', at(29 * D + 1), { by: 'creator', callAt: t }), { error: "There's no time left to move it. You can still call it off." })
  assert.equal(ok(apply(b, 'call_off', at(29 * D + 1), { by: 'creator' })).effect, 'void')
})

test('first pick: only the founder; under 24h away is their choice, and then only the person can call it off', () => {
  const pick = { callAt: at(H + 2 * H) }
  assert.ok('error' in apply(funded(), 'set_time', at(H), { by: 'creator', callAt: at(5 * D) }))
  const b = go(funded(), 'set_time', at(H), { by: 'founder', ...pick })
  assert.ok('error' in apply(b, 'call_off', at(H + 1), { by: 'founder' }))
  assert.ok('error' in apply(b, 'set_time', at(H + 1), { by: 'founder', callAt: at(9 * D) }))
  assert.equal(ok(apply(b, 'call_off', at(3 * H - 1), { by: 'creator' })).effect, 'void')
})

test('call_off: the person until it starts, the founder until 24h before', () => {
  for (const by of ['creator', 'founder'] as const) {
    const r = ok(apply(funded(), 'call_off', at(H), { by }))
    assert.deepEqual([r.state, r.effect], ['refunded', 'void'])
  }
  const b = live()
  assert.equal(ok(apply(b, 'call_off', at(CALL - 1), { by: 'creator' })).effect, 'void')
  assert.deepEqual(apply(b, 'call_off', at(CALL), { by: 'creator' }), { error: 'This call has already started.' })
  assert.equal(ok(apply(b, 'call_off', at(CALL - 24 * H), { by: 'founder' })).effect, 'void')
  assert.deepEqual(apply(b, 'call_off', at(CALL - 24 * H + 1), { by: 'founder' }), { error: "It's less than 24 hours away, so you can't call it off now." })
  assert.deepEqual(apply(b, 'call_off', at(H), {}), CANT)
  assert.deepEqual(apply(accepted(), 'call_off', at(H), { by: 'creator' }), CANT)
})

// ---- attacks on moving the call ----

test('attack: a founder inside the last 24h cannot push the call out to cancel it for free', () => {
  const b = live()
  const now = at(CALL - 24 * H + 1)
  assert.ok('error' in apply(b, 'call_off', now, { by: 'founder' }))
  for (const callAt of [at(CALL + 1), at(CALL + 5 * D), at(30 * D)]) assert.ok('error' in apply(b, 'set_time', now, { by: 'founder', callAt }))
})

test('attack: the person cannot pull the call to minutes away and claim a no-show', () => {
  const b = live()
  for (const ms of [1, 5 * M, 23 * H, 24 * H - 1]) assert.ok('error' in apply(b, 'set_time', at(D), { by: 'creator', callAt: at(D + ms) }))
  // The soonest they can be paid without the founder: 24h of notice, then 24h to answer.
  const m = go(b, 'set_time', at(D), { by: 'creator', callAt: at(2 * D) })
  assert.ok('error' in apply(m, 'report', at(2 * D - 1), { by: 'creator', report: 'no_show' }))
  const r = go(m, 'report', at(2 * D), { by: 'creator', report: 'no_show' })
  assert.equal(nextOnClock(r, at(3 * D - 1)), null)
  assert.equal(nextOnClock(r, at(3 * D))!.effect, 'capture')
})

test("attack: the person's move never leaves the founder a refund window of a moment", () => {
  for (const ms of [24 * H, 24 * H + 1, 3 * D]) {
    const b = go(live(), 'set_time', at(D), { by: 'creator', callAt: at(D + ms) })
    assert.equal(ok(apply(b, 'call_off', at(D + ms - 1), { by: 'founder' })).state, 'refunded')
    assert.deepEqual(apply(b, 'call_off', at(D + ms), { by: 'founder' }), { error: 'This call has already started.' })
  }
})

test('chains: a founder move after the person\'s puts the 24h cutoff back, and a closed window stays closed', () => {
  // The person moves it to T; the founder, 2h before T, may still move it, once.
  const p = go(live(), 'set_time', at(D), { by: 'creator', callAt: at(4 * D) })
  const f = go(p, 'set_time', at(4 * D - 2 * H), { by: 'founder', callAt: at(4 * D + H) })
  assert.deepEqual(f.callOffBy, at(3 * D + H))
  assert.ok('error' in apply(f, 'call_off', at(4 * D - 2 * H + 1), { by: 'founder' }))
  assert.ok('error' in apply(f, 'set_time', at(4 * D - 2 * H + 1), { by: 'founder', callAt: at(9 * D) }))
  // Only the person's own later move opens it again.
  const again = go(f, 'set_time', at(4 * D), { by: 'creator', callAt: at(5 * D) })
  assert.equal(ok(apply(again, 'call_off', at(5 * D - 1), { by: 'founder' })).state, 'refunded')
})

test('live: the payout comes 15 min + 24h after the call, with no post read', () => {
  const b = live()
  assert.equal(CALL_PAYOUT_MS, 24 * H)
  assert.deepEqual(b.flagBy, at(PAYOUT))
  assert.equal(nextOnClock(b, at(PAYOUT - 1)), null)
  assert.deepEqual(nextOnClock(b, at(PAYOUT)), { state: 'released', effect: 'capture' })
  // Whatever a post read would say changes nothing.
  assert.deepEqual(nextOnClock(b, at(PAYOUT), { post: 'gone' }), { state: 'released', effect: 'capture' })
  assert.deepEqual(nextOnClock(b, at(46 * D)), { state: 'live', error: 'escrow_expired' })
})

test('confirm: the founder releases at once, the person changes nothing, nobody before the call', () => {
  const b = live()
  assert.ok('error' in apply(b, 'confirm', at(CALL - 1), { by: 'founder' }))
  const f = ok(apply(b, 'confirm', at(CALL), { by: 'founder' }))
  assert.deepEqual([f.state, f.effect], ['released', 'capture'])
  assert.deepEqual(ok(apply(b, 'confirm', at(CALL), { by: 'creator' })), { state: 'live', patch: {} })
  assert.deepEqual(apply(b, 'confirm', at(CALL), {}), CANT)
  assert.deepEqual(apply(noShow('founder'), 'confirm', at(CALL + 2 * H), { by: 'founder' }), CANT)
})

test('report: from the call until the payout, by either side, once', () => {
  const b = live()
  for (const by of ['creator', 'founder'] as const) {
    assert.deepEqual(apply(b, 'report', at(CALL - 1), { by, report: 'no_show' }), { error: "The call hasn't started yet." })
    assert.deepEqual(apply(b, 'report', at(PAYOUT), { by, report: 'no_show' }), MOVED)
    assert.deepEqual(apply(b, 'report', at(CALL), { by }), { error: 'Pick what went wrong.' })
    assert.deepEqual(apply(b, 'report', at(CALL), { by, report: 'no_show', note: 'x'.repeat(501) }), { error: 'Keep the note under 500 characters.' })
    const r = go(b, 'report', at(PAYOUT - 1), { by, report: 'no_show', note: ' Nobody came ' })
    assert.equal(r.state, 'flagged')
    assert.equal(r.flagReason, 'no_show')
    assert.deepEqual(r.callReport, { by, reason: 'no_show', note: 'Nobody came', at: at(PAYOUT - 1).toISOString(), answerBy: at(PAYOUT - 1 + 24 * H).toISOString(), answer: null, answeredAt: null, answerNote: null })
    assert.deepEqual(apply(r, 'report', at(PAYOUT), { by, report: 'other' }), CANT)
  }
  assert.deepEqual(apply({ ...b, state: 'released' }, 'report', at(CALL), { by: 'founder', report: 'no_show' }), { error: PAID_OUT })
  assert.deepEqual(apply(b, 'report', at(CALL), { report: 'no_show' }), CANT)
})

test("no-show unanswered for 24h: a founder's report refunds, a person's report pays out", () => {
  const f = noShow('founder')
  const by = CALL + H + CALL_ANSWER_MS
  assert.equal(nextOnClock(f, at(by - 1)), null)
  assert.deepEqual(nextOnClock(f, at(by)), { state: 'refunded', effect: 'void' })
  assert.deepEqual(nextOnClock(noShow('creator'), at(by)), { state: 'released', effect: 'capture' })
  // Past the authorization a capture is impossible: the owner decides (a refund still works).
  assert.deepEqual(nextOnClock(noShow('creator'), at(46 * D)), { state: 'flagged', error: 'escrow_expired' })
  assert.deepEqual(nextOnClock(f, at(46 * D)), { state: 'refunded', effect: 'void' })
  const expired = { ...noShow('creator'), paymentInfo: { ...pi, authorizationExpiry: at(CALL + 2 * H).getTime() / 1000 } }
  assert.deepEqual(apply(expired, 'answer_report', at(CALL + 3 * H), { by: 'founder', answer: 'agree' }), { error: 'The escrow authorization has expired, so this can only be refunded.' })
})

test('answer_report: agree settles it, disagree leaves it to the owner, only the other side, only in time', () => {
  const t = at(CALL + 2 * H)
  for (const by of ['founder', 'creator'] as const) {
    const other = by === 'founder' ? 'creator' : 'founder'
    const b = noShow(by)
    assert.deepEqual(apply(b, 'answer_report', t, { by, answer: 'agree' }), { error: "You can't do that on this booking." })
    assert.deepEqual(apply(b, 'answer_report', t, { by: other }), { error: 'Pick an answer.' })
    const yes = ok(apply(b, 'answer_report', t, { by: other, answer: 'agree' }))
    assert.deepEqual([yes.state, yes.effect], by === 'founder' ? ['refunded', 'void'] : ['released', 'capture'])
    const no = go(b, 'answer_report', t, { by: other, answer: 'disagree', note: 'I was there' })
    assert.equal(no.state, 'flagged')
    assert.deepEqual([no.callReport!.answer, no.callReport!.answerNote, no.callReport!.answeredAt], ['disagree', 'I was there', t.toISOString()])
    // No clock moves it now, and it is answered once.
    assert.equal(nextOnClock(no, at(40 * D)), null)
    assert.deepEqual(apply(no, 'answer_report', t, { by: other, answer: 'agree' }), CANT)
    assert.deepEqual([ok(apply(no, 'release', t)).effect, ok(apply(no, 'refund', t)).effect], ['capture', 'void'])
    assert.deepEqual(apply(b, 'answer_report', at(CALL + H + 24 * H), { by: other, answer: 'disagree' }), MOVED)
  }
})

test('something else went wrong: straight to the owner, no clock, no answer', () => {
  const b = go(live(), 'report', at(CALL), { by: 'founder', report: 'other', note: 'Wrong person' })
  assert.deepEqual([b.state, b.flagReason, b.callReport!.answerBy], ['flagged', 'other', null])
  assert.equal(nextOnClock(b, at(40 * D)), null)
  assert.deepEqual(apply(b, 'answer_report', at(CALL + H), { by: 'creator', answer: 'agree' }), CANT)
  assert.equal(ok(apply(b, 'refund', at(6 * D))).effect, 'void')
})

test('the owner can still decide when a clock is due but its write keeps failing', () => {
  const late = at(CALL + 3 * D)
  const f = noShow('creator')
  assert.ok(nextOnClock(f, late))
  assert.equal(ok(apply(f, 'refund', late)).state, 'refunded')
  const b = live()
  assert.deepEqual(apply(b, 'refund', at(PAYOUT + H)), CANT)
  assert.ok(liveOverdue(b, at(PAYOUT + 7 * H)))
  assert.equal(ok(apply(b, 'refund', at(PAYOUT + 7 * H))).state, 'refunded')
})

test('post events never work on a call, and call events never work on a post', () => {
  assert.deepEqual(apply(funded(), 'live', at(H), { liveUrl: 'https://x.com/a/status/1', postId: '1' }), CANT)
  assert.deepEqual(apply(live(), 'flag', at(CALL), { flagReason: 'deleted' }), CANT)
  assert.deepEqual(confirmSubmitted({ ...funded(), postSubmittedUrl: 'u', postSubmittedAt: at(H) }, at(2 * H), { liveUrl: 'u', postId: '1' }), CANT)
  const post: Booking = { ...live(), format: 'post', callAt: null, callTopic: null, flagBy: at(9 * D) }
  assert.deepEqual(apply({ ...post, state: 'funded' }, 'set_time', at(H), { by: 'founder', callAt: at(5 * D) }), CANT)
  for (const e of ['call_off', 'confirm', 'report'] as const) assert.deepEqual(apply(post, e, at(8 * D), { by: 'founder', report: 'no_show' }), CANT)
  // A flagged post still never moves by itself.
  assert.equal(nextOnClock({ ...post, state: 'flagged', flagReason: 'deleted' }, at(40 * D)), null)
  assert.equal(nextOnClock({ ...noShow('founder'), format: 'post' }, at(40 * D)), null)
})

test('the 45 day authorization outlives the longest call path, with a week for the owner', () => {
  // Built at T0, paid at the last signable second, the last time allowed, reported at the last moment, answered at the last.
  const p = buildPaymentInfo({ payer: zeroAddress, receiver: PERSON_WALLET, totalCents: 25000, salt: 1n, now: T0, maxFeeBps: 2000 })
  const paidAt = at(PRE_APPROVAL_SECONDS * 1000 - 1)
  const b0 = go({ ...accepted(), payer: PAYER, paymentInfo: { ...p, payer: PAYER }, salt: '1' }, 'authorized', paidAt)
  const callAt = new Date(paidAt.getTime() + CALL_AHEAD_MS)
  const b1 = go(b0, 'set_time', paidAt, { by: 'founder', callAt })
  const reported = new Date(b1.flagBy!.getTime() - 1)
  const b2 = go(b1, 'report', reported, { by: 'creator', report: 'no_show' })
  const answered = new Date(reported.getTime() + CALL_ANSWER_MS - 1)
  const b3 = go(b2, 'answer_report', answered, { by: 'founder', answer: 'disagree' })
  const decided = new Date(answered.getTime() + CALL_OWNER_MS)
  assert.equal(ok(apply(b3, 'release', decided)).effect, 'capture')
  assert.ok(p.authorizationExpiry * 1000 > decided.getTime())
  assert.equal(AUTHORIZATION_SECONDS, 45 * 86400)
  // The check made before the money is taken covers that same path.
  assert.ok(paymentWindowOk(p, T0, payWindowEnd(b0, paidAt)!, paidAt))
  const short = Math.floor(decided.getTime() / 1000)
  assert.equal(paymentWindowOk({ ...p, authorizationExpiry: short, refundExpiry: short }, T0, payWindowEnd(b0, paidAt)!, paidAt), false)
  assert.equal(payWindowEnd({ ...b0, format: 'post', dueAt: at(9 * D) }, paidAt)!.getTime(), at(9 * D).getTime())
})

test('a payment noticed late still leaves room: the last time allowed never outruns the authorization', () => {
  const b: Booking = { ...funded(), fundedAt: at(10 * D), dueAt: at(24 * D) }
  assert.deepEqual(apply(b, 'set_time', at(10 * D), { by: 'founder', callAt: at(39 * D) }), { error: 'That is too late for this payment. Pick an earlier time.' })
  assert.equal(go(b, 'set_time', at(10 * D), { by: 'founder', callAt: at(30 * D) }).state, 'live')
})

test('a call with a time is Scheduled, never Live', () => {
  assert.equal(statusOf('live', 'call').label, 'Scheduled')
  assert.equal(statusOf('live').label, 'Live')
  assert.equal(statusOf('live', 'post').label, 'Live')
  assert.deepEqual(statusOf('funded', 'call'), statusOf('funded'))
})

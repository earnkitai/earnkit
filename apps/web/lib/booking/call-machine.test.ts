import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zeroAddress } from 'viem'
import { feeRule, FORMATS_ON_SALE, type Format } from '../formats'
import { AUTHORIZATION_SECONDS, buildPaymentInfo, PRE_APPROVAL_SECONDS, usdcUnits } from '../chain/payment-info'
import { CALL_AHEAD_MS, CALL_ANSWER_MS, CALL_OWNER_MS, CALL_PAYOUT_MS, CALL_PICK_MS, CALL_SLACK_MS, ownerTurn } from './call-rules'
import {
  apply,
  confirmSubmitted,
  feeCents,
  nextOnClock,
  PAID_OUT,
  transitionPatch,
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
const SOON = { error: 'Pick a time at least 24 hours from now.' }
const STARTED = { error: 'This call has already started.' }
const WAIT = { error: 'The other side still has time to answer.' }
const EXPIRED = { error: 'The escrow authorization has expired, so this can only be refunded.' }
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
/**
 * Runs the clocks at `now`: where the booking ends, and what was sent. A decision is always written down in a step of its
 * own before the step that sends anything.
 */
function clocks(b: Booking, now: Date): [string, string | undefined] {
  for (let i = 0; i < 3; i++) {
    const s = nextOnClock(b, now)
    if (!s || s.error) return [b.state, undefined]
    if (s.effect) {
      assert.ok(b.callDecision, 'sent without a saved decision')
      return [s.state, s.effect]
    }
    b = { ...b, ...(s.patch ?? transitionPatch(s.state, now)), state: s.state }
  }
  return assert.fail('the clocks never stop')
}
/** From `ms` it is the owner's: nothing moves for 7 days, then the founder is refunded. */
function ownersFrom(b: Booking, ms: number) {
  assert.ok(ownerTurn(b, at(ms)))
  const s = nextOnClock(b, at(ms))
  const o = s ? step(b, { state: s.state, patch: s.patch! }) : b
  assert.deepEqual([s?.effect, o.callOwnerSince, o.callDecision ?? null], [undefined, at(ms), null])
  assert.equal(nextOnClock(o, at(ms + 7 * D - 1)), null)
  assert.ok(ownerTurn(o, at(ms + 7 * D - 1)))
  assert.deepEqual(clocks(o, at(ms + 7 * D)), ['refunded', 'void'])
  for (const x of ['release', 'refund'] as const) assert.deepEqual(apply(o, x, at(ms + 7 * D)), MOVED)
}
const accepted = () => go(requested(), 'accept', T0, { receiver: PERSON_WALLET })
/** Paid at T0. */
const funded = () => go({ ...accepted(), payer: PAYER, paymentInfo: pi, salt: '1', paymentBuiltAt: T0 }, 'authorized', T0)
/** Paid at T0, the founder picked T0 + 5d. */
const CALL = 5 * D
const live = () => go(funded(), 'set_time', at(H), { by: 'founder', callAt: at(CALL) })
/** The same, moved by the person to the same time at `ms`. */
const theirs = (ms = H) => go(go(funded(), 'set_time', at(H), { by: 'founder', callAt: at(CALL - H) }), 'set_time', at(ms), { by: 'creator', callAt: at(CALL) })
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
  assert.deepEqual(clocks(b, at(14 * D)), ['missed', 'void'])
  for (const by of ['founder', 'creator'] as const) assert.deepEqual(apply(b, 'set_time', at(14 * D), { by, callAt: at(16 * D) }), MOVED)
  assert.deepEqual(apply(b, 'had_call', at(14 * D), { by: 'creator' }), MOVED)
})

test('the first time: the founder at any notice, the person at least 24h away, at most 30 days after paying', () => {
  const b = funded()
  const set = (callAt: Date | undefined, now = at(H), by: 'founder' | 'creator' = 'founder') => apply(b, 'set_time', now, { by, callAt })
  for (const by of ['founder', 'creator'] as const) {
    assert.deepEqual(set(undefined, at(H), by), { error: 'Pick a time.' })
    assert.deepEqual(set(new Date(NaN), at(H), by), { error: 'Pick a time.' })
    assert.deepEqual(set(at(H), at(H), by), { error: 'Pick a time in the future.' })
    assert.deepEqual(set(at(30 * D + 1), at(H), by), { error: 'Pick a time within 30 days of the payment.' })
  }
  assert.deepEqual(apply(b, 'set_time', at(H), { callAt: at(5 * D) }), CANT)
  const l = step(b, ok(set(at(30 * D))))
  assert.deepEqual([l.state, l.callAt, l.flagBy, l.callOffBy, l.callAgreed], ['live', at(30 * D), at(31 * D + 15 * M), at(29 * D), true])
  assert.ok('patch' in set(at(H + 1)))
  // The person's: a day's notice, the founder may cancel until it starts, and hasn't agreed to it.
  assert.deepEqual(set(at(H + D - 1), at(H), 'creator'), SOON)
  const p = step(b, ok(set(at(H + D), at(H), 'creator')))
  assert.deepEqual([p.state, p.callAt, p.callOffBy, p.callAgreed], ['live', at(H + D), at(H + D), false])
})

test('moving it: the founder until 24h before, whoever moved it last, the person until it starts, always to 24h away', () => {
  assert.deepEqual(theirs().callOffBy, at(CALL))
  for (const b of [live(), theirs()]) {
    const cutoff = CALL - 24 * H
    for (const now of [2 * H, cutoff]) {
      for (const ms of [1, M, 24 * H - 1]) assert.deepEqual(apply(b, 'set_time', at(now), { by: 'founder', callAt: at(now + ms) }), SOON)
      const to = now + 24 * H + (now === cutoff ? 1 : 0) // not the time it already has
      const f = go(b, 'set_time', at(now), { by: 'founder', callAt: at(to) })
      assert.deepEqual([f.callAt, f.flagBy, f.callOffBy, f.callAgreed], [at(to), at(to + 24 * H + 15 * M), at(to - 24 * H), true])
    }
    for (const now of [cutoff + 1, CALL - 1])
      assert.deepEqual(apply(b, 'set_time', at(now), { by: 'founder', callAt: at(20 * D) }), { error: "It's less than 24 hours away, so you can't move it now." })
    for (const now of [D, cutoff + 1, CALL - 1]) {
      assert.deepEqual(apply(b, 'set_time', at(now), { by: 'creator', callAt: at(now + 24 * H - 2) }), SOON)
      const p = go(b, 'set_time', at(now), { by: 'creator', callAt: at(now + 24 * H) })
      assert.deepEqual([p.callAt, p.callOffBy, p.flagBy, p.callAgreed], [at(now + 24 * H), at(now + 24 * H), at(now + 48 * H + 15 * M), false])
    }
    for (const by of ['creator', 'founder'] as const) {
      assert.deepEqual(apply(b, 'set_time', at(CALL), { by, callAt: at(20 * D) }), STARTED)
      assert.deepEqual(apply(b, 'set_time', at(D), { by, callAt: at(30 * D + 1) }), { error: 'Pick a time within 30 days of the payment.' })
    }
  }
})

test('with under 24h left of the 30 days nobody can move it, and it can still be called off', () => {
  const b = go(funded(), 'set_time', at(H), { by: 'founder', callAt: at(29 * D + 12 * H) })
  assert.equal(go(b, 'set_time', at(29 * D), { by: 'creator', callAt: at(30 * D) }).state, 'live')
  for (const t of [at(30 * D), at(31 * D)])
    assert.deepEqual(apply(b, 'set_time', at(29 * D + 1), { by: 'creator', callAt: t }), { error: "There's no time left to move it. You can still call it off." })
  assert.deepEqual(clocks(go(b, 'call_off', at(29 * D + 1), { by: 'creator' }), at(29 * D + 1)), ['refunded', 'void'])
})

test("call_off: the person's refunds at once; the founder's is saved and refunds after 24h", () => {
  for (const b of [funded(), live()]) {
    const p = go(b, 'call_off', at(2 * H), { by: 'creator' })
    assert.deepEqual(clocks(p, at(2 * H)), ['refunded', 'void'])
    const f = go(b, 'call_off', at(2 * H), { by: 'founder' })
    assert.equal(f.state, b.state)
    assert.deepEqual(f.callDecision, { to: 'refunded', why: 'call_off', by: 'founder', at: at(2 * H).toISOString(), dueAt: at(26 * H).toISOString() })
    assert.equal(nextOnClock(f, at(26 * H - 1)), null)
    assert.deepEqual(clocks(f, at(26 * H)), ['refunded', 'void'])
    // The person may refund it straight away.
    assert.deepEqual(clocks(go(f, 'call_off', at(3 * H), { by: 'creator' }), at(3 * H)), ['refunded', 'void'])
  }
  const b = live()
  assert.ok('patch' in apply(b, 'call_off', at(CALL - 1), { by: 'creator' }))
  assert.deepEqual(apply(b, 'call_off', at(CALL), { by: 'creator' }), STARTED)
  assert.ok('patch' in apply(b, 'call_off', at(CALL - 24 * H), { by: 'founder' }))
  assert.deepEqual(apply(b, 'call_off', at(CALL - 24 * H + 1), { by: 'founder' }), { error: "It's less than 24 hours away, so you can't call it off now." })
  assert.deepEqual(apply(b, 'call_off', at(H), {}), CANT)
  assert.deepEqual(apply(accepted(), 'call_off', at(H), { by: 'creator' }), CANT)
})

test("a founder's cancel outlasts every other clock, and nothing but the person's answer stops it", () => {
  // Pressed a millisecond before a call the person moved: its 24h run past the start, and into the payout's day.
  const b = go(go(theirs(D), 'agree_time', at(D), { by: 'founder', callAt: at(CALL) }), 'call_off', at(CALL - 1), { by: 'founder' })
  for (const [by, e, i] of [
    ['founder', 'confirm', {}], ['founder', 'report', { report: 'no_show' }], ['creator', 'report', { report: 'no_show' }], ['creator', 'report', { report: 'other' }],
    ['creator', 'confirm', {}], ['founder', 'call_off', {}], ['creator', 'call_off', {}], ['creator', 'set_time', { callAt: at(9 * D) }], ['founder', 'set_time', { callAt: at(9 * D) }],
    ['founder', 'agree_time', { callAt: at(CALL) }], ['founder', 'had_call', {}],
  ] as const)
    assert.ok('error' in apply(b, e, at(CALL + H), { by, ...i }), `${by} ${e}`)
  for (const e of ['release', 'refund'] as const) assert.ok('error' in apply(b, e, at(CALL + H)))
  assert.deepEqual(clocks(b, at(PAYOUT + D)), ['refunded', 'void'])
  // Saved on day 13: day 14 does not cut the person's 24h short.
  const late = go(funded(), 'call_off', at(14 * D - 1), { by: 'founder' })
  assert.equal(nextOnClock(late, at(14 * D + H)), null)
  assert.equal(go(late, 'had_call', at(15 * D - 2), { by: 'creator' }).state, 'flagged')
  assert.ok('error' in apply(late, 'had_call', at(15 * D - 1), { by: 'creator' }))
})

test('"we already had the call": stops every clock and a cancel; the founder agrees and pays, silence goes to the owner', () => {
  const cancelled = go(live(), 'call_off', at(D), { by: 'founder' })
  for (const [b, ms] of [[funded(), D], [funded(), 14 * D - 1], [live(), CALL - 1], [cancelled, D + H]] as const) {
    assert.ok('error' in apply(b, 'had_call', at(ms), { by: 'founder' }))
    const c = go(b, 'had_call', at(ms), { by: 'creator', note: ' On Tuesday ' })
    assert.deepEqual([c.state, c.flagReason, c.flagNote, c.callDecision ?? null], ['flagged', 'had_call', 'On Tuesday', null])
    assert.deepEqual([c.callReport!.by, c.callReport!.reason, c.callReport!.answerBy], ['creator', 'had_call', at(ms + 24 * H).toISOString()])
    // Before the answer is due, only the founder can move it on.
    for (const e of ['release', 'refund'] as const) assert.deepEqual(apply(c, e, at(ms + 24 * H - 1)), WAIT)
    for (const by of ['creator', 'founder'] as const) for (const e of ['call_off', 'had_call', 'set_time', 'report', 'add_note'] as const) assert.ok('error' in apply(c, e, at(ms + 1), { by, callAt: at(ms + 3 * D), report: 'other' }), e)
    assert.deepEqual(apply(c, 'answer_report', at(ms + 1), { by: 'creator', answer: 'agree' }), { error: "You can't do that on this booking." })
    const yes = go(c, 'answer_report', at(ms + H), { by: 'founder', answer: 'agree' })
    assert.deepEqual(clocks(yes, at(ms + H)), ['released', 'capture'])
    const no = go(c, 'answer_report', at(ms + H), { by: 'founder', answer: 'disagree' })
    ownersFrom(c, ms + 24 * H)
    ownersFrom(no, ms + H)
    for (const x of [c, no]) {
      for (const [e, to] of [['release', 'released'], ['refund', 'refunded']] as const) assert.equal(clocks(go(x, e, at(ms + 24 * H)), at(ms + 24 * H))[0], to)
    }
    assert.ok('error' in apply(c, 'answer_report', at(ms + 24 * H), { by: 'founder', answer: 'agree' }))
  }
  assert.deepEqual(apply(live(), 'had_call', at(CALL), { by: 'creator' }), { error: 'The time for this call has come. Tell us how it went.' })
})

// ---- a time the founder agreed to ----

test('silence only pays for a time the founder agreed to', () => {
  const ENTERED = { by: 'creator', callAt: at(CALL) } as const
  for (const b of [go(funded(), 'set_time', at(H), ENTERED), theirs()]) {
    // Not agreed: at the payout time it is the owner's, at once, with nothing sent.
    const s = nextOnClock(b, at(PAYOUT))!
    assert.deepEqual([s.state, s.effect, s.patch!.flagReason], ['flagged', undefined, 'time_not_agreed'])
    const o = step(b, { state: s.state, patch: s.patch! })
    ownersFrom(o, PAYOUT)
    assert.equal(clocks(go(o, 'refund', at(PAYOUT)), at(PAYOUT))[0], 'refunded')
    // The founder's word still pays, before the payout time and after.
    assert.equal(clocks(go(b, 'confirm', at(CALL), { by: 'founder' }), at(CALL))[0], 'released')
    assert.equal(clocks(go(o, 'confirm', at(PAYOUT + D), { by: 'founder' }), at(PAYOUT + D))[0], 'released')
    assert.deepEqual(apply(o, 'confirm', at(PAYOUT + D), { by: 'creator' }), CANT)
    // The person's no-show report: silence goes to the owner, a yes pays.
    const r = go(b, 'report', at(CALL), { by: 'creator', report: 'no_show' })
    assert.deepEqual(apply(r, 'release', at(CALL + D - 1)), WAIT)
    ownersFrom(r, CALL + D)
    assert.equal(clocks(go(r, 'answer_report', at(CALL + H), { by: 'founder', answer: 'agree' }), at(CALL + H))[0], 'released')
    // The founder's own report keeps its rule.
    assert.equal(clocks(go(b, 'report', at(CALL), { by: 'founder', report: 'no_show' }), at(CALL + D))[0], 'refunded')

    const yes = go(b, 'agree_time', at(D), { by: 'founder', callAt: at(CALL) })
    assert.deepEqual({ ...yes, callAgreed: false }, b, 'agreeing changes nothing else')
    assert.deepEqual(go(yes, 'agree_time', at(D), { by: 'founder', callAt: at(CALL) }), yes)
    assert.equal(clocks(yes, at(PAYOUT))[0], 'released')
    assert.equal(clocks(go(yes, 'report', at(CALL), { by: 'creator', report: 'no_show' }), at(CALL + D))[0], 'released')
    // A new time from the person needs a new yes.
    assert.equal(go(yes, 'set_time', at(D), { by: 'creator', callAt: at(6 * D) }).callAgreed, false)
  }
})

test('a rushed first time never refunds on silence: the founder takes the call, enters a time a minute away, reports a no-show', () => {
  const NO = { by: 'founder', report: 'no_show' } as const
  const enter = (ms: number) => go(funded(), 'set_time', at(H), { by: 'founder', callAt: at(H + ms) })
  for (const ms of [M, D - 1]) {
    const b = enter(ms)
    const t = H + ms
    const r = go(b, 'report', at(t), NO)
    assert.deepEqual(apply(r, 'refund', at(t + D - 1)), WAIT)
    ownersFrom(r, t + D)
    assert.deepEqual(clocks(go(r, 'refund', at(t + D)), at(t + D)), ['refunded', 'void'])
    // The person's word still counts at once, and a disagreement is still the owner's.
    assert.deepEqual(clocks(go(r, 'answer_report', at(t + 1), { by: 'creator', answer: 'agree' }), at(t + 1)), ['refunded', 'void'])
    assert.ok(ownerTurn(go(r, 'answer_report', at(t + 1), { by: 'creator', answer: 'disagree' }), at(t + 1)))
    // Nothing else changes: silence still pays, and so does the person's own report.
    assert.deepEqual(clocks(b, at(t + 15 * M + D)), ['released', 'capture'])
    assert.deepEqual(clocks(go(b, 'report', at(t), { by: 'creator', report: 'no_show' }), at(t + D)), ['released', 'capture'])
    // Moved with a day's notice, the normal rule is back.
    const moved = go(b, 'set_time', at(t - 1), { by: 'creator', callAt: at(5 * D) })
    assert.deepEqual(clocks(go(moved, 'report', at(5 * D), NO), at(6 * D)), ['refunded', 'void'])
  }
  assert.deepEqual(clocks(go(enter(D), 'report', at(H + D), NO), at(H + 2 * D)), ['refunded', 'void'])
})

test('a late cancel waits for the call to pass; one 48h or more before it takes 24h', () => {
  const off = (b: Booking, ms: number) => go(b, 'call_off', at(ms), { by: 'founder' })
  const due = (b: Booking) => new Date(b.callDecision!.dueAt)
  assert.deepEqual(due(off(live(), CALL - 48 * H)), at(CALL - 24 * H))
  for (const b of [off(live(), CALL - 48 * H + 1), off(live(), CALL - 24 * H), off(theirs(), CALL - 1)]) {
    assert.deepEqual(due(b), at(PAYOUT))
    // The person can still say it happened after the call's time, right up to the refund.
    for (const ms of [CALL - 1, CALL + H, PAYOUT - 1]) assert.equal(go(b, 'had_call', at(ms), { by: 'creator' }).state, 'flagged')
    assert.ok('error' in apply(b, 'had_call', at(PAYOUT), { by: 'creator' }))
    assert.ok('error' in apply(b, 'confirm', at(CALL + H), { by: 'founder' }))
    assert.equal(nextOnClock(b, at(PAYOUT - 1)), null)
    assert.deepEqual(clocks(b, at(PAYOUT)), ['refunded', 'void'])
  }
})

test('moves: five for each side, then the call can still be called off, held and reported as before', () => {
  const FULL = /moved this call 5 times.*You can still call it off\.$/
  const move = (b: Booking, now: number, to: number, by: 'founder' | 'creator') => apply(b, 'set_time', at(now), { by, callAt: at(to) })
  for (const by of ['founder', 'creator'] as const) {
    const them = by === 'founder' ? 'creator' : 'founder'
    // Neither the first time nor the founder's correction of it is a move.
    let b = go(funded(), 'set_time', at(H), { by, callAt: at(5 * D) })
    if (by === 'founder') b = step(b, ok(move(b, H + M, 6 * D, by)))
    for (let i = 0; i < 5; i++) b = step(b, ok(move(b, 2 * H + i, (7 + i) * D, by)))
    const no = move(b, 3 * H, 20 * D, by)
    assert.ok('error' in no && FULL.test(no.error), JSON.stringify(no))
    // The other side has its own five, and theirs give this side no more.
    let o = step(b, ok(move(b, 3 * H, 12 * D, them)))
    assert.ok('error' in move(o, 3 * H + 1, 20 * D, by))
    // "That works" is not a move.
    if (by === 'creator') o = step(o, ok(move(o, 4 * H, 13 * D, by === 'creator' ? 'founder' : 'creator')))
    else {
      o = go(o, 'agree_time', at(4 * H), { by: 'founder', callAt: at(12 * D) })
      for (let i = 0; i < 4; i++) {
        o = step(o, ok(move(o, 5 * H + i, (13 + i) * D, them)))
        o = go(o, 'agree_time', at(5 * H + i), { by: 'founder', callAt: at((13 + i) * D) })
      }
      assert.ok('error' in move(o, 6 * H, 20 * D, them))
    }
    // Nobody is stuck: both can call off at the limit, and after the call everything is as before.
    for (const who of ['founder', 'creator'] as const) assert.equal(go(b, 'call_off', at(3 * H), { by: who }).callDecision!.to, 'refunded')
    const time = b.callAt!.getTime() - T0.getTime()
    for (const who of ['founder', 'creator'] as const) assert.equal(go(b, 'report', at(time + H), { by: who, report: 'no_show' }).state, 'flagged')
    assert.equal(go(b, 'confirm', at(time + H), { by: 'founder' }).callDecision!.to, 'released')
  }
})

test('a typo: the founder corrects their first time once, within 30 minutes, as if entering it again', () => {
  const enter = (ms: number) => go(funded(), 'set_time', at(H), { by: 'founder', callAt: at(H + ms) })
  const fix = (b: Booking, now: number, to: number, by: 'founder' | 'creator' = 'founder') => apply(b, 'set_time', at(now), { by, callAt: at(to) })
  const b = enter(2 * H)
  for (const to of [H + 10 * M + 1, H + 3 * H, 20 * D, 30 * D]) {
    const f = step(b, ok(fix(b, H + 10 * M, to)))
    assert.deepEqual([f.callAt, f.liveAt, f.callAgreed, f.callFixBy, f.callOffBy], [at(to), at(H + 10 * M), true, null, at(to - D)])
    // Once.
    if (to < 2 * D) assert.ok('error' in fix(f, H + 10 * M, 20 * D))
  }
  assert.ok('error' in fix(b, H + 10 * M, H + 10 * M))
  assert.ok('error' in fix(b, H + 10 * M, 30 * D + 1))
  assert.ok('patch' in fix(b, H + 30 * M - 1, 20 * D))
  assert.ok('error' in fix(b, H + 30 * M, 20 * D))
  // Not once it started, and the person has no such thing.
  assert.deepEqual(fix(enter(5 * M), H + 5 * M, 20 * D), STARTED)
  assert.deepEqual(fix(b, H + M, H + 3 * H, 'creator'), SOON)
  // Only their own first time: not after the person moved it, and not on a time the person entered first.
  const moved = step(b, ok(fix(b, H + M, 3 * D, 'creator')))
  assert.deepEqual(fix(moved, H + 2 * M, H + 3 * H), SOON)
  const first = go(funded(), 'set_time', at(H), { by: 'creator', callAt: at(3 * D) })
  assert.deepEqual(fix(first, H + 2 * M, H + 3 * H), SOON)
  const second = step(first, ok(fix(first, H + 2 * M, 4 * D)))
  assert.deepEqual(fix(second, H + 3 * M, H + 3 * H), SOON)
  // Attack: a corrected time a minute away is rushed like any other.
  const near = step(enter(9 * D), ok(fix(enter(9 * D), H + 10 * M, H + 11 * M)))
  ownersFrom(go(near, 'report', at(H + 11 * M), { by: 'founder', report: 'no_show' }), H + 11 * M + D)
  // Attack: a saved cancel or a claim can't be undone by correcting the time.
  for (const x of [go(enter(9 * D), 'call_off', at(H + M), { by: 'founder' }), go(enter(9 * D), 'had_call', at(H + M), { by: 'creator' })]) assert.ok('error' in fix(x, H + 2 * M, 8 * D))
  // Attack: correcting to a far time to cancel still waits for the near one to pass.
  const far = go(step(b, ok(fix(b, H + 29 * M, 20 * D))), 'call_off', at(H + 29 * M), { by: 'founder' })
  assert.deepEqual(new Date(far.callDecision!.dueAt), at(3 * H + 15 * M + D))
  assert.equal(go(far, 'had_call', at(3 * H + 15 * M + D - 1), { by: 'creator' }).state, 'flagged')
})

test('moving first does not shorten the wait: a cancel waits for the latest time ever entered that is under 48h ahead', () => {
  const move = (b: Booking, ms: number, by: 'founder' | 'creator', to: number) => go(b, 'set_time', at(ms), { by, callAt: at(to) })
  const due = (b: Booking, ms: number) => new Date(go(b, 'call_off', at(ms), { by: 'founder' }).callDecision!.dueAt).getTime() - T0.getTime()
  const wait = 15 * M + D
  const enter = (to: number) => move(funded(), H, 'founder', to)
  // The founder moves it far away, then cancels.
  const one = move(enter(3 * D), D + H, 'founder', 20 * D)
  assert.equal(due(one, D + 2 * H), 3 * D + wait)
  // Exactly 48h ahead is the 24h rule; a millisecond later it waits.
  assert.equal(due(one, D), 2 * D)
  assert.equal(due(one, D + 1), 3 * D + wait)
  // Two near ones: the later of them. A far one never counts, whoever entered it.
  const two = move(move(enter(3 * D), 1.5 * D, 'creator', 3.2 * D), 1.6 * D, 'founder', 20 * D)
  assert.equal(due(two, 1.7 * D), 3.2 * D + wait)
  const back = move(move(enter(20 * D), H + M, 'founder', 2.5 * D), H + 2 * M, 'founder', 15 * D)
  assert.equal(due(back, D), 2.5 * D + wait)
  // One that passed is not ahead: 24h from the cancel, never less.
  assert.equal(due(one, 4 * D), 5 * D)
  assert.equal(due(one, 3 * D + M), 3 * D + wait)
})

test('the same time again is refused and changes nothing', () => {
  for (const b of [live(), theirs()]) for (const by of ['founder', 'creator'] as const) assert.deepEqual(apply(b, 'set_time', at(2 * H), { by, callAt: at(CALL) }), { error: "That's already the time." })
})

test('"it went fine" from the founder pays from any undecided dispute, never over a saved refund', () => {
  const claim = go(live(), 'had_call', at(D), { by: 'creator' })
  const other = go(live(), 'report', at(CALL), { by: 'creator', report: 'other' })
  const answered = go(noShow('founder'), 'answer_report', at(CALL + 2 * H), { by: 'creator', answer: 'disagree' })
  for (const [b, ms] of [[claim, D + H], [other, CALL], [answered, CALL + 3 * H], [answered, CALL + 2 * H + 7 * D - 1], [noShow('founder'), CALL + 2 * H], [noShow('creator'), CALL + 2 * H]] as const) {
    assert.ok('error' in apply(b, 'confirm', at(ms), { by: 'creator' }))
    assert.deepEqual(clocks(go(b, 'confirm', at(ms), { by: 'founder' }), at(ms)), ['released', 'capture'])
  }
  const refunds = [
    go(answered, 'refund', at(CALL + 3 * H)),
    go(noShow('founder'), 'answer_report', at(CALL + 2 * H), { by: 'creator', answer: 'agree' }),
    step(answered, { state: 'flagged', patch: nextOnClock(answered, at(CALL + 2 * H + 7 * D))!.patch! }),
  ]
  for (const b of refunds) for (const callTries of [0, 9]) assert.deepEqual(apply({ ...b, callTries }, 'confirm', at(CALL + 20 * D), { by: 'founder' }), MOVED)
  assert.deepEqual(apply(answered, 'confirm', at(CALL + 2 * H + 7 * D), { by: 'founder' }), MOVED)
})

test('one note from each side while the owner decides', () => {
  const b = go(live(), 'report', at(CALL), { by: 'creator', report: 'other' })
  const note = (x: Booking, by: 'founder' | 'creator', text: string, ms = CALL + H) => apply(x, 'add_note', at(ms), { by, note: text })
  const one = step(b, ok(note(b, 'creator', ' Here is the recording ')))
  assert.deepEqual(one.callNotes, { creator: { note: 'Here is the recording', at: at(CALL + H).toISOString() } })
  assert.deepEqual(note(one, 'creator', 'More'), { error: 'You already added a note.' })
  const two = step(one, ok(note(one, 'founder', 'It never connected')))
  assert.deepEqual([two.callNotes!.creator!.note, two.callNotes!.founder!.note, two.callOwnerSince], ['Here is the recording', 'It never connected', at(CALL)])
  assert.deepEqual(note(b, 'founder', '  '), { error: 'Add a note.' })
  assert.deepEqual(note(b, 'founder', 'x'.repeat(501)), { error: 'Keep the note under 500 characters.' })
  // Not before the owner's turn, after it, or once decided.
  assert.deepEqual(note(noShow('founder'), 'creator', 'Hi', CALL + 2 * H), CANT)
  assert.deepEqual(note(live(), 'creator', 'Hi'), CANT)
  assert.ok('error' in note(b, 'founder', 'Hi', CALL + 7 * D))
  assert.ok('error' in note(go(b, 'refund', at(CALL)), 'founder', 'Hi'))
})

test('agree_time: only the founder, only until it starts, only the time they were shown', () => {
  const b = go(live(), 'set_time', at(H), { by: 'creator', callAt: at(6 * D) })
  const agree = (now: Date, i: EventInput) => apply(b, 'agree_time', now, i)
  assert.ok('patch' in agree(at(6 * D - 1), { by: 'founder', callAt: at(6 * D) }))
  assert.deepEqual(agree(at(6 * D), { by: 'founder', callAt: at(6 * D) }), STARTED)
  assert.deepEqual(agree(at(D), { by: 'creator', callAt: at(6 * D) }), { error: "You can't do that on this booking." })
  for (const callAt of [undefined, at(CALL)]) assert.deepEqual(agree(at(D), { by: 'founder', callAt }), { error: 'The time changed. Check it again.' })
  assert.deepEqual(apply(funded(), 'agree_time', at(H), { by: 'founder', callAt: at(D) }), CANT)
})

// ---- attacks on moving the call ----

test('attack: a founder inside the last 24h cannot push the call out to cancel it for free', () => {
  const b = live()
  const now = at(CALL - 24 * H + 1)
  assert.ok('error' in apply(b, 'call_off', now, { by: 'founder' }))
  for (const callAt of [at(CALL + 1), at(CALL + 5 * D), at(30 * D)]) assert.ok('error' in apply(b, 'set_time', now, { by: 'founder', callAt }))
})

test('attack: neither side can pull the call to minutes away and claim a no-show', () => {
  for (const by of ['creator', 'founder'] as const) for (const ms of [1, 5 * M, 23 * H, 24 * H - 1]) assert.ok('error' in apply(live(), 'set_time', at(D), { by, callAt: at(D + ms) }))
})

test("attack: the person's move never leaves the founder a refund window of a moment", () => {
  for (const ms of [24 * H, 24 * H + 1, 3 * D]) {
    const b = go(live(), 'set_time', at(D), { by: 'creator', callAt: at(D + ms) })
    assert.ok('patch' in apply(b, 'call_off', at(D + ms - 1), { by: 'founder' }))
    assert.deepEqual(apply(b, 'call_off', at(D + ms), { by: 'founder' }), STARTED)
  }
})

test('live: the payout comes 15 min + 24h after the call, with no post read', () => {
  const b = live()
  assert.equal(CALL_PAYOUT_MS, 24 * H)
  assert.deepEqual(b.flagBy, at(PAYOUT))
  assert.equal(nextOnClock(b, at(PAYOUT - 1)), null)
  assert.deepEqual(clocks(b, at(PAYOUT)), ['released', 'capture'])
  // Whatever a post read would say changes nothing.
  assert.deepEqual(nextOnClock(b, at(PAYOUT), { post: 'gone' }), nextOnClock(b, at(PAYOUT)))
  assert.deepEqual(nextOnClock(b, at(46 * D)), { state: 'live', error: 'escrow_expired' })
  assert.equal(clocks(go(b, 'refund', at(46 * D)), at(46 * D))[0], 'refunded')
  assert.deepEqual(apply(b, 'release', at(46 * D)), EXPIRED)
})

test('confirm: the founder releases at once, the person changes nothing, nobody before the call', () => {
  const b = live()
  assert.ok('error' in apply(b, 'confirm', at(CALL - 1), { by: 'founder' }))
  assert.deepEqual(clocks(go(b, 'confirm', at(CALL), { by: 'founder' }), at(CALL)), ['released', 'capture'])
  assert.deepEqual(ok(apply(b, 'confirm', at(CALL), { by: 'creator' })), { state: 'live', patch: {} })
  assert.deepEqual(apply(b, 'confirm', at(CALL), {}), CANT)
  assert.deepEqual(apply(noShow('founder'), 'confirm', at(CALL + 2 * H), { by: 'creator' }), CANT)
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
  const by = CALL + H + CALL_ANSWER_MS
  assert.equal(nextOnClock(noShow('founder'), at(by - 1)), null)
  assert.deepEqual(clocks(noShow('founder'), at(by)), ['refunded', 'void'])
  assert.deepEqual(clocks(noShow('creator'), at(by)), ['released', 'capture'])
  // Past the authorization a capture is impossible: the owner refunds (a refund still works).
  assert.deepEqual(nextOnClock(noShow('creator'), at(46 * D)), { state: 'flagged', error: 'escrow_expired' })
  assert.equal(clocks(go(noShow('creator'), 'refund', at(46 * D)), at(46 * D))[0], 'refunded')
  assert.deepEqual(clocks(noShow('founder'), at(46 * D)), ['refunded', 'void'])
  const expired = { ...noShow('creator'), paymentInfo: { ...pi, authorizationExpiry: at(CALL + 2 * H).getTime() / 1000 } }
  assert.deepEqual(apply(expired, 'answer_report', at(CALL + 3 * H), { by: 'founder', answer: 'agree' }), EXPIRED)
})

test('answer_report: agree settles it, disagree leaves it to the owner, only the other side, only in time', () => {
  const t = at(CALL + 2 * H)
  for (const by of ['founder', 'creator'] as const) {
    const other = by === 'founder' ? 'creator' : 'founder'
    const b = noShow(by)
    // The owner waits for the answer.
    for (const e of ['release', 'refund'] as const) assert.deepEqual(apply(b, e, t), WAIT)
    assert.deepEqual(apply(b, 'answer_report', t, { by, answer: 'agree' }), { error: "You can't do that on this booking." })
    assert.deepEqual(apply(b, 'answer_report', t, { by: other }), { error: 'Pick an answer.' })
    const yes = go(b, 'answer_report', t, { by: other, answer: 'agree' })
    assert.equal(yes.callReport!.answer, 'agree')
    assert.deepEqual(clocks(yes, t), by === 'founder' ? ['refunded', 'void'] : ['released', 'capture'])
    const no = go(b, 'answer_report', t, { by: other, answer: 'disagree', note: 'I was there' })
    assert.equal(no.state, 'flagged')
    assert.deepEqual([no.callReport!.answer, no.callReport!.answerNote, no.callReport!.answeredAt], ['disagree', 'I was there', t.toISOString()])
    ownersFrom(no, CALL + 2 * H)
    // It is answered once.
    assert.deepEqual(apply(no, 'answer_report', t, { by: other, answer: 'agree' }), CANT)
    assert.deepEqual([clocks(go(no, 'release', t), t)[1], clocks(go(no, 'refund', t), t)[1]], ['capture', 'void'])
    assert.deepEqual(apply(b, 'answer_report', at(CALL + H + 24 * H), { by: other, answer: 'disagree' }), MOVED)
  }
})

test('something else went wrong: straight to the owner, no clock, no answer', () => {
  const b = go(live(), 'report', at(CALL), { by: 'founder', report: 'other', note: 'Wrong person' })
  assert.deepEqual([b.state, b.flagReason, b.callReport!.answerBy], ['flagged', 'other', null])
  ownersFrom(b, CALL)
  assert.deepEqual(apply(b, 'answer_report', at(CALL + H), { by: 'creator', answer: 'agree' }), CANT)
  assert.equal(clocks(go(b, 'refund', at(CALL)), at(CALL))[1], 'void')
})

test('a settlement that keeps failing is the owner’s: a payout may become a refund, a refund never a payout', () => {
  const pay = step(live(), { state: 'live', patch: nextOnClock(live(), at(PAYOUT))!.patch! })
  for (const e of ['release', 'refund'] as const) assert.deepEqual(apply(pay, e, at(PAYOUT + H)), CANT)
  for (const [b, now] of [[{ ...pay, callTries: 5 }, at(PAYOUT + H)], [pay, at(PAYOUT + 6 * H + 1)]] as const) {
    assert.equal(clocks(go(b, 'refund', now), now)[0], 'refunded')
    assert.equal(clocks(go(b, 'release', now), now)[0], 'released')
  }
  const cancel = go(live(), 'call_off', at(D), { by: 'founder' })
  const late = at(2 * D + 6 * H + 1)
  assert.deepEqual(apply(cancel, 'refund', at(2 * D + H)), CANT)
  assert.deepEqual(apply(cancel, 'release', late), { error: 'A refund is already on its way.' })
  assert.equal(clocks(go({ ...cancel, callTries: 7, callRetryAt: at(3 * D) }, 'refund', late), late)[0], 'refunded')
  // Between tries the clock waits, and still nothing else can start.
  const waiting = { ...cancel, callTries: 1, callRetryAt: at(2 * D + 10 * M) }
  assert.equal(nextOnClock(waiting, at(2 * D + 10 * M - 1)), null)
  assert.ok('error' in apply(waiting, 'had_call', at(2 * D + M), { by: 'creator' }))
  assert.equal(nextOnClock(waiting, at(2 * D + 10 * M))!.effect, 'void')
})

test('post events never work on a call, and call events never work on a post', () => {
  assert.deepEqual(apply(funded(), 'live', at(H), { liveUrl: 'https://x.com/a/status/1', postId: '1' }), CANT)
  assert.deepEqual(apply(live(), 'flag', at(CALL), { flagReason: 'deleted' }), CANT)
  assert.deepEqual(confirmSubmitted({ ...funded(), postSubmittedUrl: 'u', postSubmittedAt: at(H) }, at(2 * H), { liveUrl: 'u', postId: '1' }), CANT)
  const post: Booking = { ...live(), format: 'post', callAt: null, callTopic: null, flagBy: at(9 * D) }
  assert.deepEqual(apply({ ...post, state: 'funded' }, 'set_time', at(H), { by: 'founder', callAt: at(5 * D) }), CANT)
  for (const e of ['call_off', 'confirm', 'report', 'agree_time', 'had_call'] as const) for (const by of ['founder', 'creator'] as const) assert.deepEqual(apply(post, e, at(8 * D), { by, report: 'no_show', callAt: at(CALL) }), CANT)
  // A flagged post still never moves by itself.
  assert.equal(nextOnClock({ ...post, state: 'flagged', flagReason: 'deleted' }, at(40 * D)), null)
  assert.equal(nextOnClock({ ...noShow('founder'), format: 'post' }, at(40 * D)), null)
})

test('the 45 day authorization outlives the longest call path, with a week for the owner', () => {
  // Built at T0, paid at the last signable second (or noticed days late), then every path at its last moment.
  const p = buildPaymentInfo({ payer: zeroAddress, receiver: PERSON_WALLET, totalCents: 25000, salt: 1n, now: T0, maxFeeBps: 2000 })
  const end = p.authorizationExpiry * 1000
  const paidLast = PRE_APPROVAL_SECONDS * 1000 - 1
  for (const paid of [paidLast, D, 3 * D, 10 * D, 30 * D]) {
    const b0 = go({ ...accepted(), replyBy: at(paid + 1), payer: PAYER, paymentInfo: { ...p, payer: PAYER }, salt: '1' }, 'authorized', at(paid))
    const owned = (b: Booking, turn: number) => {
      ownersFrom(b, turn)
      // Even when the sweep notices the turn 23 hours late, the last moment to release is inside the authorization.
      const since = turn + 23 * H
      const s = nextOnClock({ ...b, callOwnerSince: null }, at(since))!
      const o = step(b, { state: s.state, patch: s.patch! })
      const last = at(since + CALL_OWNER_MS - 1)
      assert.ok(last.getTime() < end, `paid ${paid}: the owner has less than 7 days`)
      assert.equal(clocks(go(o, 'release', last), last)[1], 'capture')
    }
    // No time: a cancel at the last moment of the 14 days, a claim at its last, silence.
    const pick = b0.dueAt!.getTime() - T0.getTime()
    assert.ok(pick <= paid + 14 * D)
    const c = go(go(b0, 'call_off', at(pick - 1), { by: 'founder' }), 'had_call', at(pick - 2 + D), { by: 'creator' })
    owned(c, pick - 2 + 2 * D)
    // The last time allowed, entered by the person.
    let last = paid + CALL_AHEAD_MS
    const tooLate = apply(b0, 'set_time', at(paid), { by: 'creator', callAt: at(last) })
    if ('error' in tooLate) last = end - T0.getTime() - (15 * M + 2 * D + CALL_OWNER_MS + CALL_SLACK_MS)
    const b1 = go(b0, 'set_time', at(paid), { by: 'creator', callAt: at(last) })
    assert.ok('error' in apply(b0, 'set_time', at(paid), { by: 'creator', callAt: at(last + 1) }))
    const payout = last + 15 * M + D
    owned(step(b1, { state: 'flagged', patch: nextOnClock(b1, at(payout))!.patch! }), payout)
    owned(go(b1, 'report', at(payout - 1), { by: 'creator', report: 'no_show' }), payout - 1 + D)
    // The last time entered, then moved a day earlier: a cancel waits for the last one, no longer than that.
    const early = last - 1.5 * D
    if (early > paid + 2 * D) {
      const m = go(b1, 'set_time', at(early - D), { by: 'creator', callAt: at(early) })
      const off = go(m, 'call_off', at(early - 1), { by: 'founder' })
      assert.equal(new Date(off.callDecision!.dueAt).getTime(), at(payout).getTime())
      owned(go(off, 'had_call', at(payout - 1), { by: 'creator' }), payout - 1 + D)
    }
    // A late cancel refunds at the payout time, and the claim can come a millisecond before it.
    owned(go(go(b1, 'call_off', at(last - 1), { by: 'founder' }), 'had_call', at(payout - 1), { by: 'creator' }), payout - 1 + D)
  }
  assert.equal(AUTHORIZATION_SECONDS, 45 * 86400)
  // The check made before the money is taken covers those same paths, and not a second less.
  const b0 = accepted()
  const paidAt = at(paidLast)
  assert.ok(paymentWindowOk(p, T0, payWindowEnd(b0, paidAt)!, paidAt))
  const short = Math.floor((paidLast + 30 * D + 15 * M + 2 * D + CALL_OWNER_MS + CALL_SLACK_MS + T0.getTime()) / 1000)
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

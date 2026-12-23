import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PaymentInfo } from '../chain/payment-info'
import {
  apply,
  COUNTER_DUE_LEAD_MS,
  COUNTER_MS,
  dueDateError,
  dueDayBounds,
  endOfUtcDay,
  feeCents,
  FINAL_STATES,
  HOLD_MS,
  MAX_DUE_MS,
  MAX_OPEN_REQUESTS,
  MIN_DUE_LEAD_MS,
  MIN_PRICE_CENTS,
  nextOnClock,
  PAY_MIN_DUE_MS,
  PAY_MS,
  paymentWindowOk,
  lockWindowOk,
  SIGN_MARGIN_MS,
  REPLY_MS,
  UNPAID_STATES,
  type Booking,
  type BookingState,
} from './machine'

const H = 3600_000
const D = 24 * H
const T0 = new Date('2026-12-21T12:00:00Z')
const at = (ms: number) => new Date(T0.getTime() + ms)
const RECEIVER = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const

const PI: PaymentInfo = {
  operator: '0x000000000000000000000000000000000000fA4e',
  payer: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  receiver: RECEIVER,
  token: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  maxAmount: 594_000000n,
  preApprovalExpiry: T0.getTime() / 1000 + 1800,
  authorizationExpiry: T0.getTime() / 1000 + 1800 + 45 * 86400,
  refundExpiry: T0.getTime() / 1000 + 1800 + 45 * 86400,
  minFeeBps: 0,
  maxFeeBps: 1000,
  feeReceiver: '0x000000000000000000000000000000000000fA4e',
  salt: 1n,
}

/** A Video request ($540 offer) sent at T0: reply by T0+72h, preferred date T0+10d. No money. */
function requested(over: Partial<Booking> = {}): Booking {
  return {
    id: 1,
    code: 'abcdefghij',
    creatorId: 1,
    founderId: 2,
    format: 'video',
    brief: 'Show the app',
    link: null,
    mustTag: null,
    targetPostId: null,
    targetUrl: null,
    preferredAt: at(10 * D),
    priceCents: 54000,
    feeCents: 5400,
    totalCents: 59400,
    feeWaived: false,
    state: 'requested',
    counter: null,
    receiver: null,
    paymentBuiltAt: null,
    flagReason: null,
    postRecheckedAt: null,
    postGoneAt: null,
    fundedAt: null,
    replyBy: at(72 * H),
    unclaimed: false,
    dueAt: null,
    acceptedAt: null,
    liveAt: null,
    flagBy: null,
    releasedAt: null,
    closedAt: null,
    liveUrl: null,
    postId: null,
    postText: null,
    postedAt: null,
    postSubmittedUrl: null,
    postSubmittedAt: null,
    postRejectReason: null,
    dueBeforeGrace: null,
    payer: null,
    paymentInfo: null,
    salt: null,
    authTx: null,
    captureTx: null,
    voidTx: null,
    pendingTx: null,
    pendingNonce: null,
    declineReason: null,
    flagNote: null,
    impressions: null,
    impressionsD7: null,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  }
}

/** Accepted at T0+1h with due T0+10d: unpaid, pay by T0+1h+48h. */
function accepted(over: Partial<Booking> = {}): Booking {
  return requested({ state: 'accepted', acceptedAt: at(H), dueAt: at(10 * D), receiver: RECEIVER, replyBy: at(H + 48 * H), ...over })
}

/** Paid into escrow at T0+2h, due T0+10d. */
function funded(over: Partial<Booking> = {}): Booking {
  return accepted({ state: 'funded', fundedAt: at(2 * H), replyBy: null, payer: PI.payer, paymentInfo: PI, salt: '1', authTx: '0xaa', paymentBuiltAt: at(2 * H), ...over })
}

/** Live at T0+3d: payout at T0+4d. */
function live(over: Partial<Booking> = {}): Booking {
  return funded({ state: 'live', liveAt: at(3 * D), flagBy: at(4 * D), liveUrl: 'https://x.com/maya/status/1', postId: '1', ...over })
}

test('timers and limits have the brief values', () => {
  assert.equal(REPLY_MS, 72 * H)
  assert.equal(COUNTER_MS, 48 * H)
  assert.equal(PAY_MS, 48 * H)
  assert.equal(HOLD_MS, 24 * H)
  assert.equal(MIN_DUE_LEAD_MS, 72 * H)
  assert.equal(COUNTER_DUE_LEAD_MS, 120 * H)
  assert.equal(MAX_DUE_MS, 30 * D)
  assert.equal(PAY_MIN_DUE_MS, 24 * H)
  assert.equal(MAX_OPEN_REQUESTS, 3)
  assert.deepEqual([...FINAL_STATES], ['released', 'declined', 'expired', 'lapsed', 'cancelled', 'missed', 'refunded'])
  assert.deepEqual([...UNPAID_STATES], ['requested', 'countered', 'accepted'])
})

test('fee is 10% of the price, rounded to the cent', () => {
  assert.equal(feeCents(54000), 5400)
  assert.equal(feeCents(18000), 1800)
  assert.equal(feeCents(2005), 201)
  assert.equal(feeCents(2004), 200)
})

test('M7: the fee never exceeds 10% of the total; tiny prices are refused', () => {
  assert.equal(MIN_PRICE_CENTS, 100)
  for (let p = MIN_PRICE_CENTS; p <= 20000; p++) {
    const f = feeCents(p)
    assert.ok(f * 10 <= p + f, `price ${p}: fee ${f} is over 10% of ${p + f}`)
  }
  assert.equal(feeCents(5, true), 0)
  assert.throws(() => feeCents(5), /fee/)
  assert.throws(() => feeCents(99), /minimum/)
  assert.ok('error' in apply(requested(), 'counter', at(H), { priceCents: 99, receiver: RECEIVER }))
  assert.ok(!('error' in apply(requested(), 'counter', at(H), { priceCents: 100, receiver: RECEIVER })))
})

// ---- clocks ----

test('clock: requested + 72h + 1s expires, no effect', () => {
  assert.equal(nextOnClock(requested(), at(72 * H - 1000)), null)
  assert.deepEqual(nextOnClock(requested(), at(72 * H + 1000)), { state: 'expired' })
})

test('clock: countered + 48h lapses, no effect', () => {
  const b = requested({ state: 'countered', replyBy: at(H + 48 * H) })
  assert.equal(nextOnClock(b, at(H + 47 * H)), null)
  assert.deepEqual(nextOnClock(b, at(H + 48 * H)), { state: 'lapsed' })
})

test('clock: accepted + 48h lapses with effect void (the store skips it when nothing is held)', () => {
  assert.equal(nextOnClock(accepted(), at(H + 47 * H)), null)
  assert.deepEqual(nextOnClock(accepted(), at(H + 48 * H)), { state: 'lapsed', effect: 'void' })
})

test('clock: funded past due is missed and voids', () => {
  assert.equal(nextOnClock(funded(), at(10 * D - 1000)), null)
  assert.deepEqual(nextOnClock(funded(), at(10 * D + 1000)), { state: 'missed', effect: 'void' })
})

test('clock: a link pasted before due holds it until due + 24h, not 72h', () => {
  const b = funded({ postSubmittedUrl: 'https://x.com/maya/status/9', postSubmittedAt: at(10 * D - H) })
  assert.equal(nextOnClock(b, at(10 * D + 23 * H)), null)
  assert.deepEqual(nextOnClock(b, at(10 * D + 24 * H)), { state: 'missed', effect: 'void' })
  assert.deepEqual(nextOnClock(b, at(10 * D + 48 * H)), { state: 'missed', effect: 'void' })
  // Pasted after due: no hold.
  const late = funded({ postSubmittedUrl: 'https://x.com/maya/status/9', postSubmittedAt: at(10 * D + H) })
  assert.deepEqual(nextOnClock(late, at(10 * D + 2 * H)), { state: 'missed', effect: 'void' })
})

test('clock: live past flag_by with no seen is null; present captures; gone voids', () => {
  assert.equal(nextOnClock(live(), at(4 * D - 1000), { post: 'present' }), null)
  assert.equal(nextOnClock(live(), at(4 * D + H)), null)
  assert.equal(nextOnClock(live(), at(4 * D + H), {}), null)
  assert.deepEqual(nextOnClock(live(), at(4 * D + H), { post: 'present' }), { state: 'released', effect: 'capture' })
  assert.deepEqual(nextOnClock(live(), at(4 * D + H), { post: 'gone' }), { state: 'refunded', effect: 'void' })
})

test('clock: a payout due past the authorization expiry is an error state, never a capture', () => {
  assert.deepEqual(nextOnClock(live(), at(46 * D), { post: 'present' }), { state: 'live', error: 'escrow_expired' })
})

test('clock: flagged + 30d is null; final states never move', () => {
  assert.equal(nextOnClock(live({ state: 'flagged' }), at(30 * D), { post: 'present' }), null)
  for (const s of FINAL_STATES) assert.equal(nextOnClock(funded({ state: s }), at(365 * D), { post: 'gone' }), null, s)
})

test('machine: live is refused from accepted (unpaid)', () => {
  const r = apply(accepted(), 'live', at(2 * H), { liveUrl: 'https://x.com/maya/status/1', postId: '1' })
  assert.ok('error' in r)
  assert.ok('error' in apply(requested(), 'live', at(2 * H), { liveUrl: 'https://x.com/maya/status/1', postId: '1' }))
})

test('machine: no clock from accepted ever captures', () => {
  const seens = [undefined, { post: 'present' as const }, { post: 'gone' as const }]
  for (let ms = 0; ms <= 60 * D; ms += H) {
    for (const seen of seens) {
      for (const b of [accepted(), accepted({ paymentInfo: PI, payer: PI.payer, salt: '1', paymentBuiltAt: at(2 * H) })]) {
        const step = nextOnClock(b, at(ms), seen)
        assert.notEqual(step?.effect, 'capture', `+${ms / H}h`)
        if (step) assert.equal(step.state, 'lapsed')
      }
    }
  }
})

// ---- answers ----

test('accept: needs a receiver and a date 72h to 30d out; sets the pay clock', () => {
  const b = requested()
  assert.ok('error' in apply(b, 'accept', at(H), { dueAt: at(10 * D) })) // no receiver
  assert.ok('error' in apply(b, 'accept', at(H), { receiver: RECEIVER })) // no date
  assert.ok('error' in apply(b, 'accept', at(H), { dueAt: at(H + 72 * H - 1000), receiver: RECEIVER }))
  // The latest is the end of the UTC day 30 days out (I-1): its last millisecond passes, the next one is refused.
  const last = endOfUtcDay(at(H + 30 * D))
  assert.ok(!('error' in apply(b, 'accept', at(H), { dueAt: last, receiver: RECEIVER })))
  assert.ok('error' in apply(b, 'accept', at(H), { dueAt: new Date(last.getTime() + 1), receiver: RECEIVER }))
  const ok = apply(b, 'accept', at(H), { dueAt: at(H + 72 * H), receiver: RECEIVER })
  assert.ok(!('error' in ok))
  assert.equal(ok.state, 'accepted')
  assert.equal(ok.effect, undefined)
  assert.deepEqual(ok.patch.acceptedAt, at(H))
  assert.deepEqual(ok.patch.dueAt, at(H + 72 * H))
  assert.equal(ok.patch.receiver, RECEIVER)
  assert.deepEqual(ok.patch.replyBy, at(H + 48 * H))
  // After the reply window it has expired.
  assert.ok('error' in apply(b, 'accept', at(73 * H), { dueAt: at(10 * D), receiver: RECEIVER }))
})

test('counter: price or date, once; a date inside 120h is refused', () => {
  const b = requested()
  assert.ok('error' in apply(b, 'counter', at(H), { receiver: RECEIVER })) // neither price nor date
  const near = apply(b, 'counter', at(H), { dueAt: at(H + 120 * H - 1000), receiver: RECEIVER })
  assert.ok('error' in near)
  const ok = apply(b, 'counter', at(H), { dueAt: at(H + 120 * H), priceCents: 60000, note: 'Needs a longer cut', receiver: RECEIVER })
  assert.ok(!('error' in ok))
  assert.equal(ok.state, 'countered')
  assert.equal(ok.effect, undefined)
  assert.deepEqual(ok.patch.replyBy, at(H + 48 * H))
  assert.equal(ok.patch.receiver, RECEIVER)
  assert.deepEqual(ok.patch.counter, { priceCents: 60000, dueAt: at(H + 120 * H).toISOString(), note: 'Needs a longer cut', at: at(H).toISOString(), answer: null })
  const twice = apply(requested({ counter: ok.patch.counter! }), 'counter', at(2 * H), { priceCents: 50000, receiver: RECEIVER })
  assert.deepEqual(twice, { error: 'One counter per request.' })
  // A price-only counter keeps the preferred date, which then needs 120h too.
  assert.ok('error' in apply(requested({ preferredAt: at(H + 100 * H) }), 'counter', at(H), { priceCents: 60000, receiver: RECEIVER }))
  assert.ok(!('error' in apply(requested(), 'counter', at(H), { priceCents: 60000, receiver: RECEIVER })))
})

test('take_counter applies price and date and sets replyBy = now + 48h', () => {
  const c = apply(requested(), 'counter', at(H), { dueAt: at(12 * D), priceCents: 60000, receiver: RECEIVER })
  assert.ok(!('error' in c))
  const b = requested({ state: 'countered', counter: c.patch.counter!, receiver: RECEIVER, replyBy: c.patch.replyBy! })
  const r = apply(b, 'take_counter', at(5 * H))
  assert.ok(!('error' in r))
  assert.equal(r.state, 'accepted')
  assert.equal(r.patch.priceCents, 60000)
  assert.equal(r.patch.feeCents, 6000)
  assert.equal(r.patch.totalCents, 66000)
  assert.deepEqual(r.patch.dueAt, at(12 * D))
  assert.deepEqual(r.patch.replyBy, at(5 * H + 48 * H))
  assert.deepEqual(r.patch.acceptedAt, at(5 * H))
  assert.equal(r.patch.counter?.answer, 'taken')
  // A date-only counter keeps the offer.
  const d = apply(requested(), 'counter', at(H), { dueAt: at(12 * D), receiver: RECEIVER })
  assert.ok(!('error' in d))
  const r2 = apply(requested({ state: 'countered', counter: d.patch.counter!, receiver: RECEIVER, replyBy: d.patch.replyBy! }), 'take_counter', at(2 * H))
  assert.ok(!('error' in r2) && r2.patch.priceCents === undefined && r2.patch.dueAt?.getTime() === at(12 * D).getTime())
  // A price-only counter takes the preferred date, re-checked against now.
  const p = apply(requested(), 'counter', at(H), { priceCents: 60000, receiver: RECEIVER })
  assert.ok(!('error' in p))
  const pb = requested({ state: 'countered', counter: p.patch.counter!, receiver: RECEIVER, replyBy: p.patch.replyBy! })
  const r3 = apply(pb, 'take_counter', at(2 * H))
  assert.ok(!('error' in r3) && r3.patch.dueAt?.getTime() === at(10 * D).getTime())
})

test('refuse_counter cancels; withdraw from funded is refused; decline needs a reason', () => {
  const b = requested({ state: 'countered', counter: { priceCents: 60000, dueAt: null, note: null, at: at(H).toISOString(), answer: null }, replyBy: at(49 * H) })
  const r = apply(b, 'refuse_counter', at(2 * H))
  assert.ok(!('error' in r))
  assert.equal(r.state, 'cancelled')
  assert.equal(r.effect, undefined)
  assert.equal(r.patch.counter?.answer, 'refused')
  assert.deepEqual(r.patch.closedAt, at(2 * H))

  for (const s of [requested(), b, accepted()]) {
    const w = apply(s, 'withdraw', at(2 * H))
    assert.ok(!('error' in w), s.state)
    assert.equal(w.state, 'cancelled')
  }
  assert.ok('error' in apply(funded(), 'withdraw', at(3 * H)))
  assert.ok('error' in apply(accepted({ pendingTx: { op: 'authorize', effect: 'authorize', to: null, kind: 'authorized', patch: {}, data: {} } }), 'withdraw', at(2 * H)))

  assert.ok('error' in apply(requested(), 'decline', at(H)))
  assert.ok('error' in apply(requested(), 'decline', at(H), { reason: '  ' }))
  const d = apply(requested(), 'decline', at(H), { reason: 'Busy' })
  assert.ok(!('error' in d))
  assert.equal(d.state, 'declined')
  assert.equal(d.effect, undefined)
  assert.equal(d.patch.declineReason, 'Busy')
})

test('authorized: accepted becomes funded; only the stored payment counts', () => {
  const b = accepted({ paymentInfo: PI, payer: PI.payer, salt: '1', paymentBuiltAt: at(2 * H) })
  const r = apply(b, 'authorized', at(2 * H), { authTx: '0xbb' })
  assert.ok(!('error' in r))
  assert.equal(r.state, 'funded')
  assert.deepEqual(r.patch.fundedAt, at(2 * H))
  assert.equal(r.patch.replyBy, null)
  assert.equal(r.patch.authTx, '0xbb')
  assert.ok('error' in apply({ ...b, paymentInfo: null }, 'authorized', at(2 * H)))
  assert.ok('error' in apply({ ...b, salt: '2' }, 'authorized', at(2 * H)))
  assert.ok('error' in apply(requested(), 'authorized', at(2 * H)))
})

test('live opens a 24h window; flag needs a reason before flag_by; owner release captures, refund voids', () => {
  assert.ok('error' in apply(funded(), 'live', at(2 * D), {}))
  const l = apply(funded(), 'live', at(2 * D), { liveUrl: 'https://x.com/maya/status/1', postId: '1', impressions: 900 })
  assert.ok(!('error' in l))
  assert.equal(l.state, 'live')
  assert.deepEqual(l.patch.flagBy, at(2 * D + 24 * H))

  assert.ok('error' in apply(live(), 'flag', at(3 * D + H))) // no reason
  const f = apply(live(), 'flag', at(3 * D + H), { flagReason: 'missing_must_have', note: 'No link' })
  assert.ok(!('error' in f))
  assert.equal(f.state, 'flagged')
  assert.equal(f.patch.flagReason, 'missing_must_have')
  assert.equal(f.patch.flagNote, 'No link')
  assert.ok('error' in apply(live(), 'flag', at(4 * D), { flagReason: 'deleted' }))

  const flagged = live({ state: 'flagged', flagReason: 'deleted' })
  const rel = apply(flagged, 'release', at(5 * D))
  assert.ok(!('error' in rel) && rel.state === 'released' && rel.effect === 'capture')
  const ref = apply(flagged, 'refund', at(5 * D))
  assert.ok(!('error' in ref) && ref.state === 'refunded' && ref.effect === 'void')
  assert.ok('error' in apply(flagged, 'release', at(46 * D)))
})

test('events from the wrong state are refused; a released booking is paid out', () => {
  assert.ok('error' in apply(requested(), 'flag', at(H), { flagReason: 'deleted' }))
  assert.ok('error' in apply(requested(), 'take_counter', at(H)))
  assert.ok('error' in apply(accepted(), 'decline', at(2 * H), { reason: 'Busy' }))
  assert.ok('error' in apply(accepted(), 'accept', at(2 * H), { dueAt: at(10 * D), receiver: RECEIVER }))
  for (const e of ['refund', 'decline', 'withdraw', 'release', 'flag'] as const)
    assert.deepEqual(apply(funded({ state: 'released' }), e, at(H)), { error: 'This booking was already paid out.' })
})

test('dueDateError: 72h lead by default, 30 days at most', () => {
  assert.equal(dueDateError(at(72 * H), T0), null)
  assert.ok(dueDateError(at(72 * H - 1), T0))
  assert.equal(dueDateError(at(30 * D), T0), null)
  // The latest is the end of the UTC day 30 days out (a picked day means its end).
  assert.equal(dueDateError(new Date('2027-01-20T23:59:59.999Z'), T0), null)
  assert.ok(dueDateError(new Date('2027-01-21T00:00:00Z'), T0))
  assert.ok(dueDateError(at(119 * H), T0, COUNTER_DUE_LEAD_MS))
  assert.equal(dueDateError(at(120 * H), T0, COUNTER_DUE_LEAD_MS), null)
  assert.ok(dueDateError(new Date(NaN), T0))
  for (const e of [dueDateError(at(H), T0), dueDateError(at(40 * D), T0), dueDateError(at(H), T0, COUNTER_DUE_LEAD_MS)]) assert.ok(!e!.includes('\u2014'))
})

test('paymentWindowOk: false when authorizationExpiry < due + 2 x 24h + 1h', () => {
  const built = T0
  const auth = PI.authorizationExpiry * 1000
  const dueOk = new Date(auth - 2 * HOLD_MS - H)
  assert.equal(paymentWindowOk(PI, built, dueOk, T0), true)
  assert.equal(paymentWindowOk(PI, built, new Date(dueOk.getTime() + 1000), T0), false)
  assert.equal(paymentWindowOk(PI, built, at(30 * D), T0), true)
  // Policy on the expiries is kept.
  const pre = PI.preApprovalExpiry
  const a = (s: number) => ({ ...PI, authorizationExpiry: s, refundExpiry: s })
  assert.equal(paymentWindowOk({ ...PI, refundExpiry: PI.authorizationExpiry - 1 }, built, at(10 * D), T0), false)
  assert.equal(paymentWindowOk({ ...PI, preApprovalExpiry: T0.getTime() / 1000 + 36 * 60 }, built, at(10 * D), T0), false)
  assert.equal(paymentWindowOk(a(pre + 45 * 86400 - 3600), built, at(10 * D), T0), true)
  assert.equal(paymentWindowOk(a(pre + 45 * 86400 - 3601), built, at(10 * D), T0), false)
  assert.equal(paymentWindowOk(a(pre + 45 * 86400 + 1), built, at(10 * D), T0), false)
})

test('lockWindowOk: pre = the reply deadline, auth = signedAt + 45d, outside the 2-minute margin, auth past due + 49h', () => {
  // Signed at T0 on a request due for an answer at T0 + 72h (a whole second).
  const signedAt = T0
  const replyBy = at(REPLY_MS)
  const pre = replyBy.getTime() / 1000
  const auth = T0.getTime() / 1000 + 45 * 86400
  const LPI: PaymentInfo = { ...PI, preApprovalExpiry: pre, authorizationExpiry: auth, refundExpiry: auth }
  const now = at(24 * H)
  const due = at(14 * D)
  assert.equal(lockWindowOk(LPI, signedAt, replyBy, due, now), true)
  // pre must be the reply deadline to the second.
  assert.equal(lockWindowOk({ ...LPI, preApprovalExpiry: pre + 1 }, signedAt, replyBy, due, now), false)
  assert.equal(lockWindowOk({ ...LPI, preApprovalExpiry: pre - 1 }, signedAt, replyBy, due, now), false)
  // Inside 2 minutes of pre: too late to authorize.
  assert.equal(lockWindowOk(LPI, signedAt, replyBy, due, new Date(replyBy.getTime() - SIGN_MARGIN_MS)), false)
  assert.equal(lockWindowOk(LPI, signedAt, replyBy, due, new Date(replyBy.getTime() - SIGN_MARGIN_MS - 1)), true)
  // auth must outlive due + 2 x 24h + 1h.
  const dueOk = new Date(auth * 1000 - 2 * HOLD_MS - H)
  assert.equal(lockWindowOk(LPI, signedAt, replyBy, dueOk, now), true)
  assert.equal(lockWindowOk(LPI, signedAt, replyBy, new Date(dueOk.getTime() + 1000), now), false)
  // auth within [signedAt + 45d - 1h, signedAt + 45d]; refund = auth.
  const a = (x: number) => ({ ...LPI, authorizationExpiry: x, refundExpiry: x })
  assert.equal(lockWindowOk(a(auth - 3600), signedAt, replyBy, due, now), true)
  assert.equal(lockWindowOk(a(auth - 3601), signedAt, replyBy, due, now), false)
  assert.equal(lockWindowOk(a(auth + 1), signedAt, replyBy, due, now), false)
  assert.equal(lockWindowOk({ ...LPI, refundExpiry: auth - 1 }, signedAt, replyBy, due, now), false)
})

test('every state is one of the listed ones', () => {
  const all: BookingState[] = ['requested', 'countered', 'accepted', 'funded', 'live', 'flagged', 'released', 'declined', 'expired', 'lapsed', 'cancelled', 'missed', 'refunded']
  assert.equal(new Set(all).size, 13)
})

test('I-1: a picked day is its end in UTC; the days the sheets offer are exactly the days the server takes', () => {
  // 15:00 UTC: now + 72h is Dec 24 15:00, so Dec 24 (ending 23:59:59.999Z) is the first day; Dec 23 is not.
  const now = new Date('2026-12-21T15:00:00Z')
  const end = (day: string) => endOfUtcDay(new Date(`${day}T00:00:00Z`))
  assert.equal(end('2026-12-29').toISOString(), '2026-12-29T23:59:59.999Z')
  const accept = dueDayBounds(now, MIN_DUE_LEAD_MS)
  assert.deepEqual(accept, { min: '2026-12-24', max: '2027-01-20' })
  assert.equal(dueDateError(end(accept.min), now), null)
  assert.ok(dueDateError(end('2026-12-23'), now))
  assert.equal(dueDateError(end(accept.max), now), null)
  assert.ok(dueDateError(end('2027-01-21'), now))
  const counter = dueDayBounds(now, COUNTER_DUE_LEAD_MS)
  assert.equal(counter.min, '2026-12-26')
  assert.equal(dueDateError(end(counter.min), now, COUNTER_DUE_LEAD_MS), null)
  assert.ok(dueDateError(end('2026-12-25'), now, COUNTER_DUE_LEAD_MS))
  // Just before midnight and just after: the first day offered is still taken.
  for (const iso of ['2026-12-21T00:00:00Z', '2026-12-21T23:59:59Z', '2026-12-21T00:00:01Z']) {
    const n = new Date(iso)
    const b = dueDayBounds(n)
    assert.equal(dueDateError(end(b.min), n), null, iso)
    assert.equal(dueDateError(end(b.max), n), null, iso)
    assert.ok(dueDateError(new Date(end(b.min).getTime() - D), n), iso)
    assert.ok(dueDateError(new Date(end(b.max).getTime() + 1), n), iso)
  }
})

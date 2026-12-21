import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PaymentInfo } from '../chain/payment-info'
import { apply, feeCents, MIN_PRICE_CENTS, nextOnClock, paymentWindowOk, type Booking } from './machine'

const H = 3600_000
const D = 24 * H
const T0 = new Date('2026-12-21T12:00:00Z')
const at = (ms: number) => new Date(T0.getTime() + ms)

const PI: PaymentInfo = {
  operator: '0x000000000000000000000000000000000000fA4e',
  payer: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  receiver: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
  token: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  maxAmount: 594_000000n,
  preApprovalExpiry: T0.getTime() / 1000 + 1800,
  authorizationExpiry: T0.getTime() / 1000 + 45 * 86400,
  refundExpiry: T0.getTime() / 1000 + 45 * 86400,
  minFeeBps: 0,
  maxFeeBps: 1000,
  feeReceiver: '0x000000000000000000000000000000000000fA4e',
  salt: 1n,
}

/** A Video booking funded at T0: reply by T0+48h, due T0+10d. */
function funded(over: Partial<Booking> = {}): Booking {
  return {
    id: 1,
    code: 'abcdefghij',
    creatorId: 1,
    founderId: 2,
    format: 'video',
    brief: 'Show the app',
    link: null,
    goCode: null,
    priceCents: 54000,
    feeCents: 5400,
    totalCents: 59400,
    feeWaived: false,
    state: 'funded',
    fundedAt: T0,
    replyBy: at(48 * H),
    dueAt: at(10 * D),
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
    payer: PI.payer,
    paymentInfo: PI,
    salt: '1',
    authTx: '0xaa',
    captureTx: null,
    voidTx: null,
    pendingTx: null,
    pendingNonce: null,
    reauth: null,
    stalePaymentInfo: null,
    change: null,
    changeUsed: false,
    declineReason: null,
    flagNote: null,
    impressions: null,
    impressionsD7: null,
    clicks: null,
    createdAt: at(-5 * 60_000),
    updatedAt: T0,
    ...over,
  }
}

test('fee is 10% of the price, rounded to the cent', () => {
  assert.equal(feeCents(54000), 5400)
  assert.equal(feeCents(18000), 1800)
  assert.equal(feeCents(2005), 201) // $20.05 -> $2.005 -> $2.01
  assert.equal(feeCents(2004), 200)
})

test('M7: the fee never exceeds 10% of the total (the escrow maxFeeBps is 1000); tiny prices are refused', () => {
  assert.equal(MIN_PRICE_CENTS, 100)
  for (let p = MIN_PRICE_CENTS; p <= 20000; p++) {
    const f = feeCents(p)
    assert.ok(f * 10 <= p + f, `price ${p}: fee ${f} is over 10% of ${p + f}`)
  }
  assert.equal(feeCents(5, true), 0)
  // Below the minimum, rounding could push the fee past 10% of the total ($0.05 -> $0.01 fee on $0.06).
  assert.throws(() => feeCents(5), /fee/)
  assert.throws(() => feeCents(99), /minimum/)
  assert.deepEqual(apply(funded(), 'change', at(H), { dueAt: at(12 * D), priceCents: 99 }), { error: 'Pick a price of $1 or more.' })
  assert.ok(!('error' in apply(funded(), 'change', at(H), { dueAt: at(12 * D), priceCents: 100 })))
})

test('clock: funded past the 48h reply window expires and voids', () => {
  assert.equal(nextOnClock(funded(), at(48 * H - 1000)), null)
  assert.deepEqual(nextOnClock(funded(), at(48 * H + 1000)), { state: 'expired', effect: 'void' })
})

test('clock: change_requested unanswered for 48h is cancelled and voids', () => {
  const b = funded({ state: 'change_requested', replyBy: at(12 * H + 48 * H) })
  assert.equal(nextOnClock(b, at(12 * H + 47 * H)), null)
  assert.deepEqual(nextOnClock(b, at(12 * H + 48 * H)), { state: 'cancelled', effect: 'void' })
})

test('clock: accepted past the due date is missed and voids', () => {
  const b = funded({ state: 'accepted', acceptedAt: at(H) })
  assert.equal(nextOnClock(b, at(10 * D - 1000)), null)
  assert.deepEqual(nextOnClock(b, at(10 * D + 1000)), { state: 'missed', effect: 'void' })
})

test('clock: live for 48h without a flag releases with a capture', () => {
  const b = funded({ state: 'live', liveAt: at(3 * D), flagBy: at(3 * D + 48 * H) })
  assert.equal(nextOnClock(b, at(3 * D + 47 * H)), null)
  assert.deepEqual(nextOnClock(b, at(3 * D + 48 * H)), { state: 'released', effect: 'capture' })
})

test('clock: flagged never moves on its own, even after 30 days', () => {
  assert.equal(nextOnClock(funded({ state: 'flagged', flagBy: at(5 * D) }), at(30 * D)), null)
})

test('clock: a release due past the authorization expiry is an error state, never a capture', () => {
  const b = funded({ state: 'live', flagBy: at(3 * D) })
  assert.deepEqual(nextOnClock(b, at(45 * D)), { state: 'live', error: 'escrow_expired' })
})

test('clock: pending is abandoned (with a void) at max(created + 30 min, preApprovalExpiry + 2 min); final states never move', () => {
  const p = funded({ state: 'pending', fundedAt: null, replyBy: null, dueAt: null, paymentInfo: null, createdAt: T0 })
  assert.equal(nextOnClock(p, at(29 * 60_000)), null)
  assert.deepEqual(nextOnClock(p, at(30 * 60_000)), { state: 'abandoned', effect: 'void' })
  // Signed 10 minutes after creation: the signature is good until +40 min, so abandon at +42 min.
  const signed = funded({ ...p, paymentInfo: { ...PI, preApprovalExpiry: T0.getTime() / 1000 + 40 * 60 } })
  assert.equal(nextOnClock(signed, at(41 * 60_000)), null)
  assert.deepEqual(nextOnClock(signed, at(42 * 60_000)), { state: 'abandoned', effect: 'void' })
  for (const s of ['declined', 'expired', 'cancelled', 'missed', 'refunded', 'released', 'abandoned'] as const) {
    assert.equal(nextOnClock(funded({ state: s }), at(365 * D)), null, s)
  }
})

test('authorized: only the stored payment counts; pending becomes funded with reply and due clocks from funding', () => {
  const p = funded({ state: 'pending', fundedAt: null, replyBy: null, dueAt: null, authTx: null })
  const r = apply(p, 'authorized', at(60_000), { authTx: '0xbb' })
  assert.ok(!('error' in r))
  assert.equal(r.state, 'funded')
  assert.equal(r.effect, undefined)
  assert.deepEqual(r.patch.fundedAt, at(60_000))
  assert.deepEqual(r.patch.replyBy, at(60_000 + 48 * H))
  assert.deepEqual(r.patch.dueAt, at(60_000 + 10 * D))
  assert.equal(r.patch.authTx, '0xbb')
  assert.equal('paymentInfo' in r.patch, false) // never taken from input
  const post = apply({ ...p, format: 'post' }, 'authorized', T0, { authTx: '0xbb' })
  assert.ok(!('error' in post) && post.patch.dueAt?.getTime() === at(7 * D).getTime())
  const pod = apply({ ...p, format: 'podcast' }, 'authorized', T0, { authTx: '0xbb' })
  assert.ok(!('error' in pod) && pod.patch.dueAt?.getTime() === at(21 * D).getTime())
  const retry = apply(p, 'authorized', T0, {}) // authorized by an earlier attempt: no new hash
  assert.ok(!('error' in retry) && retry.patch.authTx === null)
  assert.ok('error' in apply({ ...p, paymentInfo: null }, 'authorized', T0, { authTx: '0xbb' }))
  const mismatch = (pi: PaymentInfo) => apply({ ...p, paymentInfo: pi }, 'authorized', T0, { authTx: '0xbb' })
  assert.deepEqual(mismatch({ ...PI, salt: 2n }), { error: "The payment doesn't match this booking." })
  assert.ok('error' in mismatch({ ...PI, maxAmount: 1n }))
  assert.ok('error' in apply({ ...p, payer: PI.receiver }, 'authorized', T0, { authTx: '0xbb' }))
  assert.ok('error' in apply(funded(), 'authorized', T0, { authTx: '0xbb' }))
})

test('approve_change refuses a new date less than 24h away', () => {
  const change = { dueAt: at(3 * D).toISOString(), note: null, priceCents: null, feeCents: null, totalCents: null, at: at(H).toISOString(), answer: null }
  const b = funded({ state: 'change_requested', change, changeUsed: true, replyBy: at(3 * D + H) })
  assert.deepEqual(apply(b, 'approve_change', at(2 * D + 1000)), { error: 'That date has passed. Cancel or ask for a new one.' })
  assert.ok(!('error' in apply(b, 'approve_change', at(2 * D))))
})

test('change: one per booking, at most 14 days past the due date', () => {
  const b = funded()
  const ok = apply(b, 'change', at(H), { dueAt: at(15 * D), note: 'Need a week more' })
  assert.ok(!('error' in ok))
  assert.equal(ok.state, 'change_requested')
  assert.equal(ok.patch.changeUsed, true)
  assert.deepEqual(ok.patch.replyBy, at(H + 48 * H))
  assert.equal(ok.patch.change?.dueAt, at(15 * D).toISOString())
  assert.equal(ok.patch.change?.note, 'Need a week more')

  const second = apply({ ...b, changeUsed: true }, 'change', at(H), { dueAt: at(11 * D) })
  assert.deepEqual(second, { error: 'One change per booking.' })

  const far = apply(b, 'change', at(H), { dueAt: at(10 * D + 14 * D + 1000) })
  assert.ok('error' in far && /14 days/.test(far.error))
  assert.ok(!('error' in apply(b, 'change', at(H), { dueAt: at(24 * D) })))
  assert.ok('error' in apply(b, 'change', at(H), {}))
  assert.ok('error' in apply(b, 'change', at(H), { dueAt: at(-D) }))
})

test('change with a lower price: approve patches price, fee and total; a higher one needs a new payment', () => {
  const req = apply(funded(), 'change', at(H), { dueAt: at(12 * D), priceCents: 45000 })
  assert.ok(!('error' in req))
  const b = funded({ state: 'change_requested', change: req.patch.change!, changeUsed: true, replyBy: at(49 * H) })
  const ok = apply(b, 'approve_change', at(2 * H))
  assert.ok(!('error' in ok))
  assert.equal(ok.state, 'funded')
  assert.equal(ok.effect, undefined)
  assert.deepEqual(ok.patch.dueAt, at(12 * D))
  assert.equal(ok.patch.priceCents, 45000)
  assert.equal(ok.patch.feeCents, 4500)
  assert.equal(ok.patch.totalCents, 49500)
  assert.deepEqual(ok.patch.replyBy, at(2 * H + 48 * H))
  assert.equal(ok.patch.change?.answer, 'approved')

  const up = apply(funded(), 'change', at(H), { dueAt: at(12 * D), priceCents: 60000 })
  assert.ok(!('error' in up))
  const hb = funded({ state: 'change_requested', change: up.patch.change!, changeUsed: true, replyBy: at(49 * H) })
  assert.ok('error' in apply(hb, 'approve_change', at(2 * H)))
})

test('cancel_change refunds; decline from funded refunds with the reason', () => {
  const b = funded({ state: 'change_requested', changeUsed: true, replyBy: at(49 * H), change: { dueAt: at(12 * D).toISOString(), note: null, priceCents: null, feeCents: null, totalCents: null, at: at(H).toISOString(), answer: null } })
  const c = apply(b, 'cancel_change', at(2 * H))
  assert.ok(!('error' in c))
  assert.equal(c.state, 'cancelled')
  assert.equal(c.effect, 'void')
  assert.deepEqual(c.patch.closedAt, at(2 * H))

  const d = apply(funded(), 'decline', at(H), { reason: 'Busy' })
  assert.ok(!('error' in d))
  assert.equal(d.state, 'declined')
  assert.equal(d.effect, 'void')
  assert.equal(d.patch.declineReason, 'Busy')
  assert.deepEqual(d.patch.closedAt, at(H))
})

test('accept from expired (or after the reply window) is refused', () => {
  assert.ok('error' in apply(funded({ state: 'expired' }), 'accept', at(H)))
  assert.ok('error' in apply(funded(), 'accept', at(49 * H))) // the clock has passed: it is expired
  const ok = apply(funded(), 'accept', at(H))
  assert.ok(!('error' in ok))
  assert.equal(ok.state, 'accepted')
  assert.deepEqual(ok.patch.acceptedAt, at(H))
})

test('live opens a 48h flag window; flag holds it; owner release captures, refund voids', () => {
  const acc = funded({ state: 'accepted', acceptedAt: at(H) })
  assert.ok('error' in apply(acc, 'live', at(2 * D), {}))
  const l = apply(acc, 'live', at(2 * D), { liveUrl: 'https://x.com/maya/status/1', postId: '1', impressions: 900 })
  assert.ok(!('error' in l))
  assert.equal(l.state, 'live')
  assert.deepEqual(l.patch.flagBy, at(2 * D + 48 * H))
  assert.equal(l.patch.impressions, 900)

  const live = funded({ state: 'live', liveAt: at(2 * D), flagBy: at(4 * D) })
  const f = apply(live, 'flag', at(3 * D), { note: 'No Paid partnership label' })
  assert.ok(!('error' in f))
  assert.equal(f.state, 'flagged')
  assert.equal(f.patch.flagNote, 'No Paid partnership label')
  assert.ok('error' in apply(live, 'flag', at(4 * D))) // window closed
  assert.ok('error' in apply(live, 'flag', at(46 * D))) // closed even when the release clock is stuck on escrow_expired

  const flagged = funded({ state: 'flagged', liveAt: at(2 * D), flagBy: at(4 * D) })
  const rel = apply(flagged, 'release', at(5 * D))
  assert.ok(!('error' in rel))
  assert.equal(rel.state, 'released')
  assert.equal(rel.effect, 'capture')
  assert.deepEqual(rel.patch.releasedAt, at(5 * D))
  const ref = apply(flagged, 'refund', at(5 * D))
  assert.ok(!('error' in ref))
  assert.equal(ref.state, 'refunded')
  assert.equal(ref.effect, 'void')
  assert.ok('error' in apply(flagged, 'release', at(45 * D))) // never capture past the authorization expiry
})

test('events from the wrong state are refused', () => {
  assert.ok('error' in apply(funded(), 'flag', at(H)))
  assert.ok('error' in apply(funded(), 'release', at(H)))
  assert.ok('error' in apply(funded(), 'approve_change', at(H)))
  assert.ok('error' in apply(funded({ state: 'accepted' }), 'decline', at(H)))
  assert.ok('error' in apply(funded({ state: 'declined' }), 'refund', at(H)))
})

test('paymentWindowOk: expiries follow policy', () => {
  const created = T0
  assert.equal(paymentWindowOk(PI, created, T0), true)
  const pre = PI.preApprovalExpiry
  assert.equal(paymentWindowOk({ ...PI, refundExpiry: PI.authorizationExpiry - 1 }, created, T0), false) // refund != authorization
  assert.equal(paymentWindowOk({ ...PI, preApprovalExpiry: T0.getTime() / 1000 + 36 * 60 }, created, T0), false) // signed window too far out
  const auth = (s: number) => ({ ...PI, authorizationExpiry: s, refundExpiry: s })
  assert.equal(paymentWindowOk(auth(pre + 45 * 86400 - 3600), created, T0), true) // 1h tolerance
  assert.equal(paymentWindowOk(auth(pre + 45 * 86400 - 3601), created, T0), false)
  assert.equal(paymentWindowOk(auth(pre + 45 * 86400 + 1), created, T0), false)
  // At funding, the authorization must outlive 21d + 14d + 48h + 48h.
  assert.equal(paymentWindowOk(PI, created, at(45 * D - 39 * D)), true)
  assert.equal(paymentWindowOk(PI, created, at(45 * D - 39 * D + 1000)), false)
})

test('any event on a released booking: already paid out', () => {
  for (const e of ['refund', 'decline', 'cancel_change', 'release', 'flag'] as const) {
    assert.deepEqual(apply(funded({ state: 'released' }), e, at(H)), { error: 'This booking was already paid out.' })
  }
})

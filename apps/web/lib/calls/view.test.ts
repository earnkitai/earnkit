import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPaymentInfo } from '../chain/payment-info'
import { apply, type Applied, type Booking, type EventInput } from '../booking/machine'
import type { BookingView } from '../booking/view'
import { notForLine } from './choices'
import { callView, yourTurn, type CallView } from './view'

/** What each side is told, from the real state machine. */

const M = 60_000
const H = 3600_000
const D = 24 * H
const T0 = new Date('2027-01-04T12:00:00Z')
const at = (ms: number) => new Date(T0.getTime() + ms)
const iso = (ms: number) => at(ms).toISOString()
const PERSON_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const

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
const funded = () => go({ ...accepted(), payer: PAYER, paymentInfo: pi, salt: '1', paymentBuiltAt: T0 }, 'authorized', T0)
const CALL = 5 * D
const live = (ms = CALL) => go(funded(), 'set_time', at(H), { by: 'founder', callAt: at(ms) })
const theirs = () => go(funded(), 'set_time', at(H), { by: 'creator', callAt: at(CALL) })

const seen = (b: Booking, side: 'creator' | 'founder', ms: number, over: Partial<BookingView> = {}): CallView =>
  callView(
    {
      role: side, booking: b, creator: { handle: 'maya', name: 'Maya Chen', avatarUrl: null }, founder: { handle: 'tom', name: 'Tom Reyes', avatarUrl: null, bio: 'Builds tools' },
      wontDo: null, mustHaves: { link: null, tag: null }, counter: b.counter, payoutSaved: true, confirming: false, finishing: false, confirmingSince: null,
      submissionExpired: false, payoutVia: 'wallet', saidFine: false, ...over,
    },
    side,
    at(ms),
  )
const is = (b: Booking, ms: number) => (['founder', 'creator'] as const).map((s) => seen(b, s, ms).screen.is)

test('each state, as the founder and as the person', () => {
  assert.deepEqual(is(requested(), 1), ['asked', 'request'])
  assert.deepEqual(is(go(requested(), 'counter', T0, { priceCents: 30000, receiver: PERSON_WALLET }), 1), ['suggested', 'suggested'])
  assert.deepEqual(is(accepted(), 1), ['pay', 'said_yes'])
  assert.equal(seen(accepted(), 'founder', 1, { confirming: true }).screen.is, 'confirming')
  assert.equal(seen(accepted(), 'creator', 1, { confirming: true }).screen.is, 'said_yes')
  assert.deepEqual(is(funded(), 1), ['pick', 'pick'])
  assert.deepEqual(is(live(), CALL - 1), ['booked', 'booked'])
  assert.deepEqual(is(live(), CALL), ['after', 'after'])
  assert.deepEqual(is(go(live(), 'report', at(CALL + H), { by: 'founder', report: 'no_show' }), CALL + H), ['waiting', 'answer'])
  assert.deepEqual(is(go(live(), 'report', at(CALL + H), { by: 'creator', report: 'other' }), CALL + H), ['review', 'review'])
  assert.deepEqual(is(go(funded(), 'had_call', at(H), { by: 'creator' }), H), ['answer', 'waiting'])
  assert.deepEqual(is(go(live(), 'call_off', at(2 * H), { by: 'founder' }), 2 * H), ['off', 'off'])
  assert.deepEqual(is(go(live(), 'call_off', at(2 * H), { by: 'creator' }), 2 * H), ['moving', 'moving'])
  assert.deepEqual(is(go(live(), 'confirm', at(CALL + H), { by: 'founder' }), CALL + H), ['moving', 'moving'])
})

test('the person sees their own price: no total or fee, and neither side gets a wallet', () => {
  const countered = go(requested(), 'counter', T0, { priceCents: 30000, receiver: PERSON_WALLET, note: 'Prep takes a while' })
  for (const b of [requested(), countered, accepted(), funded(), live(), go(live(), 'call_off', at(2 * H), { by: 'founder' })]) {
    const person = JSON.stringify(seen(b, 'creator', 2 * H))
    assert.doesNotMatch(person, /25000|37500|5000[^0]|7500[^0]/)
    for (const s of [person, JSON.stringify(seen(b, 'founder', 2 * H))]) assert.ok(!s.includes(PERSON_WALLET) && !s.includes(PAYER))
  }
  const s = seen(countered, 'founder', 1).screen
  assert.deepEqual(s.is === 'suggested' && [s.price, s.fee, s.total, s.note], [30000, 7500, 37500, 'Prep takes a while'])
  assert.equal(seen(funded(), 'founder', 1).total, 25000)
})

test('a note for EarnKit stays with its writer; what a report says is told to the other side', () => {
  const b = go(go(live(), 'report', at(CALL + H), { by: 'founder', report: 'no_show', note: 'Waited ten minutes' }), 'answer_report', at(CALL + 2 * H), { by: 'creator', answer: 'disagree', note: 'I was there' })
  const noted = go(b, 'add_note', at(CALL + 3 * H), { by: 'founder', note: 'secret-note' })
  const f = seen(noted, 'founder', CALL + 3 * H)
  const p = seen(noted, 'creator', CALL + 3 * H)
  assert.deepEqual(f.screen.is === 'review' && [f.screen.said, f.screen.mine], ['I was there', 'secret-note'])
  assert.deepEqual(p.screen.is === 'review' && [p.screen.said, p.screen.mine], ['Waited ten minutes', null])
  assert.ok(!JSON.stringify(p).includes('secret-note'))
  assert.deepEqual([f.can.note, p.can.note, f.can.fine, p.can.fine], [false, true, true, false])
})

test('calling off says when the money goes back, before anything is pressed', () => {
  assert.deepEqual(seen(live(), 'founder', 2 * H).can.off, { refunds: iso(26 * H) })
  // Under 48 hours to go: once the call has passed.
  assert.deepEqual(seen(live(), 'founder', CALL - 30 * H).can.off, { refunds: iso(CALL + 15 * M + 24 * H) })
  assert.deepEqual(seen(live(), 'founder', CALL - 23 * H).can.off, { refused: "It's less than 24 hours away, so you can't call it off now." })
  assert.deepEqual(seen(live(), 'creator', CALL - 1).can.off, { refunds: null })
  assert.equal(seen(live(), 'founder', CALL).can.off, null)
  assert.equal(seen(requested(), 'founder', 1).can.off, null)
})

test('moving: from when, the fix, and the refusal in the server\'s words', () => {
  const first = seen(funded(), 'founder', H).can.time!
  assert.deepEqual([first.notice, first.min, first.max], [false, iso(H), iso(30 * D)])
  assert.equal(seen(funded(), 'creator', H).can.time!.min, iso(25 * H))
  assert.equal(seen(live(), 'founder', H + 10 * M).can.time!.fix, true)
  assert.equal(seen(live(), 'founder', H + 31 * M).can.time!.fix, false)
  assert.equal(seen(live(), 'founder', CALL - H).can.time!.refused, "It's less than 24 hours away, so you can't move it now.")
  assert.equal(seen({ ...live(), callMoves: { founder: 5 } }, 'founder', 2 * H).can.time!.refused, "You've moved this call 5 times, which is the most we can do. You can still call it off.")
  assert.equal(seen(live(), 'founder', CALL).can.time, null)
})

test('whose turn it is, and when an open page should look again', () => {
  const turn = (b: Booking, ms: number, over: Partial<BookingView> = {}) => (['founder', 'creator'] as const).map((s) => { const v = seen(b, s, ms, over); return yourTurn(v.screen, s, v.can) })
  assert.deepEqual(turn(requested(), 1), [false, true])
  assert.deepEqual(turn(accepted(), 1), [true, false])
  assert.deepEqual(turn(funded(), 1), [true, false])
  assert.deepEqual(turn(live(), 2 * H), [false, false])
  // The person picked it: the founder says whether it works.
  assert.deepEqual(turn(theirs(), 2 * H), [true, false])
  assert.equal(seen(theirs(), 'founder', 2 * H).can.agree, true)
  assert.deepEqual(turn(live(), CALL + 5 * M), [false, false])
  assert.deepEqual(turn(live(), CALL + 15 * M), [true, true])
  assert.deepEqual(turn(live(), CALL + 15 * M, { saidFine: true }), [true, false])
  assert.equal(seen(live(), 'founder', CALL - 1).changes, iso(CALL))
  assert.equal(seen(requested(), 'founder', 1).changes, iso(72 * H))
})

test('silence: a rushed first time, and a time the founder never agreed to, go to EarnKit', () => {
  const silence = (b: Booking, by: 'creator' | 'founder', ms: number) => { const s = seen(go(b, 'report', at(ms), { by, report: 'no_show' }), by, ms).screen; return s.is === 'waiting' ? s.silence : 'none' }
  assert.equal(silence(live(), 'founder', CALL + H), 'refunded')
  assert.equal(silence(live(), 'creator', CALL + H), 'released')
  assert.equal(silence(live(4 * H), 'founder', 5 * H), null)
  assert.equal(silence(theirs(), 'creator', CALL + H), null)
})

test('what someone does not take calls for, in one line', () => {
  assert.equal(notForLine('Maya', []), null)
  assert.equal(notForLine('Maya', ['agency']), "Maya doesn't take calls for agency services.")
  assert.equal(notForLine('Maya', ['fundraising', 'jobs', 'agency']), "Maya doesn't take calls for fundraising, job requests or agency services.")
})

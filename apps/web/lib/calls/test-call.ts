import assert from 'node:assert/strict'
import { buildPaymentInfo } from '../chain/payment-info'
import { apply, nextOnClock, type Applied, type Booking, type EventInput } from '../booking/machine'
import type { BookingView } from '../booking/view'
import { callView, type CallView } from './view'

/** A call for tests, moved only by the real state machine. */

export const M = 60_000
export const H = 3600_000
export const D = 24 * H
export const T0 = new Date('2027-01-04T12:00:00Z')
export const at = (ms: number) => new Date(T0.getTime() + ms)
export const iso = (ms: number) => at(ms).toISOString()
export const PERSON_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const
export const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const

/** A $200 call asked for at T0. */
export function requested(over: Partial<Booking> = {}): Booking {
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
export const pi = buildPaymentInfo({ payer: PAYER, receiver: PERSON_WALLET, totalCents: 25000, salt: 1n, now: T0, maxFeeBps: 2000 })
export function ok(r: Applied | { error: string }): Applied {
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  return r
}
export const step = (b: Booking, r: Applied): Booking => ({ ...b, ...r.patch, state: r.state })
export const go = (b: Booking, e: Parameters<typeof apply>[1], now: Date, i: EventInput = {}) => step(b, ok(apply(b, e, now, i)))
export const accepted = () => go(requested(), 'accept', T0, { receiver: PERSON_WALLET })
export const funded = () => go({ ...accepted(), payer: PAYER, paymentInfo: pi, salt: '1', paymentBuiltAt: T0 }, 'authorized', T0)
export const CALL = 5 * D
export const live = (ms = CALL) => go(funded(), 'set_time', at(H), { by: 'founder', callAt: at(ms) })
export const theirs = () => go(funded(), 'set_time', at(H), { by: 'creator', callAt: at(CALL) })

/** Runs every clock due by `ms`, as the sweep would. */
export const clocks = (b: Booking, ms: number): Booking => {
  let c = b
  for (let i = 0; i < 8; i++) {
    const s = nextOnClock(c, at(ms))
    if (!s || s.error) break
    c = { ...c, ...(s.patch ?? {}), state: s.state }
  }
  return c
}

export const seen = (b: Booking, side: 'creator' | 'founder', ms: number, over: Partial<BookingView> = {}): CallView =>
  callView(
    {
      role: side, booking: b, creator: { handle: 'maya', name: 'Maya Chen', avatarUrl: null }, founder: { handle: 'tom', name: 'Tom Reyes', avatarUrl: null, bio: 'Builds tools' },
      wontDo: null, mustHaves: { link: null, tag: null }, counter: b.counter, payoutSaved: true, confirming: false, finishing: false, confirmingSince: null,
      submissionExpired: false, payoutVia: 'wallet', paidVia: 'wallet', saidFine: false, ...over,
    },
    side,
    at(ms),
  )

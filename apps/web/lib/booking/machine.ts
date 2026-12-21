import type { Address, Hex } from 'viem'
import { usdcUnits, type PaymentInfo } from '../chain/payment-info'

/**
 * The booking state machine. Pure: no DB, no chain, no clock reads. The store (store.ts) locks the row,
 * asks this module what happens, runs the escrow effect, then persists the patch.
 */

export type BookingState =
  | 'pending' // signature not yet authorized
  | 'funded'
  | 'change_requested'
  | 'accepted'
  | 'live'
  | 'flagged'
  | 'released'
  | 'declined'
  | 'expired'
  | 'cancelled'
  | 'missed'
  | 'refunded'
  | 'abandoned' // pending for 30 minutes; no money moved

export type Format = 'post' | 'video' | 'podcast'

/** States that never move again. */
export const FINAL_STATES: readonly BookingState[] = ['released', 'declined', 'expired', 'cancelled', 'missed', 'refunded', 'abandoned']

export type BookingChange = {
  /** The new due date, ISO. */
  dueAt: string
  note: string | null
  /** Set only when the creator asks for a different price. */
  priceCents: number | null
  feeCents: number | null
  totalCents: number | null
  /** When the creator asked, ISO. */
  at: string
  answer: 'approved' | 'cancelled' | null
}

/** A higher approved price waiting for the founder's new authorization (Task 5). */
export type Reauth = {
  /** The PaymentInfo the founder signs: new salt, maxAmount = the new total, same payer. */
  paymentInfo: PaymentInfo
  /** When it was built, ISO: its payment window counts from here (paymentWindowOk). */
  createdAt: string
  priceCents: number
  feeCents: number
  totalCents: number
}

export type PendingTx = {
  /** The write this transition waits on (its tx is kit.operator_txs at the booking's pending_nonce). */
  op: 'authorize' | 'capture' | 'void'
  /**
   * The effect being run, and the transition it completes when the tx lands (null for authorize).
   * void_rest: after a release, void whatever is still capturable (the booking is already released).
   * reauthorize: the new authorization of a higher price; when it lands the booking swaps to it.
   * void_stale: void stale_payment_info (the authorization a higher price replaced).
   */
  effect: Effect | 'authorize' | 'void_rest' | 'reauthorize' | 'void_stale'
  to: BookingState | null
  kind: string
  /** The transition's patch, JSON (dates as ISO strings). */
  patch: Record<string, unknown>
  data: Record<string, unknown>
  /** Retries so far (hash-less transient errors, or a re-run after a revert); after 5, needs_owner. */
  attempts?: number
  /** When this write first failed or went in flight, ISO (kept across retries; /admin lists it after a day). */
  since?: string
}

/** One kit.bookings row, camelCase. paymentInfo is parsed (bigints), salt stays a decimal string. */
export type Booking = {
  id: number
  code: string
  creatorId: number
  founderId: number
  format: Format
  brief: string
  link: string | null
  goCode: string | null
  priceCents: number
  feeCents: number
  totalCents: number
  /** The founder's first funded booking: no fee, and the PaymentInfo allows none (maxFeeBps 0). */
  feeWaived: boolean
  state: BookingState
  fundedAt: Date | null
  replyBy: Date | null
  dueAt: Date | null
  acceptedAt: Date | null
  liveAt: Date | null
  flagBy: Date | null
  releasedAt: Date | null
  closedAt: Date | null
  liveUrl: string | null
  postId: string | null
  /** The post as the check read it, for the founder's post card. */
  postText: string | null
  postedAt: Date | null
  /**
   * A post link the creator pasted that could not be checked then (X unreachable, the spend cap, or no X
   * credentials). The daily sweep checks it (post-check.ts verifySubmitted). Submitted before due_at, it
   * holds the missed clock.
   */
  postSubmittedUrl: string | null
  postSubmittedAt: Date | null
  /** Why X refused the last waiting link (shown to the creator); cleared by the next submission. */
  postRejectReason: string | null
  /** The due date before the one rejection grace moved it (null: the grace is unused). */
  dueBeforeGrace: Date | null
  payer: Address | null
  paymentInfo: PaymentInfo | null
  salt: string
  authTx: Hex | null
  captureTx: Hex | null
  voidTx: Hex | null
  /** A write that timed out; nothing else moves until its receipt resolves it (store.ts). */
  pendingTx: PendingTx | null
  /** The kit.operator_txs nonce pending_tx waits on; null for a hash-less retry. */
  pendingNonce: number | null
  /** A higher approved price waiting for its new authorization. */
  reauth: Reauth | null
  /** An authorization held but never to be captured: voided by the store (void_stale). */
  stalePaymentInfo: PaymentInfo | null
  change: BookingChange | null
  changeUsed: boolean
  declineReason: string | null
  flagNote: string | null
  impressions: number | null
  impressionsD7: number | null
  clicks: number | null
  createdAt: Date
  updatedAt: Date
}

export type Event =
  | 'authorized'
  | 'reauthorized'
  | 'accept'
  | 'change'
  | 'approve_change'
  | 'cancel_change'
  | 'decline'
  | 'live'
  | 'flag'
  | 'release'
  | 'refund'

/** What each event reads. Unused fields are ignored. */
export type EventInput = {
  /** authorized, reauthorized: set only by the store, from its own authorize call. */
  authTx?: Hex
  /** change */
  dueAt?: Date
  priceCents?: number
  /** change, flag */
  note?: string
  /** decline */
  reason?: string
  /** live */
  liveUrl?: string
  postId?: string
  impressions?: number
  postText?: string
  postedAt?: Date
}

export type Effect = 'void' | 'capture'
export type Patch = Partial<Omit<Booking, 'id' | 'code' | 'creatorId' | 'founderId' | 'createdAt' | 'updatedAt'>>
export type ClockStep = { state: BookingState; effect?: Effect; error?: 'escrow_expired' }
export type Applied = { state: BookingState; patch: Patch; effect?: Effect }

const H = 3600_000
const D = 24 * H
export const PENDING_MS = 30 * 60_000
/** A signed payment can still be authorized until preApprovalExpiry; abandon only after it plus this grace. */
export const PENDING_GRACE_MS = 2 * 60_000
/** The authorization must outlive the longest path: podcast due + one change + reply windows (21d + 14d + 48h + 48h). */
export const AUTH_MIN_AHEAD_MS = (21 + 14) * D + 48 * H + 48 * H
/** An approved change must leave the creator at least this long before the new due date. */
export const MIN_CHANGE_LEAD_MS = 24 * 3600_000
export const REPLY_MS = 48 * H
/** A waiting post link holds the missed clock at most this long past the due date. */
export const SUBMISSION_HOLD_MS = 72 * H
export const FLAG_MS = 48 * H
/** A late confirmed post must leave its release at least this long before the authorization expires. */
export const CONFIRM_MARGIN_MS = H
export const MAX_CHANGE_MS = 14 * D
export const DUE_DAYS: Record<Format, number> = { post: 7, video: 10, podcast: 21 }
const NOTE_MAX = 500

/**
 * The PaymentInfo's expiries follow policy (buildPaymentInfo): signed within 35 min of creation, refund
 * expiry = authorization expiry = preApprovalExpiry + 45d (1h tolerance below, none above), and the
 * authorization outlives the longest booking path from `now` (funding).
 */
export function paymentWindowOk(pi: PaymentInfo, createdAt: Date, now: Date): boolean {
  const pre = pi.preApprovalExpiry * 1000
  const auth = pi.authorizationExpiry * 1000
  return (
    pi.refundExpiry === pi.authorizationExpiry &&
    pre <= createdAt.getTime() + 35 * 60_000 &&
    auth >= pre + 45 * D - H &&
    auth <= pre + 45 * D &&
    auth >= now.getTime() + AUTH_MIN_AHEAD_MS
  )
}

/** fee = round(price x 10%, to the cent); 0 when waived (the founder's first booking). */
/** The lowest price a booking or a change may have ($1). Below it the rounded fee could pass 10% of the total. */
export const MIN_PRICE_CENTS = 100

/**
 * 10% of the price, rounded to the cent (0 when waived). The escrow caps the fee at maxFeeBps 1000 of the
 * captured total, so this asserts fee * 10 <= price + fee and refuses a price under MIN_PRICE_CENTS (M7).
 */
export function feeCents(priceCents: number, waived = false): number {
  if (waived) return 0
  if (!Number.isSafeInteger(priceCents) || priceCents < MIN_PRICE_CENTS) throw new Error(`feeCents: price ${priceCents} is under the minimum`)
  const fee = Math.round(priceCents / 10)
  if (fee * 10 > priceCents + fee) throw new Error(`feeCents: fee ${fee} is over 10% of the total`)
  return fee
}

const plus = (d: Date, ms: number) => new Date(d.getTime() + ms)
const reached = (now: Date, t: Date | null) => t !== null && now.getTime() >= t.getTime()
/** Capture is refused by the contract from authorizationExpiry on, so we never try. */
export function pastCaptureLimit(b: Booking, now: Date): boolean {
  return b.paymentInfo !== null && now.getTime() >= b.paymentInfo.authorizationExpiry * 1000
}

/** The fields every transition into `to` sets. */
export function transitionPatch(to: BookingState, now: Date): Patch {
  if (to === 'released') return { releasedAt: now, closedAt: now }
  if (FINAL_STATES.includes(to)) return { closedAt: now }
  return {}
}

/** A post link submitted before due_at still holds the missed clock at `now` (until due_at + 72h). */
export function submissionHolds(b: Booking, now: Date): boolean {
  if (!b.postSubmittedAt || !b.dueAt || b.postSubmittedAt.getTime() >= b.dueAt.getTime()) return false
  return now.getTime() < b.dueAt.getTime() + SUBMISSION_HOLD_MS
}

/** The clock step due at `now`, or null. Flagged and final bookings never move on their own. */
export function nextOnClock(b: Booking, now: Date): ClockStep | null {
  switch (b.state) {
    case 'pending': {
      // Abandon only once the signature can no longer be authorized; void anything that was (store skips when nothing is held).
      let deadline = b.createdAt.getTime() + PENDING_MS
      if (b.paymentInfo) deadline = Math.max(deadline, b.paymentInfo.preApprovalExpiry * 1000 + PENDING_GRACE_MS)
      return now.getTime() >= deadline ? { state: 'abandoned', effect: 'void' } : null
    }
    case 'funded':
      return reached(now, b.replyBy) ? { state: 'expired', effect: 'void' } : null
    case 'change_requested':
      return reached(now, b.replyBy) ? { state: 'cancelled', effect: 'void' } : null
    case 'accepted':
      // A link pasted in time waits for its check, at most 72h past due (then missed as usual; a rejection
      // restarts the clock).
      if (submissionHolds(b, now)) return null
      return reached(now, b.dueAt) ? { state: 'missed', effect: 'void' } : null
    case 'live':
      if (!reached(now, b.flagBy)) return null
      // Unreachable with a 45-day authorization; if it happens, the owner decides.
      if (pastCaptureLimit(b, now)) return { state: 'live', error: 'escrow_expired' }
      return { state: 'released', effect: 'capture' }
    default:
      return null
  }
}

const FROM: Record<Event, BookingState> = {
  authorized: 'pending',
  reauthorized: 'change_requested',
  accept: 'funded',
  change: 'funded',
  decline: 'funded',
  approve_change: 'change_requested',
  cancel_change: 'change_requested',
  live: 'accepted',
  flag: 'live',
  release: 'flagged',
  refund: 'flagged',
}

export const PAID_OUT = 'This booking was already paid out.'
export const HIGHER_PRICE = 'A higher price needs a new payment.'

/** The change asks for a higher total than is held: approving it needs a new authorization. */
export function needsReauth(b: Booking): boolean {
  const t = b.change?.totalCents
  return t !== null && t !== undefined && t > b.totalCents
}

/** Why the founder can't approve the change now (null: they can). Shared by approve_change and the re-authorization. */
export function changeApprovalError(b: Booking, now: Date): string | null {
  if (b.state !== 'change_requested') return "This booking can't do that now."
  const c = b.change
  if (!c) return 'There is no change to answer.'
  if (reached(now, b.replyBy)) return 'This booking has moved on. Refresh to see where it is.'
  if (new Date(c.dueAt).getTime() < now.getTime() + MIN_CHANGE_LEAD_MS) return 'That date has passed. Cancel or ask for a new one.'
  return null
}

const clean = (s: string | undefined) => {
  const t = s?.trim()
  return t ? t : null
}

/** The result of `event` on `b` at `now`. Pure; refuses anything a clock has already overtaken. */
export function apply(b: Booking, event: Event, now: Date, input: EventInput = {}): Applied | { error: string } {
  if (b.state === 'released') return { error: PAID_OUT }
  if (b.state !== FROM[event]) return { error: "This booking can't do that now." }
  const due = nextOnClock(b, now)
  if (due && !due.error) return { error: 'This booking has moved on. Refresh to see where it is.' }

  switch (event) {
    case 'authorized': {
      // Only the stored payment info counts; store.authorizeAndFund has checked it field by field and on chain.
      const pi = b.paymentInfo
      const payer = b.payer
      if (!pi || !payer) return { error: 'The payment is missing.' }
      if (pi.salt.toString() !== b.salt || pi.maxAmount !== usdcUnits(b.totalCents) || pi.payer.toLowerCase() !== payer.toLowerCase())
        return { error: "The payment doesn't match this booking." }
      return {
        state: 'funded',
        patch: {
          fundedAt: now,
          replyBy: plus(now, REPLY_MS),
          dueAt: plus(now, DUE_DAYS[b.format] * D),
          payer,
          authTx: input.authTx ?? b.authTx,
        },
      }
    }
    case 'accept':
      return { state: 'accepted', patch: { acceptedAt: now } }
    case 'change': {
      if (b.changeUsed) return { error: 'One change per booking.' }
      const d = input.dueAt
      if (!(d instanceof Date) || Number.isNaN(d.getTime())) return { error: 'Pick a new date.' }
      if (d.getTime() <= now.getTime()) return { error: 'Pick a date in the future.' }
      if (b.dueAt && d.getTime() > b.dueAt.getTime() + MAX_CHANGE_MS) return { error: 'A new date can be at most 14 days after the due date.' }
      let price: Pick<BookingChange, 'priceCents' | 'feeCents' | 'totalCents'> = { priceCents: null, feeCents: null, totalCents: null }
      if (input.priceCents !== undefined && input.priceCents !== b.priceCents) {
        if (!Number.isSafeInteger(input.priceCents) || input.priceCents < MIN_PRICE_CENTS) return { error: 'Pick a price of $1 or more.' }
        const fee = feeCents(input.priceCents, b.feeWaived)
        price = { priceCents: input.priceCents, feeCents: fee, totalCents: input.priceCents + fee }
      }
      const note = clean(input.note)
      if (note && note.length > NOTE_MAX) return { error: `Keep the note under ${NOTE_MAX} characters.` }
      return {
        state: 'change_requested',
        patch: {
          change: { dueAt: d.toISOString(), note, ...price, at: now.toISOString(), answer: null },
          changeUsed: true,
          replyBy: plus(now, REPLY_MS),
        },
      }
    }
    case 'approve_change': {
      const c = b.change
      const no = changeApprovalError(b, now)
      if (no || !c) return { error: no ?? 'There is no change to answer.' }
      // A higher total needs a fresh authorization of the new amount (store.authorizeChange), not a patch.
      if (needsReauth(b)) return { error: HIGHER_PRICE }
      const price = c.priceCents !== null && c.feeCents !== null && c.totalCents !== null ? { priceCents: c.priceCents, feeCents: c.feeCents, totalCents: c.totalCents } : {}
      return {
        state: 'funded',
        patch: { ...price, dueAt: new Date(c.dueAt), replyBy: plus(now, REPLY_MS), change: { ...c, answer: 'approved' } },
      }
    }
    case 'reauthorized': {
      // Only store.authorizeChange (or its landed tx) calls this, after checking the new PaymentInfo field by
      // field and on chain. The lead time was checked before the authorize was sent, so it is not re-checked.
      const c = b.change
      const r = b.reauth
      if (!c || !r || c.totalCents === null || !needsReauth(b)) return { error: 'There is no change to answer.' }
      if (r.totalCents !== c.totalCents || r.paymentInfo.maxAmount !== usdcUnits(r.totalCents) || r.priceCents + r.feeCents !== r.totalCents)
        return { error: "The payment doesn't match this booking." }
      return {
        state: 'funded',
        patch: {
          priceCents: r.priceCents,
          feeCents: r.feeCents,
          totalCents: r.totalCents,
          paymentInfo: r.paymentInfo,
          salt: r.paymentInfo.salt.toString(),
          authTx: input.authTx ?? null,
          reauth: null,
          dueAt: new Date(c.dueAt),
          replyBy: plus(now, REPLY_MS),
          change: { ...c, answer: 'approved' },
        },
      }
    }
    case 'cancel_change':
      return {
        state: 'cancelled',
        effect: 'void',
        patch: { ...transitionPatch('cancelled', now), ...(b.change ? { change: { ...b.change, answer: 'cancelled' as const } } : {}) },
      }
    case 'decline': {
      const reason = clean(input.reason)
      if (reason && reason.length > NOTE_MAX) return { error: `Keep the reason under ${NOTE_MAX} characters.` }
      return { state: 'declined', effect: 'void', patch: { ...transitionPatch('declined', now), declineReason: reason } }
    }
    case 'live':
      return liveApplied(now, input)
    case 'flag': {
      // The clock guard above lets escrow_expired through, so check the window here too.
      if (reached(now, b.flagBy)) return { error: 'The 48 hours to flag this have passed.' }
      const note = clean(input.note)
      if (note && note.length > NOTE_MAX) return { error: `Keep the note under ${NOTE_MAX} characters.` }
      return { state: 'flagged', patch: { flagNote: note } }
    }
    case 'release':
      if (pastCaptureLimit(b, now)) return { error: 'The escrow authorization has expired, so this can only be refunded.' }
      return { state: 'released', effect: 'capture', patch: transitionPatch('released', now) }
    case 'refund':
      return { state: 'refunded', effect: 'void', patch: transitionPatch('refunded', now) }
  }
}

function liveApplied(now: Date, input: EventInput): Applied | { error: string } {
  const url = clean(input.liveUrl)
  const postId = clean(input.postId)
  if (!url || !postId) return { error: 'Paste a link to your post on X.' }
  const impressions = Number.isSafeInteger(input.impressions) ? input.impressions! : null
  const postText = typeof input.postText === 'string' ? input.postText.slice(0, 4000) : null
  const postedAt = input.postedAt instanceof Date && !Number.isNaN(input.postedAt.getTime()) ? input.postedAt : null
  return {
    state: 'live',
    patch: { liveAt: now, flagBy: plus(now, FLAG_MS), liveUrl: url, postId, impressions, postText, postedAt, postSubmittedUrl: null, postSubmittedAt: null, postRejectReason: null },
  }
}

/**
 * The sweep confirmed a waiting post link with X (Task 6). It goes live even past the hold (due + 72h): the
 * link was pasted before the due date and X says the post is good, so the hold's expiry never voids it.
 * Only while still accepted with a link submitted before the due date.
 */
export function confirmSubmitted(b: Booking, now: Date, input: EventInput): Applied | { error: string } {
  if (b.state !== 'accepted' || !b.postSubmittedUrl || !b.postSubmittedAt || !b.dueAt || b.postSubmittedAt.getTime() >= b.dueAt.getTime())
    return { error: "This booking can't do that now." }
  // The release at flag_by must still be capturable: never go live so late that the flag window ends within
  // an hour of the authorization expiry. The hold then runs out into missed and a void (the founder is refunded).
  if (b.paymentInfo && now.getTime() + FLAG_MS >= b.paymentInfo.authorizationExpiry * 1000 - CONFIRM_MARGIN_MS)
    return { error: 'Too late to release this payment. It goes back to the founder.' }
  return liveApplied(now, input)
}

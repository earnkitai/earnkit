import type { Address, Hex } from 'viem'
import { usdcUnits, type PaymentInfo } from '../chain/payment-info'
import type { CallTopic, Format } from '../formats'
import { applyCall, callClock, callPickBy, callWindowEnd, isCallEvent, type CallDecision, type CallEvent, type CallInput, type CallNotes, type CallReport, type Side } from './call-rules'
import { CANT, clean, COUNTER_MS, LIVE_OVERDUE_MS, MAX_PRICE_CENTS, MIN_PRICE_CENTS, MOVED, NO_WALLET, NOTE_MAX, ONE_COUNTER, PAID_OUT, pastCaptureLimit, PAY_MS, plus, pricePatch, reached, validDate, validReceiver } from './rules'

export type { CallDecision, CallEvent, CallReport, Side } from './call-rules'
export type { CallTopic, Format }
export { feeCents, MAX_PRICE_CENTS, maxFeeBpsFor, MIN_PRICE_CENTS, ONE_COUNTER, PAID_OUT, pastCaptureLimit } from './rules'

/**
 * The booking state machine. Pure: no DB, no chain, no clock reads. The store (store.ts) locks the row,
 * asks this module what happens, runs the escrow effect, then persists the patch. What is different for a call (v8.0)
 * lives in call-rules.ts; this file only hands over to it.
 */

export type BookingState =
  | 'requested' // sent by the founder, no money
  | 'countered' // the creator's one counter, no money
  | 'accepted' // the yes, unpaid (shown as Accepted)
  | 'funded' // paid into escrow, waiting for the post (shown as Locked)
  | 'live'
  | 'flagged'
  | 'released' // Paid
  | 'declined'
  | 'expired' // requested with no answer
  | 'lapsed' // a counter or a yes with no next step
  | 'cancelled'
  | 'missed'
  | 'refunded'

/** States that never move again. */
export const FINAL_STATES: readonly BookingState[] = ['released', 'declined', 'expired', 'lapsed', 'cancelled', 'missed', 'refunded']
/** States with no money in escrow (the payment is built and authorized only from accepted). */
export const UNPAID_STATES: readonly BookingState[] = ['requested', 'countered', 'accepted']

/** The creator's one counter on a request: a price, a date, or both. */
export type Counter = {
  priceCents: number | null
  /** ISO. */
  dueAt: string | null
  note: string | null
  /** When the creator countered, ISO. */
  at: string
  answer: 'taken' | 'refused' | null
}

/**
 * What a founder may flag on a post, then a call's (call-rules.ts): its reports, and time_not_agreed (the payout came due on
 * a time the founder never agreed to, so the owner decides).
 */
export type FlagReason = 'deleted' | 'missing_must_have' | 'wrong_account' | 'broke_must_have' | CallReport['reason'] | 'time_not_agreed'
/** The reasons of the post flag. */
export const FLAG_REASONS: readonly FlagReason[] = ['deleted', 'missing_must_have', 'wrong_account', 'broke_must_have']

export type PendingTx = {
  /** The write this transition waits on (its tx is kit.operator_txs at the booking's pending_nonce). */
  op: 'authorize' | 'capture' | 'void'
  /**
   * The effect being run, and the transition it completes when the tx lands (null for authorize).
   * void_rest: after a release, void whatever is still capturable (the booking is already released).
   */
  effect: Effect | 'authorize' | 'void_rest'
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

/**
 * Lock it on yes (v7.3 Task 6): the payment the founder pre-signed at request time, kept until the yes. Nothing
 * goes on chain before it. paymentInfo has payer 0x0 (the signed nonce never carries one); replyBy is the
 * request's reply deadline at signing (= paymentInfo.preApprovalExpiry), signedAt when it was built (its
 * authorization expiry counts from here). signature and payer are null until the founder signs.
 */
export type BookingLock = {
  paymentInfo: PaymentInfo
  salt: string
  priceCents: number
  feeWaived: boolean
  feeCents: number
  totalCents: number
  receiver: Address
  /** ISO. */
  replyBy: string
  /** ISO. */
  signedAt: string
  signature: Hex | null
  payer: Address | null
}

/** One kit.bookings row, camelCase. paymentInfo is parsed (bigints), salt stays a decimal string. */
export type Booking = {
  id: number
  code: string
  creatorId: number
  founderId: number
  format: Format
  brief: string
  /** The must-have link (null when not ticked). */
  link: string | null
  /** The must-have tag, like @devtom (null when not ticked). */
  mustTag: string | null
  /** The founder's post a reply or a quote is for (null for other formats). Never public. */
  targetPostId: string | null
  targetUrl: string | null
  /** The founder's preferred post date. */
  preferredAt: Date | null
  /** The offer, then the agreed price. Fee and total are provisional until pay. */
  priceCents: number
  feeCents: number
  totalCents: number
  /** The founder's first funded booking: no fee, and the PaymentInfo allows none (maxFeeBps 0). */
  feeWaived: boolean
  state: BookingState
  counter: Counter | null
  /** The creator's payout wallet, fixed at the yes; the PaymentInfo receiver. */
  receiver: Address | null
  /** When the PaymentInfo was built (pay time): its window counts from here. */
  paymentBuiltAt: Date | null
  flagReason: FlagReason | null
  postRecheckedAt: Date | null
  postGoneAt: Date | null
  fundedAt: Date | null
  /** The current state's answer deadline (requested, countered, accepted). */
  replyBy: Date | null
  /** Sent to a creator who wasn't live (v7.3): 7 days to reply, counts toward the 5-offer cap. Fixed at request time. */
  unclaimed: boolean
  /** The post date. A call: the last moment to pick a time (set when paid). */
  dueAt: Date | null
  acceptedAt: Date | null
  liveAt: Date | null
  /** Payout time: live + 24h (a call: its end + 24h). */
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
   * credentials). The sweep checks it (post-check.ts verifySubmitted). Submitted before due_at, it holds the
   * missed clock at most HOLD_MS.
   */
  postSubmittedUrl: string | null
  postSubmittedAt: Date | null
  /**
   * Funded: why the last pasted post was refused (shown to the creator; cleared by the next submission). Live: why
   * the payout re-read won't pay (wrong format), for /admin.
   */
  postRejectReason: string | null
  /** The due date before the one rejection grace moved it (null: the grace is unused). */
  dueBeforeGrace: Date | null
  /** Null until pay. */
  payer: Address | null
  paymentInfo: PaymentInfo | null
  salt: string | null
  authTx: Hex | null
  captureTx: Hex | null
  voidTx: Hex | null
  /** A write that timed out; nothing else moves until its receipt resolves it (store.ts). */
  pendingTx: PendingTx | null
  /** The kit.operator_txs nonce pending_tx waits on; null for a hash-less retry. */
  pendingNonce: number | null
  declineReason: string | null
  flagNote: string | null
  impressions: number | null
  impressionsD7: number | null
  /** The pre-signed lock (v7.3), or null. Never changed by a transition: only lock.ts writes it. */
  lock?: BookingLock | null
  /** A call (v8.0): what it is about. Fixed at request time. */
  callTopic?: CallTopic | null
  /** A call: the agreed time (state live). */
  callAt?: Date | null
  /** A call: until when the founder may call it off. */
  callOffBy?: Date | null
  /** A call: the founder entered or agreed to callAt, so silence may pay for it. */
  callAgreed?: boolean
  /** A call: what someone reported or claimed, and the other side's answer (state flagged). */
  callReport?: CallReport | null
  /** A call: a refund or a payout that is decided, saved before anything is sent to the chain. */
  callDecision?: CallDecision | null
  /** A call: until when the founder may correct the first time they entered. Null once it changed in any way. */
  callFixBy?: Date | null
  /** A call: every time entered for it that has not passed, moved ones too. ISO. A cancel waits for the near ones. */
  callTimes?: string[] | null
  /** A call: how often each side moved it (call-rules.ts CALL_MOVES). */
  callMoves?: Partial<Record<Side, number>> | null
  /** A call: when a dispute became the owner's to decide (state flagged). */
  callOwnerSince?: Date | null
  /** A call: one more note from each side, while the owner decides. */
  callNotes?: CallNotes | null
  /** A call: failed tries at moving the money for this decision, and no new one before callRetryAt (store.ts). */
  callTries?: number
  callRetryAt?: Date | null
  createdAt: Date
  updatedAt: Date
}

export type Event = 'accept' | 'counter' | 'take_counter' | 'refuse_counter' | 'withdraw' | 'decline' | 'authorized' | 'live' | 'flag' | 'release' | 'refund' | CallEvent

/** What each event reads. Unused fields are ignored. */
export type EventInput = {
  /** accept, counter */
  dueAt?: Date
  /** counter */
  priceCents?: number
  /** counter, flag */
  note?: string
  /** decline */
  reason?: string
  /** accept, counter: the creator's payout wallet */
  receiver?: Address
  /** flag */
  flagReason?: FlagReason
  /** authorized: set only by the store, from its own authorize call. */
  authTx?: Hex
  /** live */
  liveUrl?: string
  postId?: string
  impressions?: number
  postText?: string
  postedAt?: Date
} & CallInput

export type Effect = 'void' | 'capture'
export type Patch = Partial<Omit<Booking, 'id' | 'code' | 'creatorId' | 'founderId' | 'targetPostId' | 'targetUrl' | 'unclaimed' | 'lock' | 'callTopic' | 'createdAt' | 'updatedAt'>>
/** patch (a call only): what to write down; nothing is sent in the same step, and the clocks run again after it is committed. */
export type ClockStep = { state: BookingState; effect?: Effect; error?: 'escrow_expired'; patch?: Patch }
export type Applied = { state: BookingState; patch: Patch; effect?: Effect }
/** The payout re-read of a live post (Task 6), done outside the row lock. */
export type Seen = { post?: 'present' | 'gone' }

const H = 3600_000
const D = 24 * H
/** The creator answers a request within this. */
export const REPLY_MS = 72 * H
/** A creator who isn't live answers within this: they first have to find out (v7.3). */
export const UNCLAIMED_REPLY_MS = 7 * D
/** The founder answers a counter within this. */
export { COUNTER_MS }
/** The founder pays within this of the yes. */
export { PAY_MS }
/** A waiting post link holds the missed clock at most this long past due; the payout comes this long after live. */
export const HOLD_MS = 24 * H
/**
 * A live booking still live this long past its payout time (flag_by) is overdue on /admin ("Payout waiting
 * on X": the re-read can't decide). From then on the owner may release or refund it like a flagged one.
 */
export { LIVE_OVERDUE_MS }
/** A post date must be at least this long after the pay clock could start. */
export const MIN_DUE_LEAD_MS = 72 * H
/** A counter's date (or the preferred date it keeps): 48h to answer + 72h. */
export const COUNTER_DUE_LEAD_MS = 120 * H
/** A post date is at most this far out. */
export const MAX_DUE_MS = 30 * D
/** Pay refuses a due date less than this away. */
export const PAY_MIN_DUE_MS = 24 * H
/** Open requests one founder may have at a time. */
export const MAX_OPEN_REQUESTS = 3
/** Open requests one founder may have at a time to creators who weren't live when asked (v7.3). */
export const MAX_OPEN_UNCLAIMED = 5
/** A late confirmed post must leave its payout at least this long before the authorization expires. */
export const CONFIRM_MARGIN_MS = H
/** The suggested default post date per format (days from now). */
export const DUE_DAYS: Record<Format, number> = { post: 7, video: 10, podcast: 21, reply: 3, quote: 3, call: 7 }

/** The last millisecond of `d`'s day in UTC (23:59:59.999Z): a picked day means the end of that day. */
export function endOfUtcDay(d: Date): Date {
  const e = new Date(d.getTime())
  e.setUTCHours(23, 59, 59, 999)
  return e
}

/** YYYY-MM-DD in UTC. */
const ymd = (d: Date) => d.toISOString().slice(0, 10)

/**
 * The days a date field may offer at `now` (YYYY-MM-DD, UTC), exactly the days dueDateError accepts once a
 * day is read as its end: min is the day of now + lead (its end is always at or after now + lead), max is
 * the day of now + 30 days (dueDateError allows up to the end of that day).
 */
export function dueDayBounds(now: Date, lead: number = MIN_DUE_LEAD_MS): { min: string; max: string } {
  return { min: ymd(new Date(now.getTime() + lead)), max: ymd(new Date(now.getTime() + MAX_DUE_MS)) }
}

/** Why `d` can't be a post date at `now` (null: it can). `lead` is the shortest time from now; the latest is the end of the day 30 days out. */
export function dueDateError(d: Date, now: Date, lead: number = MIN_DUE_LEAD_MS): string | null {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return 'Pick a date.'
  if (d.getTime() < now.getTime() + lead) return `Pick a date at least ${Math.round(lead / D)} days out.`
  if (d.getTime() > endOfUtcDay(new Date(now.getTime() + MAX_DUE_MS)).getTime()) return 'Pick a date within 30 days.'
  return null
}

/**
 * The PaymentInfo's expiries follow policy (buildPaymentInfo): signed within 35 min of being built, refund
 * expiry = authorization expiry = preApprovalExpiry + 45d (1h tolerance below, none above), and the
 * authorization outlives the longest path from the due date: link hold + payout + 1h.
 */
export function paymentWindowOk(pi: PaymentInfo, builtAt: Date, dueAt: Date, now: Date): boolean {
  const pre = pi.preApprovalExpiry * 1000
  const auth = pi.authorizationExpiry * 1000
  return (
    pi.refundExpiry === pi.authorizationExpiry &&
    pre <= builtAt.getTime() + 35 * 60_000 &&
    auth >= pre + 45 * D - H &&
    auth <= pre + 45 * D &&
    auth > now.getTime() &&
    auth >= dueAt.getTime() + 2 * HOLD_MS + H
  )
}

/** What paymentWindowOk measures from: a post's due date (null: none yet), or the end of the longest call path. */
export function payWindowEnd(b: Booking, now: Date): Date | null {
  return b.format === 'call' ? callWindowEnd(now) : b.dueAt
}

/** A stored payment stays signable (and a lock usable) until this long before its pre-approval expires. */
export const SIGN_MARGIN_MS = 2 * 60_000

/**
 * The expiries of a lock signed at request time (v7.3 Task 6): preApprovalExpiry = the reply deadline at
 * signing, refund expiry = authorization expiry = signedAt + 45d (1h tolerance below, none above), at least
 * SIGN_MARGIN_MS left before the pre-approval expires, and the authorization outlives the longest path from the
 * due date: link hold + payout + 1h.
 */
export function lockWindowOk(pi: PaymentInfo, signedAt: Date, replyBy: Date, dueAt: Date, now: Date): boolean {
  const pre = pi.preApprovalExpiry * 1000
  const auth = pi.authorizationExpiry * 1000
  const signed = signedAt.getTime()
  return (
    pi.preApprovalExpiry === Math.floor(replyBy.getTime() / 1000) &&
    pi.refundExpiry === pi.authorizationExpiry &&
    auth >= signed + 45 * D - H &&
    auth <= signed + 45 * D &&
    now.getTime() < pre - SIGN_MARGIN_MS &&
    auth >= dueAt.getTime() + 2 * HOLD_MS + H
  )
}

/** A live booking more than LIVE_OVERDUE_MS past its payout time: the owner may decide it (owner override, Task 6 r1). */
export function liveOverdue(b: Booking, now: Date): boolean {
  return b.state === 'live' && b.flagBy !== null && now.getTime() > b.flagBy.getTime() + LIVE_OVERDUE_MS
}

/** The fields every transition into `to` sets. */
export function transitionPatch(to: BookingState, now: Date): Patch {
  if (to === 'released') return { releasedAt: now, closedAt: now }
  if (FINAL_STATES.includes(to)) return { closedAt: now }
  return {}
}

/** A post link submitted before due_at still holds the missed clock at `now` (until due_at + HOLD_MS). */
export function submissionHolds(b: Booking, now: Date): boolean {
  if (!b.postSubmittedAt || !b.dueAt || b.postSubmittedAt.getTime() >= b.dueAt.getTime()) return false
  return now.getTime() < b.dueAt.getTime() + HOLD_MS
}

/**
 * The clock step due at `now`, or null. Flagged and final bookings never move on their own. A live booking
 * moves at flag_by only on the payout re-read (`seen`, Task 6): present captures, gone voids, unknown waits.
 * No clock from an unpaid state ever captures. A paid call has its own clocks (callClock) and never reads X.
 */
export function nextOnClock(b: Booking, now: Date, seen: Seen = {}): ClockStep | null {
  if (b.format === 'call' && !UNPAID_STATES.includes(b.state)) return callClock(b, now)
  switch (b.state) {
    case 'requested':
      return reached(now, b.replyBy) ? { state: 'expired' } : null
    case 'countered':
      return reached(now, b.replyBy) ? { state: 'lapsed' } : null
    case 'accepted':
      // A payment may have been authorized without funding the row: void it (the store skips when nothing is held).
      return reached(now, b.replyBy) ? { state: 'lapsed', effect: 'void' } : null
    case 'funded':
      // A link pasted in time waits for its check, at most HOLD_MS past due.
      if (submissionHolds(b, now)) return null
      return reached(now, b.dueAt) ? { state: 'missed', effect: 'void' } : null
    case 'live':
      if (!reached(now, b.flagBy)) return null
      // Unreachable with a 45-day authorization; if it happens, the owner decides.
      if (pastCaptureLimit(b, now)) return { state: 'live', error: 'escrow_expired' }
      if (seen.post === 'present') return { state: 'released', effect: 'capture' }
      if (seen.post === 'gone') return { state: 'refunded', effect: 'void' }
      return null
    default:
      return null
  }
}

const FROM: Record<Exclude<Event, CallEvent>, readonly BookingState[]> = {
  accept: ['requested'],
  counter: ['requested'],
  take_counter: ['countered'],
  refuse_counter: ['countered'],
  withdraw: ['requested', 'countered', 'accepted'],
  decline: ['requested'],
  authorized: ['accepted'],
  live: ['funded'],
  flag: ['live'],
  release: ['flagged', 'live'],
  refund: ['flagged', 'live'],
}

const BAD_PRICE = 'Pick a price of $1 or more.'

/** The result of `event` on `b` at `now`. Pure; refuses anything a clock has already overtaken. */
export function apply(b: Booking, event: Event, now: Date, input: EventInput = {}): Applied | { error: string } {
  if (b.state === 'released') return { error: PAID_OUT }
  if (b.format === 'call') {
    const r = applyCall(b, event, now, input)
    if (r) return r
  }
  if (isCallEvent(event)) return { error: CANT }
  if (!FROM[event].includes(b.state)) return { error: CANT }
  const due = nextOnClock(b, now)
  if (due && !due.error) return { error: MOVED }

  switch (event) {
    case 'accept': {
      if (!validReceiver(input.receiver)) return { error: NO_WALLET }
      if (!validDate(input.dueAt)) return { error: 'Pick a date.' }
      const no = dueDateError(input.dueAt, now)
      if (no) return { error: no }
      return { state: 'accepted', patch: { acceptedAt: now, dueAt: input.dueAt, receiver: input.receiver, replyBy: plus(now, PAY_MS) } }
    }
    case 'counter': {
      if (b.counter) return { error: ONE_COUNTER }
      const hasPrice = input.priceCents !== undefined && input.priceCents !== null
      const hasDate = input.dueAt !== undefined && input.dueAt !== null
      if (!hasPrice && !hasDate) return { error: 'Change the price or the date.' }
      if (hasPrice && (!Number.isSafeInteger(input.priceCents) || input.priceCents! < MIN_PRICE_CENTS)) return { error: BAD_PRICE }
      if (hasPrice && input.priceCents! > MAX_PRICE_CENTS) return { error: 'Pick a price of $100,000 or less.' }
      if (hasDate && !validDate(input.dueAt)) return { error: 'Pick a date.' }
      if (!validReceiver(input.receiver)) return { error: NO_WALLET }
      // The founder has 48h to answer, then the 72h lead: a kept preferred date needs it too.
      const date = hasDate ? input.dueAt! : b.preferredAt
      if (!date) return { error: 'Pick a date.' }
      const no = dueDateError(date, now, COUNTER_DUE_LEAD_MS)
      if (no) return { error: hasDate ? no : `The preferred date is too close. ${no}` }
      const note = clean(input.note)
      if (note && note.length > NOTE_MAX) return { error: `Keep the note under ${NOTE_MAX} characters.` }
      const counter: Counter = {
        priceCents: hasPrice ? input.priceCents! : null,
        dueAt: hasDate ? input.dueAt!.toISOString() : null,
        note,
        at: now.toISOString(),
        answer: null,
      }
      return { state: 'countered', patch: { counter, receiver: input.receiver, replyBy: plus(now, COUNTER_MS) } }
    }
    case 'take_counter': {
      const c = b.counter
      if (!c) return { error: 'There is no counter to answer.' }
      if (!b.receiver) return { error: CANT }
      const dueAt = c.dueAt ? new Date(c.dueAt) : b.preferredAt
      if (!dueAt) return { error: 'Pick a date.' }
      const no = dueDateError(dueAt, now)
      if (no) return { error: no }
      const price = c.priceCents !== null && c.priceCents !== b.priceCents ? pricePatch(b, c.priceCents) : {}
      return { state: 'accepted', patch: { ...price, acceptedAt: now, dueAt, replyBy: plus(now, PAY_MS), counter: { ...c, answer: 'taken' } } }
    }
    case 'refuse_counter':
      return {
        state: 'cancelled',
        patch: { ...transitionPatch('cancelled', now), ...(b.counter ? { counter: { ...b.counter, answer: 'refused' as const } } : {}) },
      }
    case 'withdraw': {
      if (b.pendingTx) return { error: 'A payment is still confirming. Try again in a moment.' }
      // From accepted a payment may have been authorized without funding: void it (skipped when nothing is held).
      return { state: 'cancelled', ...(b.state === 'accepted' ? { effect: 'void' as const } : {}), patch: transitionPatch('cancelled', now) }
    }
    case 'decline': {
      const reason = clean(input.reason)
      if (!reason) return { error: 'Add a reason.' }
      if (reason.length > NOTE_MAX) return { error: `Keep the reason under ${NOTE_MAX} characters.` }
      return { state: 'declined', patch: { ...transitionPatch('declined', now), declineReason: reason } }
    }
    case 'authorized': {
      // Only the stored payment info counts; store.authorizeAndFund has checked it field by field and on chain.
      const pi = b.paymentInfo
      const payer = b.payer
      if (!pi || !payer || !b.salt) return { error: 'The payment is missing.' }
      if (pi.salt.toString() !== b.salt || pi.maxAmount !== usdcUnits(b.totalCents) || pi.payer.toLowerCase() !== payer.toLowerCase())
        return { error: "The payment doesn't match this booking." }
      return { state: 'funded', patch: { fundedAt: now, replyBy: null, payer, authTx: input.authTx ?? b.authTx, ...(b.format === 'call' ? { dueAt: callPickBy(b, now) } : {}) } }
    }
    case 'live':
      return liveApplied(now, input)
    case 'flag': {
      // The clock guard above never moves a live booking without a re-read, so check the window here.
      if (reached(now, b.flagBy)) return { error: 'The 24 hours to flag this have passed.' }
      const reason = input.flagReason
      if (!reason || !FLAG_REASONS.includes(reason)) return { error: 'Pick what is wrong.' }
      const note = clean(input.note)
      if (note && note.length > NOTE_MAX) return { error: `Keep the note under ${NOTE_MAX} characters.` }
      return { state: 'flagged', patch: { flagReason: reason, flagNote: note } }
    }
    case 'release':
      if (b.state === 'live' && !liveOverdue(b, now)) return { error: CANT }
      if (pastCaptureLimit(b, now)) return { error: 'The escrow authorization has expired, so this can only be refunded.' }
      return { state: 'released', effect: 'capture', patch: transitionPatch('released', now) }
    case 'refund':
      if (b.state === 'live' && !liveOverdue(b, now)) return { error: CANT }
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
    patch: { liveAt: now, flagBy: plus(now, HOLD_MS), liveUrl: url, postId, impressions, postText, postedAt, postSubmittedUrl: null, postSubmittedAt: null, postRejectReason: null },
  }
}

/**
 * The sweep confirmed a waiting post link with X (Task 6). It goes live even past the hold (due + 24h): the
 * link was pasted before the due date and X says the post is good, so the hold's expiry never voids it.
 * Only while funded with a link submitted before the due date.
 */
export function confirmSubmitted(b: Booking, now: Date, input: EventInput): Applied | { error: string } {
  if (b.format === 'call' || b.state !== 'funded' || !b.postSubmittedUrl || !b.postSubmittedAt || !b.dueAt || b.postSubmittedAt.getTime() >= b.dueAt.getTime())
    return { error: CANT }
  // The payout at flag_by must still be capturable: never go live so late that it lands within an hour of
  // the authorization expiry. The hold then runs out into missed and a void (the founder is refunded).
  if (b.paymentInfo && now.getTime() + HOLD_MS >= b.paymentInfo.authorizationExpiry * 1000 - CONFIRM_MARGIN_MS)
    return { error: 'Too late to release this payment. It goes back to the founder.' }
  return liveApplied(now, input)
}

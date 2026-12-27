import type { Address, Hex } from 'viem'
import { usdcUnits, type PaymentInfo } from '../chain/payment-info'
import { feeRule, MIN_CALL_PRICE, type CallTopic, type Format } from '../formats'

export type { CallTopic, Format }

/**
 * The booking state machine. Pure: no DB, no chain, no clock reads. The store (store.ts) locks the row,
 * asks this module what happens, runs the escrow effect, then persists the patch.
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

/** no_show and other are a call's (v8.0, event report); the rest are what a founder may flag on a post. */
export type FlagReason = 'deleted' | 'missing_must_have' | 'wrong_account' | 'broke_must_have' | 'no_show' | 'other'
/** The reasons of the post flag. */
export const FLAG_REASONS: readonly FlagReason[] = ['deleted', 'missing_must_have', 'wrong_account', 'broke_must_have']

/** The two people on a booking. For a call, the creator is the person who takes it. */
export type Side = 'creator' | 'founder'

/** A reported problem on a call, and the other side's answer (v8.0). Times are ISO. */
export type CallReport = {
  by: Side
  /** no_show: the other side has until answerBy. other: straight to the owner, no answer. */
  reason: 'no_show' | 'other'
  note: string | null
  at: string
  answerBy: string | null
  answer: 'agree' | 'disagree' | null
  answeredAt: string | null
  answerNote: string | null
}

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
  /** A call: until when the founder may move it, or call it off for a full refund (setTime). */
  callOffBy?: Date | null
  /** A call: the problem someone reported (state flagged). */
  callReport?: CallReport | null
  createdAt: Date
  updatedAt: Date
}

export type Event = 'accept' | 'counter' | 'take_counter' | 'refuse_counter' | 'withdraw' | 'decline' | 'authorized' | 'live' | 'flag' | 'release' | 'refund' | CallEvent
/** Calls only (v8.0). Any other event but live and flag works for a call too. */
export type CallEvent = 'set_time' | 'call_off' | 'confirm' | 'report' | 'answer_report'

/** What each event reads. Unused fields are ignored. */
export type EventInput = {
  /** accept, counter */
  dueAt?: Date
  /** counter */
  priceCents?: number
  /** counter, flag, report, answer_report */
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
  /** The call events: which side is acting. Set only by the store, from the signed-in person. */
  by?: Side
  /** set_time */
  callAt?: Date
  /** report */
  report?: CallReport['reason']
  /** answer_report */
  answer?: 'agree' | 'disagree'
}

export type Effect = 'void' | 'capture'
export type Patch = Partial<Omit<Booking, 'id' | 'code' | 'creatorId' | 'founderId' | 'targetPostId' | 'targetUrl' | 'unclaimed' | 'lock' | 'callTopic' | 'createdAt' | 'updatedAt'>>
export type ClockStep = { state: BookingState; effect?: Effect; error?: 'escrow_expired' }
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
export const COUNTER_MS = 48 * H
/** The founder pays within this of the yes. */
export const PAY_MS = 48 * H
/** A waiting post link holds the missed clock at most this long past due; the payout comes this long after live. */
export const HOLD_MS = 24 * H
/**
 * A live booking still live this long past its payout time (flag_by) is overdue on /admin ("Payout waiting
 * on X": the re-read can't decide). From then on the owner may release or refund it like a flagged one.
 */
export const LIVE_OVERDUE_MS = 6 * H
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

// ---- calls (v8.0) ----
/** A paid call with no time picked is refunded this long after the payment. */
export const CALL_PICK_MS = 14 * D
/** The latest time that can be picked, from the payment. */
export const CALL_AHEAD_MS = 30 * D
export const CALL_LENGTH_MS = 15 * 60_000
/** The payout comes this long after the call ends. */
export const CALL_PAYOUT_MS = 24 * H
/** The other side answers a no-show report within this. */
export const CALL_ANSWER_MS = 24 * H
/** The founder can move it or call it off until this long before it starts; the person moves it at least this far out. */
export const CALL_NOTICE_MS = 24 * H
/** What the longest call path leaves the owner to decide a dispute before the authorization expires. */
export const CALL_OWNER_MS = 7 * D

const NOTE_MAX = 500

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

/**
 * What paymentWindowOk measures from: a post's due date (null: none yet). A call has no date when it is paid, so the
 * latest its call can end plus the owner's time: with the function's own two holds (the payout, then a report made at
 * the last moment and its answer), the authorization covers every path a call can take.
 */
export function payWindowEnd(b: Booking, now: Date): Date | null {
  return b.format === 'call' ? plus(now, CALL_AHEAD_MS + CALL_LENGTH_MS + CALL_OWNER_MS) : b.dueAt
}

/** The latest a call may start and still leave the payout, a report's answer and the owner their time (null: no payment). */
function lastCallStart(b: Booking): number | null {
  if (!b.paymentInfo) return null
  return b.paymentInfo.authorizationExpiry * 1000 - (CALL_LENGTH_MS + CALL_PAYOUT_MS + CALL_ANSWER_MS + CALL_OWNER_MS)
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

/** The lowest price a booking or a change may have ($1). Below it the rounded fee could pass 10% of the total. */
export const MIN_PRICE_CENTS = 100
/** The lowest price of a call ($50). */
export const MIN_CALL_PRICE_CENTS = MIN_CALL_PRICE * 100
/** The highest offer or counter price ($100,000). */
export const MAX_PRICE_CENTS = 100_000_00

/**
 * The fee on top of the price (formats.ts feeRule), to the cent: 10%, or 25% for a call. 0 when waived, which a call
 * never is. The escrow refuses a fee over maxFeeBps of the captured total. A call's 25% is exactly its cap, so
 * rounding up would be refused: the fee is never more than the cap allows (a part cent is dropped), and this asserts
 * it. A price under MIN_PRICE_CENTS is refused (M7).
 */
export function feeCents(priceCents: number, waived = false, format: Format = 'post'): number {
  if (waived && format !== 'call') return 0
  if (!Number.isSafeInteger(priceCents) || priceCents < MIN_PRICE_CENTS) throw new Error(`feeCents: price ${priceCents} is under the minimum`)
  const { feeBps, maxFeeBps } = feeRule(format)
  const fee = Math.min(Math.round((priceCents * feeBps) / 10_000), Math.floor((priceCents * maxFeeBps) / (10_000 - maxFeeBps)))
  if (fee * 10_000 > (priceCents + fee) * maxFeeBps) throw new Error(`feeCents: fee ${fee} is over the cap`)
  return fee
}

/** The fee cap a booking's PaymentInfo carries: the format's, or 0 when the fee is waived (never for a call). */
export function maxFeeBpsFor(format: Format, waived: boolean): number {
  return waived && format !== 'call' ? 0 : feeRule(format).maxFeeBps
}

const plus = (d: Date, ms: number) => new Date(d.getTime() + ms)
const reached = (now: Date, t: Date | null) => t !== null && now.getTime() >= t.getTime()
/** Capture is refused by the contract from authorizationExpiry on, so we never try. */
export function pastCaptureLimit(b: Booking, now: Date): boolean {
  return b.paymentInfo !== null && now.getTime() >= b.paymentInfo.authorizationExpiry * 1000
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
 * The clock step due at `now`, or null. Final bookings never move on their own, nor does a flagged post. A live post
 * moves at flag_by only on the payout re-read (`seen`, Task 6): present captures, gone voids, unknown waits. A call
 * (v8.0) reads nothing: live pays out at flag_by, and a no-show report nobody answered settles for whoever reported.
 * No clock from an unpaid state ever captures.
 */
export function nextOnClock(b: Booking, now: Date, seen: Seen = {}): ClockStep | null {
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
      if (b.format === 'call') return { state: 'released', effect: 'capture' }
      if (seen.post === 'present') return { state: 'released', effect: 'capture' }
      if (seen.post === 'gone') return { state: 'refunded', effect: 'void' }
      return null
    case 'flagged': {
      const r = b.format === 'call' ? b.callReport : null
      if (!r?.answerBy || r.answer !== null || !reached(now, new Date(r.answerBy))) return null
      return noShowStep(b, r, now)
    }
    default:
      return null
  }
}

/** Where a no-show report leads when the other side agrees or never answers: a founder's refunds, a person's pays out. */
function noShowStep(b: Booking, r: CallReport, now: Date): ClockStep {
  if (r.by === 'founder') return { state: 'refunded', effect: 'void' }
  if (pastCaptureLimit(b, now)) return { state: 'flagged', error: 'escrow_expired' }
  return { state: 'released', effect: 'capture' }
}

const FROM: Record<Event, readonly BookingState[]> = {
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
  set_time: ['funded', 'live'],
  call_off: ['funded', 'live'],
  confirm: ['live'],
  report: ['live'],
  answer_report: ['flagged'],
}
const CALL_ONLY: ReadonlySet<Event> = new Set<Event>(['set_time', 'call_off', 'confirm', 'report', 'answer_report'])
const POST_ONLY: ReadonlySet<Event> = new Set<Event>(['live', 'flag'])

export const PAID_OUT = 'This booking was already paid out.'
export const ONE_COUNTER = 'One counter per request.'
const CANT = "This booking can't do that now."
const MOVED = 'This booking has moved on. Refresh to see where it is.'
const NO_WALLET = 'Add a payout wallet.'
const BAD_PRICE = 'Pick a price of $1 or more.'
const NOT_STARTED = "The call hasn't started yet."
const STARTED = 'This call has already started.'
const NOT_YOURS = "You can't do that on this booking."

const clean = (s: string | undefined) => {
  const t = typeof s === 'string' ? s.trim() : ''
  return t ? t : null
}
const validDate = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime())
const validReceiver = (a: unknown): a is Address => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a)

/** Price, fee and total for an agreed price (provisional until pay decides the waiver). */
function pricePatch(b: Booking, priceCents: number): Patch {
  const fee = feeCents(priceCents, b.feeWaived, b.format)
  return { priceCents, feeCents: fee, totalCents: priceCents + fee }
}

/** The result of `event` on `b` at `now`. Pure; refuses anything a clock has already overtaken. */
export function apply(b: Booking, event: Event, now: Date, input: EventInput = {}): Applied | { error: string } {
  if (b.state === 'released') return { error: PAID_OUT }
  if (!FROM[event].includes(b.state)) return { error: CANT }
  const call = b.format === 'call'
  if (call ? POST_ONLY.has(event) : CALL_ONLY.has(event)) return { error: CANT }
  // The store runs a due clock first, so one still due here is one whose write keeps failing. Then only the owner may
  // decide (their own checks are below).
  const due = nextOnClock(b, now)
  if (due && !due.error && event !== 'release' && event !== 'refund') return { error: MOVED }

  switch (event) {
    case 'accept': {
      if (!validReceiver(input.receiver)) return { error: NO_WALLET }
      // A call's time is picked after the payment.
      if (call) return { state: 'accepted', patch: { acceptedAt: now, receiver: input.receiver, replyBy: plus(now, PAY_MS) } }
      if (!validDate(input.dueAt)) return { error: 'Pick a date.' }
      const no = dueDateError(input.dueAt, now)
      if (no) return { error: no }
      return { state: 'accepted', patch: { acceptedAt: now, dueAt: input.dueAt, receiver: input.receiver, replyBy: plus(now, PAY_MS) } }
    }
    case 'counter': {
      if (b.counter) return { error: ONE_COUNTER }
      const hasPrice = input.priceCents !== undefined && input.priceCents !== null
      // A call is countered with one other price and no date: a date sent with it is ignored.
      const hasDate = !call && input.dueAt !== undefined && input.dueAt !== null
      if (call && (!hasPrice || input.priceCents === b.priceCents)) return { error: 'Pick another price.' }
      if (call && Number.isSafeInteger(input.priceCents) && input.priceCents! < MIN_CALL_PRICE_CENTS) return { error: 'Pick a price of $50 or more.' }
      if (!hasPrice && !hasDate) return { error: 'Change the price or the date.' }
      if (hasPrice && (!Number.isSafeInteger(input.priceCents) || input.priceCents! < MIN_PRICE_CENTS)) return { error: BAD_PRICE }
      if (hasPrice && input.priceCents! > MAX_PRICE_CENTS) return { error: 'Pick a price of $100,000 or less.' }
      if (hasDate && !validDate(input.dueAt)) return { error: 'Pick a date.' }
      if (!validReceiver(input.receiver)) return { error: NO_WALLET }
      // The founder has 48h to answer, then the 72h lead: a kept preferred date needs it too.
      if (!call) {
        const date = hasDate ? input.dueAt! : b.preferredAt
        if (!date) return { error: 'Pick a date.' }
        const no = dueDateError(date, now, COUNTER_DUE_LEAD_MS)
        if (no) return { error: hasDate ? no : `The preferred date is too close. ${no}` }
      }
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
      const dueAt = call ? null : c.dueAt ? new Date(c.dueAt) : b.preferredAt
      if (!call) {
        if (!dueAt) return { error: 'Pick a date.' }
        const no = dueDateError(dueAt, now)
        if (no) return { error: no }
      }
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
      return { state: 'funded', patch: { fundedAt: now, replyBy: null, payer, authTx: input.authTx ?? b.authTx, ...(call ? { dueAt: plus(now, CALL_PICK_MS) } : {}) } }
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
    case 'set_time':
      return setTime(b, now, input)
    case 'call_off': {
      if (!input.by) return { error: CANT }
      if (b.state === 'live') {
        if (reached(now, b.callAt ?? null)) return { error: STARTED }
        if (input.by === 'founder' && !founderWindowOpen(b, now)) return { error: "It's less than 24 hours away, so you can't call it off now." }
      }
      return { state: 'refunded', effect: 'void', patch: transitionPatch('refunded', now) }
    }
    case 'confirm':
      if (!input.by) return { error: CANT }
      if (!reached(now, b.callAt ?? null)) return { error: NOT_STARTED }
      // The person's "it went fine" is kept as an event; only the founder's pays early.
      if (input.by === 'creator') return { state: 'live', patch: {} }
      return { state: 'released', effect: 'capture', patch: transitionPatch('released', now) }
    case 'report': {
      if (!input.by) return { error: CANT }
      if (!reached(now, b.callAt ?? null)) return { error: NOT_STARTED }
      if (input.report !== 'no_show' && input.report !== 'other') return { error: 'Pick what went wrong.' }
      const note = clean(input.note)
      if (note && note.length > NOTE_MAX) return { error: `Keep the note under ${NOTE_MAX} characters.` }
      const callReport: CallReport = {
        by: input.by,
        reason: input.report,
        note,
        at: now.toISOString(),
        answerBy: input.report === 'no_show' ? plus(now, CALL_ANSWER_MS).toISOString() : null,
        answer: null,
        answeredAt: null,
        answerNote: null,
      }
      return { state: 'flagged', patch: { flagReason: input.report, flagNote: note, callReport } }
    }
    case 'answer_report': {
      const r = b.callReport
      if (!input.by || !r?.answerBy || r.answer !== null) return { error: CANT }
      if (input.by === r.by) return { error: NOT_YOURS }
      if (input.answer !== 'agree' && input.answer !== 'disagree') return { error: 'Pick an answer.' }
      const answerNote = clean(input.note)
      if (answerNote && answerNote.length > NOTE_MAX) return { error: `Keep the note under ${NOTE_MAX} characters.` }
      const callReport: CallReport = { ...r, answer: input.answer, answeredAt: now.toISOString(), answerNote }
      // They disagree: the owner decides, and no clock moves it.
      if (input.answer === 'disagree') return { state: 'flagged', patch: { callReport } }
      const s = noShowStep(b, r, now)
      if (s.error) return { error: 'The escrow authorization has expired, so this can only be refunded.' }
      return { state: s.state, effect: s.effect, patch: { ...transitionPatch(s.state, now), callReport } }
    }
  }
}

/** The founder's window to move a call or call it off is still open (it closes at callOffBy; no time picked: open). */
function founderWindowOpen(b: Booking, now: Date): boolean {
  return b.state === 'funded' || (!!b.callOffBy && now.getTime() <= b.callOffBy.getTime())
}

/**
 * The time of a call, always in the future and at most 30 days after the payment (and never so late that the payout, a
 * report and the owner's decision could outrun the authorization; only a payment noticed days late gets near that).
 *
 * - The founder picks the first one (they book it on the person's own calendar), at any notice, and may move it until
 *   callOffBy: the same cutoff as calling it off, so a move never reopens a refund that has closed. Their own time puts
 *   the cutoff 24h before it, which has already passed when they pick one sooner than that.
 * - The person may move it until it starts, to at least 24h from now, and the founder may then call it off until it
 *   starts. So a move never slips past the founder into a no-show.
 */
function setTime(b: Booking, now: Date, input: EventInput): Applied | { error: string } {
  if (!input.by || !b.fundedAt) return { error: CANT }
  const person = input.by === 'creator'
  if (b.state === 'funded' && person) return { error: 'The person who booked picks the first time.' }
  if (b.state === 'live' && reached(now, b.callAt ?? null)) return { error: STARTED }
  if (!person && !founderWindowOpen(b, now)) return { error: "It's less than 24 hours away, so you can't move it now." }
  const t = input.callAt
  if (!validDate(t)) return { error: 'Pick a time.' }
  const latest = b.fundedAt.getTime() + CALL_AHEAD_MS
  const last = Math.min(latest, lastCallStart(b) ?? latest)
  const soonest = now.getTime() + CALL_NOTICE_MS
  if (person && soonest > last) return { error: "There's no time left to move it. You can still call it off." }
  if (t.getTime() <= now.getTime()) return { error: 'Pick a time in the future.' }
  if (person && t.getTime() < soonest) return { error: 'Pick a time at least 24 hours from now.' }
  if (t.getTime() > latest) return { error: 'Pick a time within 30 days of the payment.' }
  if (t.getTime() > last) return { error: 'That is too late for this payment. Pick an earlier time.' }
  return {
    state: 'live',
    patch: { callAt: t, liveAt: now, flagBy: plus(t, CALL_LENGTH_MS + CALL_PAYOUT_MS), callOffBy: person ? t : plus(t, -CALL_NOTICE_MS) },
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

import { getAddress, isAddressEqual, type Address, type Hex } from 'viem'
import type { Sql, TransactionSql } from 'postgres'
import { sql } from '../db'
import { now as clockNow } from '../clock'
import { chainConfig, currentChainId } from '../chain/config'
import { getEscrow, type EscrowCall } from '../chain/escrow'
import { dropProven, IN_FLIGHT, landedWithIntent, resolveOperatorTx, sendOperatorTx, txsToResolve, type TxIntent } from '../chain/outbox'
import { operatorSql } from '../db'
import { currentMayHold, escrowFor, landedPayment, paymentOpen, returnExtras } from './payments'
import { EscrowError } from '../chain/errors'
import { MIN_FEE_BPS, usdcUnits, type PaymentInfo } from '../chain/payment-info'
import {
  apply,
  confirmSubmitted,
  feeCents,
  FINAL_STATES,
  maxFeeBpsFor,
  nextOnClock,
  PAID_OUT,
  pastCaptureLimit,
  lockWindowOk,
  paymentWindowOk,
  payWindowEnd,
  transitionPatch,
  REPLY_MS,
  UNCLAIMED_REPLY_MS,
  type Booking,
  type BookingLock,
  type BookingState,
  type CallDecision,
  type CallReport,
  type CallTopic,
  type Counter,
  type Effect,
  type Event,
  type EventInput,
  type Format,
  type Patch,
  type FlagReason,
  type PendingTx,
  type Seen,
  type Side,
} from './machine'
import { CALL_TRIES_ALERT, callPickBy, openDecision, type CallNotes } from './call-rules'
import { alertOwner, notify, notifyCall, type NotifyKind } from '../notify'
import type { XProvider } from '../x/provider'
import { alertTwoPayments } from '../notify'
import { rereadPost } from './post-check'
import { MAX_CALL_BRIEF } from '../formats'
import { freeFirstUsed } from './quote'

/**
 * Applies machine transitions to kit.bookings under a row lock.
 *
 * Order: lock, resolve this booking's operator txs (lib/chain/outbox.ts), decide, run the escrow effect,
 * then persist. Every write goes through the outbox, which records it before broadcast. A write that has
 * no receipt yet leaves its intent in pending_tx with its nonce in pending_nonce, and nothing else moves
 * (or is sent) for the booking until the outbox resolves that tx: landed completes the original
 * transition, reverted re-runs it from chain state, needs_owner blocks the booking. On a failure before
 * signing the row keeps its state; effect_failed is written after the transaction, and the next settle
 * retries.
 *
 * Locks: settle (the read path) uses skip locked and returns the row as it is if someone holds it.
 * act and authorizeAndFund wait at most 5s (lock_timeout), then answer "Busy". So do outbox queries (their
 * pool has lock_timeout 5s): a write that could not get the outbox lock signed nothing and answers "Busy".
 *
 * Every write records its transition on its outbox row (intent). A landed row the booking lost track of
 * (its pending_tx cleared or never committed) is completed from chain state before anything else moves
 * (reconcileLanded); until that is possible the booking answers "A payment is still confirming".
 *
 * A paid call (v8.0) decides first: where its money goes is committed (callDecision) before anything is sent, and
 * settle then carries it out, trying again (countTry) until it lands. See call-rules.ts.
 */

type Tx = TransactionSql
type Db = Tx | Sql
type Row = Record<string, any>

const EFFECT_ERROR = "The payment didn't go through. Try again in a minute."
const NEEDS_CHECK = 'This payment is waiting on a manual check. Nothing can change until then.'
const CONFIRMING = 'A payment is still confirming. Try again in a moment.'
/** The founder's own payment, while they pay. */
const STILL_CONFIRMING = 'Still confirming your payment.'
export const BUSY = 'Busy. Try again in a moment.'
const NOT_FOUND = 'Booking not found.'
const MISMATCH = "The payment doesn't match this booking."
const MAX_CLOCK_STEPS = 3
const FAILURE_REPEAT_MS = 3600_000

// ---- rows ----

type StoredPaymentInfo = Omit<PaymentInfo, 'maxAmount' | 'salt'> & { maxAmount: string; salt: string }

function storePaymentInfo(pi: PaymentInfo): StoredPaymentInfo {
  return { ...pi, maxAmount: pi.maxAmount.toString(), salt: pi.salt.toString() }
}
function loadPaymentInfo(v: StoredPaymentInfo | null): PaymentInfo | null {
  return v ? { ...v, maxAmount: BigInt(v.maxAmount), salt: BigInt(v.salt) } : null
}
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

type StoredLock = Omit<BookingLock, 'paymentInfo'> & { paymentInfo: StoredPaymentInfo }
/** The lock column (v7.3 Task 6) as stored: the PaymentInfo's bigints as decimal strings. */
export function storeLock(l: BookingLock): StoredLock {
  return { ...l, paymentInfo: storePaymentInfo(l.paymentInfo) }
}
function loadLock(v: StoredLock | null | undefined): BookingLock | null {
  return v ? { ...v, paymentInfo: loadPaymentInfo(v.paymentInfo)! } : null
}

function toBooking(r: Row): Booking {
  return {
    id: Number(r.id),
    code: r.code,
    creatorId: Number(r.creator_id),
    founderId: Number(r.founder_id),
    format: r.format as Format,
    brief: r.brief,
    link: r.link,
    mustTag: r.must_tag ?? null,
    targetPostId: r.target_post_id ?? null,
    targetUrl: r.target_url ?? null,
    preferredAt: r.preferred_at ?? null,
    priceCents: r.price_cents,
    feeCents: r.fee_cents,
    totalCents: r.total_cents,
    feeWaived: r.fee_waived === true,
    state: r.state as BookingState,
    counter: (r.counter ?? null) as Counter | null,
    receiver: (r.receiver ?? null) as Address | null,
    paymentBuiltAt: r.payment_built_at ?? null,
    flagReason: (r.flag_reason ?? null) as FlagReason | null,
    postRecheckedAt: r.post_rechecked_at ?? null,
    postGoneAt: r.post_gone_at ?? null,
    fundedAt: r.funded_at,
    replyBy: r.reply_by,
    unclaimed: r.unclaimed === true,
    dueAt: r.due_at,
    acceptedAt: r.accepted_at,
    liveAt: r.live_at,
    flagBy: r.flag_by,
    releasedAt: r.released_at,
    closedAt: r.closed_at,
    liveUrl: r.live_url,
    postId: r.post_id,
    postText: r.post_text ?? null,
    postedAt: r.posted_at ?? null,
    postSubmittedUrl: r.post_submitted_url ?? null,
    postSubmittedAt: r.post_submitted_at ?? null,
    postRejectReason: r.post_reject_reason ?? null,
    dueBeforeGrace: r.due_before_grace ?? null,
    payer: r.payer as Address | null,
    paymentInfo: loadPaymentInfo(r.payment_info),
    salt: r.salt ?? null,
    authTx: r.auth_tx as Hex | null,
    captureTx: r.capture_tx as Hex | null,
    voidTx: r.void_tx as Hex | null,
    pendingTx: (r.pending_tx ?? null) as PendingTx | null,
    pendingNonce: num(r.pending_nonce),
    declineReason: r.decline_reason,
    flagNote: r.flag_note,
    impressions: num(r.impressions),
    impressionsD7: num(r.impressions_d7),
    lock: loadLock(r.lock),
    callTopic: (r.call_topic ?? null) as CallTopic | null,
    callAt: r.call_at ?? null,
    callOffBy: r.call_off_by ?? null,
    callAgreed: r.call_agreed === true,
    callReport: (r.call_report ?? null) as CallReport | null,
    callDecision: (r.call_decision ?? null) as CallDecision | null,
    callFixBy: r.call_fix_by ?? null,
    callTimes: (r.call_times ?? null) as string[] | null,
    callMoves: (r.call_moves ?? null) as Booking['callMoves'],
    callOwnerSince: r.call_owner_since ?? null,
    callNotes: (r.call_notes ?? null) as CallNotes | null,
    callTries: Number(r.call_tries ?? 0),
    callRetryAt: r.call_retry_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

const COLUMN: Record<keyof Patch, string> = {
  format: 'format',
  brief: 'brief',
  link: 'link',
  mustTag: 'must_tag',
  preferredAt: 'preferred_at',
  priceCents: 'price_cents',
  feeCents: 'fee_cents',
  totalCents: 'total_cents',
  feeWaived: 'fee_waived',
  state: 'state',
  counter: 'counter',
  receiver: 'receiver',
  paymentBuiltAt: 'payment_built_at',
  flagReason: 'flag_reason',
  postRecheckedAt: 'post_rechecked_at',
  postGoneAt: 'post_gone_at',
  fundedAt: 'funded_at',
  replyBy: 'reply_by',
  dueAt: 'due_at',
  acceptedAt: 'accepted_at',
  liveAt: 'live_at',
  flagBy: 'flag_by',
  releasedAt: 'released_at',
  closedAt: 'closed_at',
  liveUrl: 'live_url',
  postId: 'post_id',
  postText: 'post_text',
  postedAt: 'posted_at',
  postSubmittedUrl: 'post_submitted_url',
  postSubmittedAt: 'post_submitted_at',
  postRejectReason: 'post_reject_reason',
  dueBeforeGrace: 'due_before_grace',
  payer: 'payer',
  paymentInfo: 'payment_info',
  salt: 'salt',
  authTx: 'auth_tx',
  captureTx: 'capture_tx',
  voidTx: 'void_tx',
  pendingTx: 'pending_tx',
  pendingNonce: 'pending_nonce',
  declineReason: 'decline_reason',
  flagNote: 'flag_note',
  impressions: 'impressions',
  impressionsD7: 'impressions_d7',
  callAt: 'call_at',
  callOffBy: 'call_off_by',
  callAgreed: 'call_agreed',
  callReport: 'call_report',
  callDecision: 'call_decision',
  callFixBy: 'call_fix_by',
  callTimes: 'call_times',
  callMoves: 'call_moves',
  callOwnerSince: 'call_owner_since',
  callNotes: 'call_notes',
  callTries: 'call_tries',
  callRetryAt: 'call_retry_at',
}

function toColumns(db: Db, patch: Patch): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch) as [keyof Patch, unknown][]) {
    if (v === undefined) continue
    const col = COLUMN[k]
    if (k === 'paymentInfo') out[col] = v === null ? null : db.json(storePaymentInfo(v as PaymentInfo) as never)
    else if (k === 'counter' || k === 'pendingTx' || k === 'callReport' || k === 'callDecision' || k === 'callNotes' || k === 'callTimes' || k === 'callMoves') out[col] = v === null ? null : db.json(v as never)
    else out[col] = v
  }
  return out
}


async function writeEvent(db: Db, bookingId: number, kind: string, at: Date, data: Record<string, unknown>) {
  await db`insert into booking_events (booking_id, kind, at, data) values (${bookingId}, ${kind}, ${at}, ${db.json(data as never)})`
  // Task 9: a booking that reaches needs_owner alerts the owner once the transaction commits.
  if (kind === 'needs_owner') txLogs.get(db)?.alerts.set(bookingId, at)
}

export async function lockRow(tx: Tx, code: string): Promise<Booking | null> {
  const [r] = await tx`select * from bookings where chain_id = ${currentChainId()} and code = ${code} for update`
  return r ? toBooking(r) : null
}

async function persist(tx: Tx, b: Booking, to: BookingState, patch: Patch, kind: string, now: Date, data: Record<string, unknown>) {
  const cols = toColumns(tx, { ...patch, state: to })
  await tx`update bookings set ${tx(cols)}, updated_at = now() where id = ${b.id}`
  await writeEvent(tx, b.id, kind, now, { from: b.state, to, ...data })
  const log = txLogs.get(tx)
  // A dispute on a call became the owner's: they are told once this commits.
  if (patch.callOwnerSince) log?.alerts.set(b.id, now)
  // A call: its notices follow from the row as it is now (notify/call-copy.ts), whether or not the state moved.
  if (log && b.format === 'call') (log.calls ??= []).push([{ ...b, ...patch, state: to }, now])
  if (log && to !== b.state) {
    log.moved++
    const k = noticeKind(kind, b.state, to, b.format)
    if (k && kind !== log.mute) log.notices.push([k, { ...b, ...patch, state: to }])
  }
}

// ---- after commit: notifications and the moved count (Task 6) ----

/**
 * What one transaction moved, and the notifications to send once it commits. mute: the event whose own notice
 * the caller sends itself (act's notify: false), never written to the log.
 */
type TxLog = { moved: number; notices: [NotifyKind, Booking][]; alerts: Map<number, Date>; calls?: [Booking, Date][]; mute?: string }
const txLogs = new WeakMap<object, TxLog>()

/**
 * The notification a persisted transition sends (null: none). An insert is the creator's `requested`; the
 * answers go to whoever is waiting; the clock's moves are `expired` (a request nobody answered, no money) and
 * `lapsed` (a counter or a yes that went nowhere, told to both). Only `authorized` (the money is in) says locked.
 * A move to released is `paid`, to refunded or missed `refunded` (both people).
 * A call sends none of these, they are worded for a post: notifyCall works out its own from the row.
 */
export function noticeKind(kind: string, from: BookingState, to: BookingState, format?: Format): NotifyKind | null {
  if (format === 'call') return null
  if (kind === 'insert' || kind === 'created') return 'requested'
  if (from === to) return null
  switch (kind) {
    case 'counter':
      return 'countered'
    case 'accept':
    case 'take_counter':
      return 'accepted'
    case 'decline':
      return 'declined'
    case 'withdraw':
    case 'refuse_counter':
      return 'cancelled'
    case 'authorized':
      return 'locked'
    case 'live':
      return 'live'
    case 'flag':
      return 'flagged_owner'
  }
  if (to === 'released') return 'paid'
  if (to === 'refunded' || to === 'missed') return 'refunded'
  if (kind === 'clock' && to === 'expired') return 'expired'
  if (kind === 'clock' && to === 'lapsed') return 'lapsed'
  return null
}

/**
 * sql.begin with a TxLog: persist records each state move on it, and its notifications are sent only once
 * the transaction has committed (a rollback sends nothing). notify never throws, so a notification never
 * blocks or undoes a transition.
 */
async function begin<T>(fn: (tx: Tx) => Promise<T>, log: TxLog = { moved: 0, notices: [], alerts: new Map() }): Promise<T> {
  let r: T
  try {
    r = (await sql.begin((tx) => {
      txLogs.set(tx, log)
      return fn(tx)
    })) as T
  } catch (e) {
    log.moved = 0
    log.notices = []
    log.calls = []
    log.alerts.clear()
    throw e
  }
  for (const [k, b] of log.notices) await notify(k, b)
  for (const [b, at] of log.calls ?? []) await notifyCall(b, at)
  for (const [id, at] of log.alerts) await alertOwner(id, at)
  return r
}

const isLockTimeout = (e: unknown) => (e as { code?: string } | null)?.code === '55P03'
/** The partial unique index on post_id (007): one post pays out one booking. */
const isPostReused = (e: unknown) => {
  const x = e as { code?: string; constraint_name?: string } | null
  return x?.code === '23505' && x?.constraint_name === 'bookings_post_id_uniq'
}
export const POST_USED = 'That post is already used for another booking.'

// ---- patches kept in pending_tx (JSON) ----

const DATE_KEYS = ['paymentBuiltAt', 'postRecheckedAt', 'postGoneAt', 'preferredAt', 'fundedAt', 'replyBy', 'dueAt', 'acceptedAt', 'liveAt', 'flagBy', 'releasedAt', 'closedAt', 'postedAt', 'postSubmittedAt', 'dueBeforeGrace', 'callAt', 'callOffBy', 'callRetryAt', 'callFixBy', 'callOwnerSince'] as const

/** Patches kept in pending_tx never carry a PaymentInfo (bigints): only transitions without one wait on a tx. */
function storePatch(p: Patch): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(p)) {
    if (k === 'paymentInfo' && v !== null) throw new Error(`storePatch: ${k} can't wait on a tx`)
    out[k] = v instanceof Date ? v.toISOString() : v
  }
  return out
}
function loadPatch(p: Record<string, unknown>): Patch {
  const out: Record<string, unknown> = { ...p }
  for (const k of DATE_KEYS) if (typeof out[k] === 'string') out[k] = new Date(out[k] as string)
  return out as Patch
}

// ---- escrow effects ----

type Op = PendingTx['op']
type RunEffect = Effect | 'void_rest'
/** rest: the capture landed but voiding the remainder failed; the booking still moves, the void is retried. */
type EffectResult = { patch: Patch; data: Record<string, unknown>; rest?: { error: unknown; progress: Record<string, unknown> } }

const MAX_RETRIES = 5

/**
 * One operator write through the outbox (the only sender). Landed: its hash. Otherwise an EscrowError
 * carrying the hash and nonce: `timeout` while it may still land (the booking waits on it), `reverted`
 * when it was mined and reverted. A refusal before signing throws as the escrow raised it, with no hash.
 */
async function write(bookingId: number, call: EscrowCall, now: Date, intent: TxIntent): Promise<Hex> {
  const r = await sendOperatorTx(bookingId, call, now, intent)
  if (r.status === 'landed') return r.hash
  if (r.status === 'reverted') throw new EscrowError('reverted', `${call.op} reverted`, r.hash, r.nonce)
  throw new EscrowError('timeout', `${call.op} sent, no receipt yet`, r.hash, r.nonce)
}

/**
 * Runs one effect through the escrow after reading its state, so a retry never moves money twice.
 * - capture: only when nothing was captured yet, for the whole total. A capture we know landed (the booking's
 *   capture_tx, or a landed capture row in the outbox for this salt on this chain) counts as done before the
 *   chain is read, so a lagging RPC that still reads refundable 0 never leads to a second capture (I3). If the
 *   chain shows anything captured it counts as done too. Anything still capturable afterwards (a lower
 *   approved price) is voided; if that void fails the capture still counts (rest).
 * - void: if anything was captured (refundable > 0) it is not a refund: already_captured, no state move.
 *   Skipped when nothing is capturable.
 * - void_rest: after a release, voids only what is still capturable.
 * `progress` records the write in flight (op) and a capture that landed.
 */
async function runEffect(b: Booking, effect: RunEffect, now: Date, progress: Record<string, unknown>, intent: TxIntent): Promise<EffectResult> {
  const escrow = escrowFor(b)
  const pi = b.paymentInfo
  const data: Record<string, unknown> = { effect }
  if (!pi) {
    if (effect !== 'capture') return { patch: {}, data: { ...data, voidSkipped: true } } // never authorized: nothing held
    throw new EscrowError('nothing_capturable', 'booking has no payment to capture')
  }
  const patch: Patch = {}
  let s = await escrow.state(pi)
  if (effect === 'void' && s.refundable > 0n) throw new EscrowError('already_captured', 'nothing to void: the payment was already captured')
  if (effect === 'capture') {
    const total = usdcUnits(b.totalCents)
    const known = b.captureTx ?? (b.salt ? await landedCapture(b.id, b.salt) : null)
    if (known) {
      data.captureSkipped = true
      data.captureKnown = known
    } else if (s.refundable > 0n) {
      data.captureSkipped = true
      if (s.refundable !== total) data.capturedOnChain = s.refundable.toString()
    } else {
      if (pastCaptureLimit(b, now)) throw new EscrowError('reverted', 'past the authorization expiry; capture not sent')
      if (total > s.capturable) throw new EscrowError('nothing_capturable', 'less is capturable than the total')
      progress.op = 'capture'
      const hash = await write(b.id, { op: 'capture', pi, amount: total, fee: usdcUnits(b.feeCents) }, now, intent)
      patch.captureTx = hash
      data.captureTx = progress.captureTx = hash
      s = await escrow.state(pi)
    }
  }
  if (s.capturable === 0n) {
    if (effect !== 'capture') data.voidSkipped = true
    return { patch, data }
  }
  progress.op = 'void'
  try {
    const hash = await write(b.id, { op: 'void', pi }, now, intent)
    patch.voidTx = hash
    data.voidTx = hash
  } catch (error) {
    if (effect !== 'capture') throw error
    data.restVoidFailed = true
    return { patch, data, rest: { error, progress: { ...progress } } }
  }
  return { patch, data }
}

type Failure = { bookingId: number; effect: RunEffect | 'authorize'; error: unknown; progress: Record<string, unknown> }

/** A recorded write that may still land (the outbox holds it): the booking waits on its nonce. */
function inFlight(error: unknown): { hash: Hex; nonce: number } | null {
  return error instanceof EscrowError && error.txHash && error.nonce !== undefined && error.code === 'timeout'
    ? { hash: error.txHash, nonce: error.nonce }
    : null
}
/** Worth retrying later (RPC trouble before signing). Definite refusals (reverted, already_captured, ...) are not. */
function isTransient(error: unknown): boolean {
  return !(error instanceof EscrowError) || error.code === 'timeout' || error.code === 'unknown'
}

async function setPending(tx: Tx, bookingId: number, p: PendingTx, nonce: number | null) {
  await tx`update bookings set pending_tx = ${tx.json(p as never)}, pending_nonce = ${nonce}, updated_at = now() where id = ${bookingId}`
}
async function clearPending(tx: Tx, bookingId: number) {
  await tx`update bookings set pending_tx = null, pending_nonce = null, updated_at = now() where id = ${bookingId}`
}

/** Between tries at a call's settlement: 5 minutes, doubling, at most 30 (so every hourly sweep tries). */
const CALL_RETRY_MS = 5 * 60_000
const CALL_RETRY_MAX_MS = 30 * 60_000

/**
 * A call's settlement failed, or reverted. Its decision stays saved and is tried again after a pause, for as long as it
 * takes: no limit to run out of, and a page view inside the pause tries (and counts) nothing. The owner is alerted once.
 */
async function countTry(tx: Tx, b: Booking, now: Date) {
  if (b.callRetryAt && now.getTime() < b.callRetryAt.getTime()) return
  const tries = (b.callTries ?? 0) + 1
  const retryAt = new Date(now.getTime() + Math.min(CALL_RETRY_MS * 2 ** Math.min(tries - 1, 10), CALL_RETRY_MAX_MS))
  await tx`update bookings set call_tries = ${tries}, call_retry_at = ${retryAt}, updated_at = now() where id = ${b.id}`
  if (tries === CALL_TRIES_ALERT) await writeEvent(tx, b.id, 'needs_owner', now, { ...b.callDecision, attempts: tries })
}

/**
 * After a failed effect: a write in flight keeps the intent with its nonce. Otherwise (nothing signed)
 * the intent is kept only for transient errors and only for `retryable` (or void_rest) intents, at most
 * MAX_RETRIES times, then needs_owner.
 */
async function keepAfterFailure(
  tx: Tx,
  b: Booking,
  error: unknown,
  base: Omit<PendingTx, 'op' | 'attempts'>,
  progress: Record<string, unknown>,
  retryable: boolean,
  attempts: number,
  now: Date,
) {
  const sent = inFlight(error)
  const op = (progress.op as Op) ?? (base.effect === 'void_rest' ? 'void' : (base.effect as Op))
  // When this write first failed or went in flight: kept across re-runs, so /admin can tell a stuck one.
  base = { ...base, since: base.since ?? now.toISOString() }
  if (sent) {
    await setPending(tx, b.id, { ...base, op, attempts }, sent.nonce)
    return
  }
  // A call's decision is saved on the booking itself: nothing to keep here.
  if (openDecision(b) && base.effect !== 'void_rest') {
    if (!isLockTimeout(error)) await countTry(tx, b, now)
    return
  }
  // The outbox lock was busy (55P03): nothing was signed and nothing failed. A queued intent stays as it was
  // (same count) for the next read; a clock simply runs again on the next read.
  if (isLockTimeout(error)) {
    if (retryable) await setPending(tx, b.id, { ...base, op, attempts }, null)
    return
  }
  // A void_rest never blocks anything (the booking is released), so it is retried on any error but
  // nothing_capturable (done). Other intents are retried only for transient errors.
  const retry = base.effect === 'void_rest' ? !(error instanceof EscrowError && error.code === 'nothing_capturable') : isTransient(error)
  if (!retryable || !retry) return
  const next = attempts + 1
  if (next > MAX_RETRIES) {
    await clearPending(tx, b.id)
    await writeEvent(tx, b.id, 'needs_owner', now, { effect: base.effect, to: base.to, kind: base.kind, attempts })
    return
  }
  await setPending(tx, b.id, { ...base, op, attempts: next }, null)
}

type Moved = { moved: boolean; failure: Failure | null }

/**
 * The transition `to` with its effect. Persists on success (moved). On failure the row's state does not
 * change (see keepAfterFailure for what is kept). A release whose capture landed but whose remainder void
 * failed still moves, with a void_rest follow-up kept.
 */
async function transition(
  tx: Tx,
  b: Booking,
  to: BookingState,
  effect: RunEffect | undefined,
  patch: Patch,
  kind: string,
  now: Date,
  data: Record<string, unknown>,
  retry: { attempts: number; since?: string } | null = null,
): Promise<Moved> {
  let fx: EffectResult = { patch: {}, data: {} }
  if (effect) {
    const progress: Record<string, unknown> = {}
    const intent: TxIntent = { effect, to, kind, patch: storePatch(patch), data }
    try {
      fx = await runEffect(b, effect, now, progress, intent)
    } catch (error) {
      const base = { effect, to, kind, patch: storePatch(patch), data: { ...data, ...progress }, since: retry?.since }
      await keepAfterFailure(tx, b, error, base, progress, retry !== null || effect === 'void_rest', retry?.attempts ?? 0, now)
      return { moved: false, failure: { bookingId: b.id, effect, error, progress } }
    }
  }
  await persist(tx, b, to, { ...patch, ...fx.patch, pendingTx: null, pendingNonce: null }, kind, now, { ...data, ...fx.data })
  if (fx.rest) {
    const base = { effect: 'void_rest' as const, to, kind: 'remainder', patch: {}, data: {} }
    await keepAfterFailure(tx, b, fx.rest.error, base, fx.rest.progress, true, 0, now)
    return { moved: true, failure: { bookingId: b.id, effect: 'void_rest', error: fx.rest.error, progress: {} } }
  }
  return { moved: true, failure: null }
}

/**
 * none: nothing was waiting. pending: a write of this booking may still land (nothing else moves or is
 * sent). blocked: a write needs the owner (it may still land; nothing is sent until the owner clears it).
 * resolved: something was settled; re-read the row.
 */
type Resolved = { status: 'none' | 'pending' | 'blocked' | 'resolved'; failure?: Failure }

const TX_COLUMN = { authorize: 'authTx', capture: 'captureTx', void: 'voidTx' } as const

/**
 * Resolves this booking's operator txs before anything else moves. The rule: nothing new is sent for a
 * booking while an earlier write for it could still land. Each row is moved by the outbox first.
 * - signed/sent: pending. needs_owner: blocked (a needs_owner event is written once per tx).
 * - landed: the hash goes on the row (tx_landed); if the intent waits on it, the transition re-runs
 *   against chain state (the landed write is skipped, any rest done).
 * - reverted: tx_reverted; the intent re-runs from chain state (a duplicate just finds nothing to move),
 *   counted as a retry (at most 5).
 * - dropped (the owner's ruling on a needs_owner row: nothing of ours landed): tx_dropped, re-run.
 * - an intent with no nonce (a transient failure before signing): re-run, counting attempts.
 */
async function resolvePending(tx: Tx, b: Booking, now: Date): Promise<Resolved> {
  const p = b.pendingTx
  const rows = await txsToResolve(b.id, b.pendingNonce)
  let touched = false

  const rerun = async (bb: Booking, by: string, attempts: number): Promise<Resolved> => {
    const since = p?.since
    // An authorize that landed after the wait funds the booking here, under the same lock (M1).
    if (p?.effect === 'authorize') {
      await fundLanded(tx, { ...bb, pendingTx: null, pendingNonce: null }, now, by)
      return { status: 'resolved' }
    }
    if (!p || !p.to) return { status: 'resolved' }
    const keep: Patch = {}
    if (bb.captureTx) keep.captureTx = bb.captureTx
    if (bb.voidTx) keep.voidTx = bb.voidTx
    const res = await transition(
      tx,
      { ...bb, pendingTx: null, pendingNonce: null },
      p.to,
      p.effect as RunEffect,
      { ...loadPatch(p.patch), ...keep },
      p.kind,
      now,
      { ...p.data, resolvedNonce: bb.pendingNonce, resolvedBy: by },
      { attempts, since },
    )
    return { status: 'resolved', failure: res.failure ?? undefined }
  }

  for (const row0 of rows) {
    const row = IN_FLIGHT.includes(row0.status) || row0.status === 'needs_owner' ? await resolveOperatorTx(row0.nonce, now) : row0
    const info = { nonce: row.nonce, op: row.op, hashes: row.hashes }
    const mine = p !== null && b.pendingNonce === row.nonce
    if (IN_FLIGHT.includes(row.status)) return { status: 'pending' }
    if (row.status === 'needs_owner' && row.op === 'authorize' && (await getEscrow().neverLanded(row.call.args[0], row.nonce).catch(() => false))) {
      await dropProven(row.nonce)
      row.status = 'dropped'
    }
    if (row.status === 'needs_owner') {
      const [seen] = await tx`select 1 from booking_events where booking_id = ${b.id} and kind = 'needs_owner' and data->>'nonce' = ${String(row.nonce)}`
      if (!seen) await writeEvent(tx, b.id, 'needs_owner', now, { ...info, note: row.note })
      return { status: 'blocked' }
    }
    // The payment landed and the chain can't show it yet: the booking waits on it, never lapses or takes another.
    if (row.status === 'landed' && row.op === 'authorize' && b.state === 'accepted' && String(row.call.args[0].salt) === b.salt && !(await escrowFor({ ...b, authTx: row.landedHash }).state(b.paymentInfo!).catch(() => null)))
      return { status: 'pending' }
    touched = true
    if (row.status === 'landed') {
      const col = TX_COLUMN[row.op]
      const patch: Patch = {}
      // Only a write on the booking's own payment fills its column.
      const own = b.salt !== null && String(row.call.args[0].salt) === b.salt
      if (own && (mine || !b[col])) patch[col] = row.landedHash!
      if (mine && typeof p.data.captureTx === 'string' && row.op !== 'capture') patch.captureTx = p.data.captureTx as Hex
      const cols = toColumns(tx, mine ? { ...patch, pendingTx: null, pendingNonce: null } : patch)
      if (Object.keys(cols).length) await tx`update bookings set ${tx(cols)}, updated_at = now() where id = ${b.id}`
      await writeEvent(tx, b.id, 'tx_landed', now, { ...info, landed: row.landedHash })
      if (mine) return rerun({ ...b, ...patch }, 'landed', 0)
      continue
    }
    if (row.status === 'reverted') await writeEvent(tx, b.id, 'tx_reverted', now, { ...info, reverted: row.landedHash })
    else await writeEvent(tx, b.id, 'tx_dropped', now, info)
    if (!mine) continue
    await clearPending(tx, b.id)
    if (openDecision(b)) {
      // The clock carries the decision out again: after a pause if this write reverted, now if the owner dropped it.
      if (row.status === 'reverted') await countTry(tx, b, now)
      return { status: 'resolved' }
    }
    const attempts = (p.attempts ?? 0) + (row.status === 'reverted' ? 1 : 0)
    if (attempts > MAX_RETRIES) {
      await writeEvent(tx, b.id, 'needs_owner', now, { effect: p.effect, to: p.to, kind: p.kind, attempts: p.attempts ?? 0 })
      return { status: 'resolved' }
    }
    return rerun(b, row.status, attempts)
  }
  const rec = await reconcileLanded(tx, b.code, now)
  if (rec) return rec
  const extras = await returnExtras(tx, b, now)
  for (const x of extras.failed) await alertTwoPayments(b.id, x)
  if (extras.pending) return { status: 'pending' }
  if (p && (b.pendingNonce === null || !rows.some((r) => r.nonce === b.pendingNonce))) {
    await clearPending(tx, b.id)
    return rerun(b, 'retry', p.attempts ?? 0)
  }
  return { status: touched ? 'resolved' : 'none' }
}

/**
 * A landed write the booking lost track of (security review, Task 6a). Every outbox row carries the
 * transition it completes; if a capture or void of this booking's own payment landed but the booking is not
 * yet final, that transition is completed now from chain state (the landed write is skipped, any remainder
 * done), before any clock or action. Capture and void transitions only ever lead to final states, so a
 * final booking has nothing left to complete. A landed re-authorization the booking still waits on is
 * swapped in the same way. Not possible now (the chain can't be read): pending, so nothing else moves.
 * Null when nothing needed completing.
 */
async function reconcileLanded(tx: Tx, code: string, now: Date): Promise<Resolved | null> {
  const b0 = await lockRow(tx, code)
  if (!b0) return null
  const landed = await landedWithIntent(b0.id)
  for (const row of landed) {
    const b = { ...b0, pendingTx: null, pendingNonce: null }
    const it = row.intent!
    const salt = String(row.call.args[0].salt)
    if ((it.effect === 'capture' || it.effect === 'void') && it.to && !FINAL_STATES.includes(b.state) && salt === b.salt) {
      const keep: Patch = {}
      if (b.captureTx) keep.captureTx = b.captureTx
      if (b.voidTx) keep.voidTx = b.voidTx
      const col = TX_COLUMN[row.op]
      if (row.op !== 'authorize' && !b[col]) keep[col] = row.landedHash!
      await writeEvent(tx, b.id, 'tx_reconciled', now, { nonce: row.nonce, op: row.op, to: it.to, kind: it.kind })
      const res = await transition(tx, b, it.to as BookingState, it.effect, { ...loadPatch(it.patch), ...keep }, it.kind, now, { ...it.data, reconciledNonce: row.nonce })
      return { status: res.moved ? 'resolved' : 'pending', failure: res.failure ?? undefined }
    }
    if (it.effect === 'authorize' && b.state === 'accepted' && salt === b.salt) {
      const f = await fundLanded(tx, b, now, 'reconciled')
      if (f === 'unreadable') return { status: 'pending' }
      if (f === 'funded') return { status: 'resolved' }
      continue
    }
  }
  return null
}

/**
 * M1: our authorize for this booking landed after the founder's wait. Under the row lock, an accepted booking is
 * funded when the chain shows the payment collected with capturable = maxAmount and nothing captured (the
 * same check authorizeAndFund makes). The PaymentInfo was checked field by field before the authorize was
 * sent. Past reply_by it funds only if our authorize was first sent before reply_by (I1: the outbox's sent
 * time, never the landing time); funded_at is still `now`. Anything else leaves it accepted (its lapse clock
 * voids whatever is held). 'unreadable': the chain could not be read, so nothing else should move now.
 */
export async function fundLanded(tx: Tx, b: Booking, now: Date, by: string): Promise<'funded' | 'no' | 'unreadable'> {
  const pi = b.paymentInfo
  if (b.state !== 'accepted' || !pi || !b.payer || !b.salt) return 'no'
  let s
  try {
    s = await getEscrow().state(pi)
  } catch {
    return 'unreadable'
  }
  if (!s.collected && (await currentMayHold(b))) return 'unreadable' // the read is behind
  if (!s.collected || s.capturable !== pi.maxAmount || s.refundable !== 0n) return 'no'
  const authTx = b.authTx ?? (await landedAuthorize(b.id, b.salt!))
  // I1: the pay clock is judged at the time our authorize was first sent (the outbox), not when it landed.
  // One sent before reply_by funds even if it lands after; anything else is left for the lapse to void.
  let at = now
  if (b.replyBy && now.getTime() >= b.replyBy.getTime()) {
    const sent = await authorizeSentAt(b.id, b.salt)
    if (!sent || sent.getTime() >= b.replyBy.getTime()) return 'no'
    at = sent
  }
  const a = apply(b, 'authorized', at, { authTx: authTx ?? undefined })
  if ('error' in a) return 'no'
  // A call's 14 days to pick a time count from the payment as recorded, like its 30 days.
  const pickBy = b.format === 'call' ? { dueAt: callPickBy(b, now) } : {}
  const patch = { ...a.patch, ...pickBy, fundedAt: now, pendingTx: null, pendingNonce: null }
  await persist(tx, b, a.state, patch, 'authorized', now, { by, authTx, ...(at !== now ? { sentAt: at.toISOString() } : {}) })
  // Lock it on yes (v7.3): the authorize from the founder's pre-signed lock landed late, so acceptRequest said
  // nothing to the founder; they hear it now, once this transaction commits.
  if (b.lock && b.lock.salt === b.salt) txLogs.get(tx)?.notices.push(['locked_on_yes', { ...b, ...patch, state: a.state }])
  return 'funded'
}

/**
 * Writes effect_failed, unless the last one for this booking had the same effect and code and is under
 * an hour old (a stuck retry would otherwise write one per read). Non-escrow errors keep only their class
 * name: raw messages can quote the RPC URL.
 */
async function recordFailure(f: Failure, now: Date) {
  const e = f.error
  if (isLockTimeout(e)) return // busy, not a failure: the next read tries again
  const code = e instanceof EscrowError ? e.code : 'unknown'
  const errorClass = e instanceof Error ? e.constructor.name : typeof e
  console.error('[booking] effect failed', f.bookingId, f.effect, errorClass, code)
  const [last] = await sql`
    select at, data from booking_events where booking_id = ${f.bookingId} and kind = 'effect_failed' order by id desc limit 1`
  if (last && last.data?.effect === f.effect && last.data?.code === code && now.getTime() - new Date(last.at).getTime() <= FAILURE_REPEAT_MS) return
  const data: Record<string, unknown> = { ...f.progress, effect: f.effect, code, errorClass }
  if (e instanceof EscrowError) {
    data.message = e.message // our own text; raw RPC text is redacted in real-escrow
    data.txHash = e.txHash ?? null
  }
  await writeEvent(sql, f.bookingId, 'effect_failed', now, data)
}

/** The hash of our capture that landed for this booking and salt on this chain, if the outbox has one. */
async function landedCapture(bookingId: number, salt: string): Promise<Hex | null> {
  const [r] = await operatorSql`
    select landed_hash from operator_txs
    where chain_id = ${currentChainId()} and booking_id = ${bookingId} and op = 'capture' and status = 'landed'
      and call->'args'->0->'salt'->>'$n' = ${salt}
    order by nonce desc limit 1`
  return (r?.landed_hash as Hex | undefined) ?? null
}

/** The hash of our authorize that landed for this booking and salt, if the outbox has one. */
async function landedAuthorize(bookingId: number, salt: string): Promise<Hex | null> {
  const [r] = await operatorSql`
    select landed_hash from operator_txs
    where chain_id = ${currentChainId()} and booking_id = ${bookingId} and op = 'authorize' and status = 'landed' and call->'args'->0->'salt'->>'$n' = ${salt}
    order by nonce desc limit 1`
  return (r?.landed_hash as Hex | undefined) ?? null
}

/**
 * When our authorize for this booking and salt was first sent, from the outbox: the intent's sentAt (written
 * once, when the row is recorded) or, for a row without one, its sent_at (moved by a replacement, so later).
 * The earliest landed authorize row for this salt. Null when the outbox has none.
 */
async function authorizeSentAt(bookingId: number, salt: string): Promise<Date | null> {
  const [r] = await operatorSql`
    select min(coalesce((intent->'data'->>'sentAt')::timestamptz, sent_at)) as at from operator_txs
    where chain_id = ${currentChainId()} and booking_id = ${bookingId} and op = 'authorize' and status = 'landed'
      and call->'args'->0->'salt'->>'$n' = ${salt}`
  return r?.at ? new Date(r.at) : null
}

// ---- public ----

export async function getBooking(code: string): Promise<Booking | null> {
  const [r] = await sql`select * from bookings where chain_id = ${currentChainId()} and code = ${code}`
  return r ? toBooking(r) : null
}

export type NewRequest = {
  code: string
  creatorId: number
  founderId: number
  format: Format
  brief: string
  /** The offer, from the request sheet (checked by the caller). Fee and total are provisional until pay. */
  priceCents: number
  /** The founder's preferred post date. A call has none: its time is picked after paying. */
  preferredAt: Date | null
  /** The must-have link (null when not ticked). */
  link: string | null
  /** The must-have tag (null when not ticked). */
  mustTag: string | null
  /** The founder's post a reply or a quote is for (parsePostUrl's answer); left out for other formats. */
  target?: { postId: string; url: string } | null
  /** To a creator who isn't live (v7.3): reply_by is UNCLAIMED_REPLY_MS out (a placeholder creator gets no notice). */
  unclaimed?: boolean
  /** A call: what it is about (required, checked by the caller against the person's call_for). */
  callTopic?: CallTopic
  now?: Date
}

/**
 * Inserts a `requested` booking and its `created` event. No money and no PaymentInfo: the salt, the payer
 * and the payment are made at pay time, after the yes. The creator answers by reply_by (REPLY_MS, or
 * UNCLAIMED_REPLY_MS for a creator who isn't live, fixed now). A call needs a topic and a brief of at most 280
 * characters, goes only to someone on EarnKit, and stores no post fields; anything else is a caller's bug and throws.
 */
export async function insertRequest(n: NewRequest, inTx?: Db): Promise<Booking> {
  const now = n.now ?? clockNow()
  const call = n.format === 'call'
  const unclaimed = n.unclaimed === true
  if (call && (!n.callTopic || unclaimed || n.brief.length > MAX_CALL_BRIEF)) throw new Error('insertRequest: not a valid call request')
  const fee = feeCents(n.priceCents, false, n.format)
  const post = call ? { link: null, mustTag: null, target: null, preferredAt: null } : n
  const replyBy = new Date(now.getTime() + (unclaimed ? UNCLAIMED_REPLY_MS : REPLY_MS))
  const body = async (tx: Db) => {
    const [r] = await tx`
      insert into bookings (chain_id, code, creator_id, founder_id, format, brief, link, must_tag, target_post_id, target_url, preferred_at, price_cents, fee_cents,
        total_cents, state, reply_by, unclaimed, call_topic, created_at, updated_at)
      values (${currentChainId()}, ${n.code}, ${n.creatorId}, ${n.founderId}, ${n.format}, ${n.brief}, ${post.link}, ${post.mustTag}, ${post.target?.postId ?? null}, ${post.target?.url ?? null}, ${post.preferredAt},
        ${n.priceCents}, ${fee}, ${n.priceCents + fee}, 'requested', ${replyBy}, ${unclaimed}, ${call ? n.callTopic! : null}, ${now}, ${now})
      returning *`
    const b = toBooking(r)
    await writeEvent(tx, b.id, 'created', now, { to: 'requested' })
    return b
  }
  if (inTx) return body(inTx)
  const made = (await sql.begin((tx) => body(tx as unknown as Db))) as unknown as Booking
  // After commit: the creator's bell row and email. (With a caller's transaction, the caller notifies once it commits.)
  // A placeholder creator has neither (notify skips it): the founder's own post is the delivery.
  const kind = noticeKind('created', made.state, made.state, made.format)
  if (kind) await notify(kind, made)
  if (call) await notifyCall(made, now)
  return made
}

export type SettleOptions = {
  /**
   * Let a waiting post link's hold (due + 24h) run out into missed. Only the sweep sets this, and only
   * after it checked the link with X (sweep.ts), so the hold's expiry never voids a post X would confirm. A
   * page view leaves the booking funded until then.
   */
  expireSubmissions?: boolean
  /**
   * The payout re-read of a live post, done outside the row lock. Given, it is used as is (tests, the owner);
   * left out, settle runs rereadPost itself when the stored row is live and flag_by has come.
   */
  seen?: Seen
  /** The X provider for that re-read (tests; the sweep passes its own). */
  provider?: Pick<XProvider, 'tweetById' | 'ready'>
}

/**
 * The read path: resolves a timed-out write, then applies every clock due at `now` (effect first).
 * Never waits: if another request holds the row, returns it as it is. Throws only for an unknown code.
 */
export async function settle(code: string, now: Date = clockNow(), opts: SettleOptions = {}): Promise<Booking> {
  return (await settleCounted(code, now, opts)).booking
}

/** settle, also saying how many state moves it made (0 when the row was busy: concurrent settles skip it). */
export async function settleCounted(code: string, now: Date = clockNow(), opts: SettleOptions = {}): Promise<{ booking: Booking; moved: number }> {
  const failures: Failure[] = []
  if (!opts.seen) {
    // A call (v8.0) has no post: nothing is read, and its payout never waits on X.
    // The payout re-read (Task 6): read X before the row lock, never under it. A booking with a write in
    // flight, or past the capture limit, waits without a read (settleLocked decides those).
    const stored = await getBooking(code)
    if (stored && stored.format !== 'call' && stored.state === 'live' && stored.flagBy && now.getTime() >= stored.flagBy.getTime() && !stored.pendingTx && !pastCaptureLimit(stored, now)) {
      const post = await rereadPost(stored, { provider: opts.provider, now })
      opts = { ...opts, seen: post === 'unknown' ? {} : { post } }
    }
  }
  let moved = 0
  try {
    // Again only after a call wrote something down (its decision): that is committed before anything is sent.
    for (let i = 0; i < MAX_CLOCK_STEPS; i++) {
      const log: TxLog = { moved: 0, notices: [], alerts: new Map() }
      const again = await settleLocked(code, now, failures, opts, log)
      moved += log.moved
      if (!again) break
    }
  } catch (e) {
    // An outbox lock held past 5s: nothing was signed (or it is recorded); the row is read as it stands.
    if (!isLockTimeout(e)) throw e
  }
  for (const f of failures) await recordFailure(f, now)
  const b = await getBooking(code)
  if (!b) throw new Error(`booking not found: ${code}`)
  return { booking: b, moved }
}

/** settle's transaction: resolve, then the clocks. True when something was only written down, so the clocks run again. */
async function settleLocked(code: string, now: Date, failures: Failure[], opts: SettleOptions, log: TxLog): Promise<boolean> {
  let again = false
  await begin(async (tx) => {
    const [r] = await tx`select * from bookings where chain_id = ${currentChainId()} and code = ${code} for update skip locked`
    if (!r) return // unknown, or busy: read below
    let b = toBooking(r)
    const res = await resolvePending(tx, b, now)
    if (res.status === 'pending' || res.status === 'blocked') return
    if (res.failure) failures.push(res.failure)
    if (res.status === 'resolved') b = (await lockRow(tx, code))!
    // A present re-read clears an earlier not_found, so only two not_found reads in a row can refund.
    if (opts.seen?.post === 'present' && b.state === 'live' && b.postGoneAt) {
      await tx`update bookings set post_gone_at = null where id = ${b.id}`
      b = { ...b, postGoneAt: null }
    }
    for (let i = 0; i < MAX_CLOCK_STEPS; i++) {
      if (i > 0) {
        const next = await lockRow(tx, code)
        if (!next) return
        b = next
      }
      // Something still in flight or queued for retry: clocks wait. A definite failure was cleared, so they run.
      if (b.pendingTx) return
      const step = nextOnClock(b, now, opts.seen)
      if (!step) return
      if (step.error) {
        const [seen] = await tx`select 1 from booking_events where booking_id = ${b.id} and kind = ${step.error}`
        if (!seen) await writeEvent(tx, b.id, step.error, now, { state: b.state })
        return
      }
      if (step.patch) {
        await persist(tx, b, step.state, step.patch, 'clock', now, step.patch.callDecision ? { decision: step.patch.callDecision } : {})
        again = true
        return
      }
      if (step.state === 'missed' && b.postSubmittedUrl) {
        // The waiting link held the clock as long as it may (due + 24h). Only the sweep, after checking the
        // link with X, lets it expire: recorded, then missed as usual.
        if (!opts.expireSubmissions) return
        const [seen] = await tx`select 1 from booking_events where booking_id = ${b.id} and kind = 'submission_expired'`
        if (!seen) await writeEvent(tx, b.id, 'submission_expired', now, { url: b.postSubmittedUrl, submittedAt: b.postSubmittedAt?.toISOString() ?? null })
      }
      const m = await transition(tx, b, step.state, step.effect, transitionPatch(step.state, now), 'clock', now, openDecision(b) ? { decision: b.callDecision } : {})
      if (m.failure) failures.push(m.failure)
      if (!m.moved) return
    }
  }, log)
  return again
}

type Role = 'creator' | 'founder' | 'owner' | 'either'
const ROLE: Record<Event, Role> = {
  accept: 'creator',
  counter: 'creator',
  decline: 'creator',
  live: 'creator',
  take_counter: 'founder',
  refuse_counter: 'founder',
  withdraw: 'founder',
  flag: 'founder',
  authorized: 'founder',
  release: 'owner',
  refund: 'owner',
  // Calls (v8.0): either of the two; the machine then checks which side may do what (input.by).
  set_time: 'either',
  call_off: 'either',
  confirm: 'either',
  report: 'either',
  answer_report: 'either',
  agree_time: 'founder',
  add_note: 'either',
  had_call: 'creator',
}

export function ownerXIds(): string[] {
  return (process.env.KIT_OWNER_X_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** Which side of the booking this person is (null: neither). */
async function sideOf(tx: Tx, b: Booking, xUserId: string): Promise<Side | null> {
  const [r] = await tx`select id from creators where x_user_id = ${xUserId}`
  if (!r) return null
  return Number(r.id) === b.creatorId ? 'creator' : Number(r.id) === b.founderId ? 'founder' : null
}

async function hasRole(tx: Tx, b: Booking, xUserId: string, need: Role): Promise<boolean> {
  if (need === 'owner') return ownerXIds().includes(xUserId)
  const side = await sideOf(tx, b, xUserId)
  return side !== null && (need === 'either' || side === need)
}

/**
 * One person's action on a booking. Settles first, then under the row lock (5s at most): checks the role,
 * resolves a timed-out write, applies the event, runs its effect and persists. `authorized` is not an
 * action: only authorizeAndFund moves a booking to funded. input.by is always set here, from who is signed in.
 * On a paid call an action that moves money saves the decision, then settle carries it out. If the chain can't be
 * reached the booking comes back in its old state with callDecision set: the action counted, and the sweep finishes it.
 */
export async function act(
  code: string,
  who: { xUserId: string },
  event: Event,
  input: EventInput = {},
  now: Date = clockNow(),
  opts: { notify?: boolean } = {},
): Promise<Booking | { error: string }> {
  if (event === 'authorized') return { error: "This booking can't do that now." }
  if (!(await getBooking(code))) return { error: NOT_FOUND }
  await settle(code, now)
  const failures: Failure[] = []
  let refused: { error: string } | null
  // notify: false: this event's own notice is left to the caller (acceptRequest with a signed lock, v7.3 Task 6).
  const log: TxLog = { moved: 0, notices: [], alerts: new Map(), mute: opts.notify === false ? event : undefined }
  try {
    refused = (await begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      let b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      if (!(await hasRole(tx, b, who.xUserId, ROLE[event]))) return { error: "You can't do that on this booking." }
      const res = await resolvePending(tx, b, now)
      if (res.status === 'pending') return { error: CONFIRMING }
      if (res.status === 'blocked' && b.state !== 'released') return { error: NEEDS_CHECK }
      if (res.failure) failures.push(res.failure)
      if (res.status === 'resolved') b = (await lockRow(tx, code))!
      // Queued for a retry (nothing signed): nothing else moves. A released booking answers PAID_OUT below
      // even while its remainder void is retried or blocked. A definite failure was cleared, so the action runs.
      if (b.pendingTx && b.state !== 'released') return { error: EFFECT_ERROR }
      const side = await sideOf(tx, b, who.xUserId)
      const r = apply(b, event, now, { ...input, by: side ?? undefined })
      if ('error' in r) return r
      const m = await transition(tx, b, r.state, r.effect, r.patch, event, now, { by: who.xUserId, ...(r.patch.callDecision ? { decision: r.patch.callDecision } : {}) })
      if (m.failure) failures.push(m.failure)
      if (!m.moved) {
        const e = m.failure?.error
        if (e instanceof EscrowError && e.code === 'already_captured') return { error: PAID_OUT }
        if (isLockTimeout(e)) return { error: BUSY }
        return { error: inFlight(e) ? CONFIRMING : EFFECT_ERROR }
      }
      return null
    }, log)) as { error: string } | null
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
    // Another booking went live with this post first; the transaction rolled back, so nothing moved.
    if (event === 'live' && isPostReused(e)) return { error: POST_USED }
    throw e
  }
  for (const f of failures) await recordFailure(f, now)
  if (refused) return refused
  const after = (await getBooking(code))!
  return openDecision(after) ? settle(code, now) : after
}

/** True when every PaymentInfo field equals the expected one (addresses case-insensitive). */
function samePaymentInfo(a: PaymentInfo, e: PaymentInfo): boolean {
  const addr = (x: Address, y: Address) => isAddressEqual(x, y)
  return (
    addr(a.operator, e.operator) &&
    addr(a.payer, e.payer) &&
    addr(a.receiver, e.receiver) &&
    addr(a.token, e.token) &&
    a.maxAmount === e.maxAmount &&
    a.preApprovalExpiry === e.preApprovalExpiry &&
    a.authorizationExpiry === e.authorizationExpiry &&
    a.refundExpiry === e.refundExpiry &&
    a.minFeeBps === e.minFeeBps &&
    a.maxFeeBps === e.maxFeeBps &&
    addr(a.feeReceiver, e.feeReceiver) &&
    a.salt === e.salt
  )
}

export const FREE_USED = 'Your free first booking is used. Pay again to pay with the fee.'
export const PAY_CLOSED = 'The time to pay ran out. Send a new request.'

/** The fee assert: the format's fee (feeCents: 10%, 25% for a call; 0 when waived, never for a call; $1 price floor) and total = price + fee. */
function feeOk(b: Booking): boolean {
  try {
    return !(b.format === 'call' && b.feeWaived) && b.feeCents === feeCents(b.priceCents, b.feeWaived, b.format) && b.totalCents === b.priceCents + b.feeCents
  } catch {
    return false
  }
}

/** Moved to quote.ts (shared with notify and the pay card); kept exported here for callers. */
export { freeFirstUsed }

/**
 * The PaymentInfo this booking accepts, rebuilt from the server's own values: operator, payer, receiver =
 * the wallet fixed at the yes (bookings.receiver, never creators.payout_address), USDC, maxAmount = the total, fee bps 0 to the
 * format's cap (feeRule: 1000, a call 2000; 0 when the fee is waived), fee receiver and salt. Expiries are taken from `pi` (paymentWindowOk checks them). Null when
 * the booking has no receiver.
 */
function expectedPaymentInfo(b: Booking, pi: PaymentInfo, payer: Address, totalCents: number, salt: bigint): PaymentInfo | null {
  if (!b.receiver) return null
  const cfg = chainConfig()
  return {
    operator: cfg.operator,
    payer: getAddress(payer),
    receiver: getAddress(b.receiver),
    token: cfg.usdc,
    maxAmount: usdcUnits(totalCents),
    preApprovalExpiry: pi.preApprovalExpiry,
    authorizationExpiry: pi.authorizationExpiry,
    refundExpiry: pi.refundExpiry,
    minFeeBps: MIN_FEE_BPS,
    maxFeeBps: maxFeeBpsFor(b.format, b.feeWaived),
    feeReceiver: cfg.feeReceiver,
    salt,
  }
}

/**
 * The only path to `funded` (Task 5 calls it with the founder's signature). Under the row lock:
 * 1. the booking is accepted (unpaid), its pay clock has not run out (I2: nothing is sent once reply_by is
 *    reached, even if settle could not lapse the row yet), and the founder is this booking's founder;
 * 2. the fee assert holds (fee = feeCents(price, waived, format), total = price + fee), the stored PaymentInfo equals
 *    one rebuilt here (operator, receiver = bookings.receiver, USDC, maxAmount = total, fee bps cap, fee
 *    receiver, salt), its expiries follow policy (paymentWindowOk), and the payer matches; a waived fee takes
 *    the per-founder advisory lock and is refused once the free first booking is used (FREE_USED);
 * 3. authorize through the outbox, unless the chain already shows it collected (a retry);
 * 4. the chain shows collected with capturable = maxAmount and nothing captured;
 * 5. persist funded. auth_tx is only ever our own authorize hash.
 * A booking already funded for this founder is returned as is (double submit).
 *
 * window 'lock' (v7.3 Task 6, from fundFromLock): the PaymentInfo was pre-signed at request time, so its
 * expiries are checked with lockWindowOk (preApprovalExpiry = the lock's reply deadline, 45 days from signing)
 * in place of paymentWindowOk. Everything else is the same code.
 */
export async function authorizeAndFund(
  code: string,
  founderXId: string,
  signature: Hex,
  payer: Address,
  now: Date = clockNow(),
  opts: { window?: 'pay' | 'lock' } = {},
): Promise<Booking | { error: string }> {
  if (!(await getBooking(code))) return { error: NOT_FOUND }
  await settle(code, now)
  let failure: Failure | null = null
  let refused: { error: string } | null
  try {
    refused = (await begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      let b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      if (!(await hasRole(tx, b, founderXId, 'founder'))) return { error: "You can't do that on this booking." }
      const res = await resolvePending(tx, b, now)
      if (res.status === 'pending') return { error: STILL_CONFIRMING }
      if (res.status === 'blocked') return { error: NEEDS_CHECK }
      if (res.status === 'resolved') b = (await lockRow(tx, code))!
      if (b.pendingTx) return { error: EFFECT_ERROR }
      if (b.state !== 'accepted') {
        if (b.state === 'lapsed') return { error: PAY_CLOSED }
        return b.fundedAt ? null : { error: "This booking can't take a payment now." }
      }
      // I2: the pay clock ran out but settle could not lapse the row yet (busy, or its void failed). Nothing is
      // sent: an authorize sent now could never fund it.
      if (nextOnClock(b, now)) return { error: PAY_CLOSED }

      const pi = b.paymentInfo
      const expected = pi && b.salt ? expectedPaymentInfo(b, pi, payer, b.totalCents, BigInt(b.salt)) : null
      const windowEnd = payWindowEnd(b, now)
      const windowOk = (p: PaymentInfo, builtAt: Date, dueAt: Date) =>
        opts.window === 'lock'
          ? !!b.lock && b.lock.salt === b.salt && lockWindowOk(p, builtAt, new Date(b.lock.replyBy), dueAt, now)
          : paymentWindowOk(p, builtAt, dueAt, now)
      if (
        !pi ||
        !expected ||
        !b.paymentBuiltAt ||
        !windowEnd ||
        !feeOk(b) ||
        !samePaymentInfo(pi, expected) ||
        !windowOk(pi, b.paymentBuiltAt, windowEnd) ||
        (b.payer && !isAddressEqual(b.payer, payer))
      )
        return { error: MISMATCH }
      if (b.feeWaived) {
        // The free first booking is the founder's first to reach funded: one at a time per founder.
        await tx`select pg_advisory_xact_lock(hashtext('kit.free_first'), ${b.founderId}::int)`
        if (await freeFirstUsed(tx, b.founderId, b.id)) return { error: FREE_USED }
      }

      // Another payment of this booking landed or may still land (a landed one is on its way back: returnExtras).
      if (await paymentOpen(tx, b, 'other')) return { error: STILL_CONFIRMING }

      const escrow = getEscrow()
      let authTx: Hex | null = b.authTx
      const progress: Record<string, unknown> = { op: 'authorize' }
      try {
        let s = await escrow.state(pi)
        if (!s.collected) {
          if (now.getTime() >= pi.preApprovalExpiry * 1000) return { error: 'This payment window closed. Pay again.' }
          // The first send time goes on the outbox row (intent), so a landing after reply_by is judged by it (I1).
          authTx = await write(b.id, { op: 'authorize', pi, signature }, now, { effect: 'authorize', to: null, kind: 'authorized', patch: {}, data: { sentAt: now.toISOString() } })
          s = await escrow.state(pi)
        }
        // write only returns once it landed, so a read without the payment is behind (the catch keeps waiting on it).
        if (!s.collected) throw new EscrowError('unknown', 'the chain read is behind: the payment is not there yet')
        if (s.capturable !== pi.maxAmount || s.refundable !== 0n) return { error: "The payment didn't go through." }
      } catch (cause) {
        // It landed: whatever failed after that, the booking waits for the chain to show it.
        const landed = await landedPayment(b)
        const error = landed ? new EscrowError('timeout', 'authorize landed; the chain does not show it yet', landed.hash, landed.nonce) : cause
        // Kept with its nonce: the founder's next try waits on that tx, never a second authorize.
        await keepAfterFailure(tx, b, error, { effect: 'authorize', to: null, kind: 'authorized', patch: {}, data: {} }, progress, false, 0, now)
        failure = { bookingId: b.id, effect: 'authorize', error, progress }
        if (isLockTimeout(error)) return { error: BUSY }
        return { error: inFlight(error) ? STILL_CONFIRMING : EFFECT_ERROR }
      }

      const r = apply({ ...b, payer: expected.payer }, 'authorized', now, { authTx: authTx ?? undefined })
      if ('error' in r) return r
      await persist(tx, b, r.state, { ...r.patch, payer: expected.payer }, 'authorized', now, { by: founderXId, authTx })
      return null
    })) as { error: string } | null
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
    throw e
  }
  if (failure) await recordFailure(failure, now)
  if (refused) return refused
  return (await getBooking(code))!
}

// ---- a post link waiting for its check (X unreachable, the spend cap, or no X credentials) ----

const CANT = "This booking can't do that now."

/**
 * The creator pasted a link we could not check now. Kept on the booking (post_submitted_url and _at) until
 * the sweep checks it (post-check.ts verifySubmitted). Only for the booking's creator, while funded
 * and before the due date: a submission made in time holds the missed clock (machine.ts nextOnClock).
 */
export async function submitPost(code: string, who: { xUserId: string }, url: string, now: Date = clockNow()): Promise<Booking | { error: string }> {
  try {
    const out = await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      const b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      if (!(await hasRole(tx, b, who.xUserId, 'creator'))) return { error: "You can't do that on this booking." }
      if (b.format === 'call' || b.state !== 'funded' || !b.dueAt || now.getTime() >= b.dueAt.getTime()) return { error: CANT }
      await tx`update bookings set ${tx(toColumns(tx, { postSubmittedUrl: url, postSubmittedAt: now, postRejectReason: null }))}, updated_at = now() where id = ${b.id}`
      await writeEvent(tx, b.id, 'post_submitted', now, { url, by: who.xUserId })
      return null
    })
    if (out) return out
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
    throw e
  }
  return (await getBooking(code))!
}

/**
 * A waiting post link that X definitely refused after the due date gets this long from the refusal, once per
 * booking, and never past the due date before the grace + this.
 */
export const REJECTED_GRACE_MS = 24 * 3600_000

/**
 * The sweep checked a waiting post link and X definitely refused it: the submission is cleared, the reason
 * kept for the creator, and the due clock runs again. If the due date has passed and the grace is unused, the
 * creator gets 24h from now, capped at the due date + 24h (due_before_grace keeps the date it moved from).
 * A second rejection gets no grace. False when nothing was waiting, the waiting link is no longer `checkedUrl`, or
 * the row is busy.
 */
export async function rejectSubmission(code: string, reason: string, now: Date, checkedUrl: string): Promise<boolean> {
  try {
    return await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      const b = await lockRow(tx, code)
      // Only the link that was checked: the creator may have pasted a new one meanwhile.
      if (!b || b.state !== 'funded' || !b.postSubmittedUrl || b.postSubmittedUrl !== checkedUrl || !b.dueAt) return false
      // A grace is granted (and recorded) only when it gives the creator time: the new due date is ahead.
      const graceDue = new Date(Math.min(now.getTime(), b.dueAt.getTime()) + REJECTED_GRACE_MS)
      const grace = now.getTime() >= b.dueAt.getTime() && b.dueBeforeGrace === null && graceDue.getTime() > now.getTime()
      const patch: Patch = { postSubmittedUrl: null, postSubmittedAt: null, postRejectReason: reason }
      if (grace) {
        patch.dueAt = graceDue
        patch.dueBeforeGrace = b.dueAt
      }
      await tx`update bookings set ${tx(toColumns(tx, patch))}, updated_at = now() where id = ${b.id}`
      await writeEvent(tx, b.id, 'post_rejected', now, { url: b.postSubmittedUrl, reason, dueAt: (patch.dueAt ?? b.dueAt).toISOString(), grace })
      return true
    })
  } catch (e) {
    if (isLockTimeout(e)) return false
    throw e
  }
}

/**
 * The sweep checked a waiting post link with X and it passed (post-check.ts verifySubmitted): the booking goes
 * live with the post's data, even past the hold (machine.ts confirmSubmitted), never through the clocks
 * first. No role check: the sweep acts for the creator, on the link the creator submitted, and only while that
 * link (`checkedUrl`) is still the one waiting.
 */
export async function confirmSubmission(code: string, input: EventInput, now: Date, checkedUrl: string): Promise<Booking | { error: string }> {
  if (!(await getBooking(code))) return { error: NOT_FOUND }
  const failures: Failure[] = []
  let refused: { error: string } | null
  try {
    refused = (await begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      let b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      const res = await resolvePending(tx, b, now)
      if (res.status === 'pending') return { error: CONFIRMING }
      if (res.status === 'blocked') return { error: NEEDS_CHECK }
      if (res.failure) failures.push(res.failure)
      if (res.status === 'resolved') b = (await lockRow(tx, code))!
      if (b.pendingTx) return { error: EFFECT_ERROR }
      // Only the link that was checked: the creator may have pasted a new one meanwhile.
      if (b.postSubmittedUrl !== checkedUrl) return { error: CANT }
      const r = confirmSubmitted(b, now, input)
      if ('error' in r) return r
      const m = await transition(tx, b, r.state, r.effect, r.patch, 'live', now, { by: 'sweep' })
      if (m.failure) failures.push(m.failure)
      return m.moved ? null : { error: EFFECT_ERROR }
    })) as { error: string } | null
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
    if (isPostReused(e)) return { error: POST_USED }
    throw e
  }
  for (const f of failures) await recordFailure(f, now)
  if (refused) return refused
  return (await getBooking(code))!
}

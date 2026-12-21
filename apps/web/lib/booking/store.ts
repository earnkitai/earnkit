import { getAddress, isAddressEqual, type Address, type Hex } from 'viem'
import type { Sql, TransactionSql } from 'postgres'
import { sql } from '../db'
import { now as clockNow } from '../clock'
import { chainConfig, currentChainId } from '../chain/config'
import { getEscrow, type EscrowCall } from '../chain/escrow'
import { IN_FLIGHT, landedWithIntent, resolveOperatorTx, sendOperatorTx, txsToResolve, type TxIntent } from '../chain/outbox'
import { operatorSql } from '../db'
import { EscrowError } from '../chain/errors'
import { buildPaymentInfo, MAX_FEE_BPS, MIN_FEE_BPS, usdcUnits, type PaymentInfo } from '../chain/payment-info'
import {
  apply,
  changeApprovalError,
  confirmSubmitted,
  feeCents,
  FINAL_STATES,
  needsReauth,
  nextOnClock,
  PAID_OUT,
  pastCaptureLimit,
  paymentWindowOk,
  transitionPatch,
  type Booking,
  type BookingChange,
  type BookingState,
  type Effect,
  type Event,
  type EventInput,
  type Format,
  type Patch,
  type PendingTx,
  type Reauth,
} from './machine'
import { newSalt } from './code'
import { alertOwner, notify, type NotifyKind } from '../notify'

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
 */

type Tx = TransactionSql
type Db = Tx | Sql
type Row = Record<string, any>

const EFFECT_ERROR = "The payment didn't go through. Try again in a minute."
const NEEDS_CHECK = 'This payment is waiting on a manual check. Nothing can change until then.'
const CONFIRMING = 'A payment is still confirming. Try again in a moment.'
const BUSY = 'Busy. Try again in a moment.'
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

type StoredReauth = Omit<Reauth, 'paymentInfo'> & { paymentInfo: StoredPaymentInfo }
function loadReauth(v: StoredReauth | null): Reauth | null {
  return v ? { ...v, paymentInfo: loadPaymentInfo(v.paymentInfo)! } : null
}
function storeReauth(r: Reauth): StoredReauth {
  return { ...r, paymentInfo: storePaymentInfo(r.paymentInfo) }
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
    goCode: r.go_code,
    priceCents: r.price_cents,
    feeCents: r.fee_cents,
    totalCents: r.total_cents,
    feeWaived: r.fee_waived === true,
    state: r.state as BookingState,
    fundedAt: r.funded_at,
    replyBy: r.reply_by,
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
    salt: r.salt,
    authTx: r.auth_tx as Hex | null,
    captureTx: r.capture_tx as Hex | null,
    voidTx: r.void_tx as Hex | null,
    pendingTx: (r.pending_tx ?? null) as PendingTx | null,
    pendingNonce: num(r.pending_nonce),
    reauth: loadReauth(r.reauth ?? null),
    stalePaymentInfo: loadPaymentInfo(r.stale_payment_info ?? null),
    change: r.change as BookingChange | null,
    changeUsed: r.change_used,
    declineReason: r.decline_reason,
    flagNote: r.flag_note,
    impressions: num(r.impressions),
    impressionsD7: num(r.impressions_d7),
    clicks: num(r.clicks),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

const COLUMN: Record<keyof Patch, string> = {
  format: 'format',
  brief: 'brief',
  link: 'link',
  goCode: 'go_code',
  priceCents: 'price_cents',
  feeCents: 'fee_cents',
  totalCents: 'total_cents',
  feeWaived: 'fee_waived',
  state: 'state',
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
  reauth: 'reauth',
  stalePaymentInfo: 'stale_payment_info',
  change: 'change',
  changeUsed: 'change_used',
  declineReason: 'decline_reason',
  flagNote: 'flag_note',
  impressions: 'impressions',
  impressionsD7: 'impressions_d7',
  clicks: 'clicks',
}

function toColumns(db: Db, patch: Patch): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch) as [keyof Patch, unknown][]) {
    if (v === undefined) continue
    const col = COLUMN[k]
    if (k === 'paymentInfo' || k === 'stalePaymentInfo') out[col] = v === null ? null : db.json(storePaymentInfo(v as PaymentInfo) as never)
    else if (k === 'reauth') out[col] = v === null ? null : db.json(storeReauth(v as Reauth) as never)
    else if (k === 'change' || k === 'pendingTx') out[col] = v === null ? null : db.json(v as never)
    else out[col] = v
  }
  return out
}


async function writeEvent(db: Db, bookingId: number, kind: string, at: Date, data: Record<string, unknown>) {
  await db`insert into booking_events (booking_id, kind, at, data) values (${bookingId}, ${kind}, ${at}, ${db.json(data as never)})`
  // Task 9: a booking that reaches needs_owner alerts the owner once the transaction commits.
  if (kind === 'needs_owner') txLogs.get(db)?.alerts.add(bookingId)
}

async function lockRow(tx: Tx, code: string): Promise<Booking | null> {
  const [r] = await tx`select * from bookings where chain_id = ${currentChainId()} and code = ${code} for update`
  return r ? toBooking(r) : null
}

async function persist(tx: Tx, b: Booking, to: BookingState, patch: Patch, kind: string, now: Date, data: Record<string, unknown>) {
  const cols = toColumns(tx, { ...patch, state: to })
  await tx`update bookings set ${tx(cols)}, updated_at = now() where id = ${b.id}`
  await writeEvent(tx, b.id, kind, now, { from: b.state, to, ...data })
  const log = txLogs.get(tx)
  if (log && to !== b.state) {
    log.moved++
    const k = noticeKind(kind, b.state, to)
    if (k) log.notices.push([k, { ...b, ...patch, state: to }])
  }
}

// ---- after commit: notifications and the moved count (Task 6) ----

/** What one transaction moved, and the notifications to send once it commits. */
type TxLog = { moved: number; notices: [NotifyKind, Booking][]; alerts: Set<number> }
const txLogs = new WeakMap<object, TxLog>()

/**
 * The notification a persisted transition sends (null: none). Expired, missed and cancelled by the clock
 * (including a waiting post link that ran out) are `expired` (Task 9, M-6): the founder's money is back.
 * An owner's refund is `refunded`; abandoned moved no money.
 */
export function noticeKind(kind: string, from: BookingState, to: BookingState): NotifyKind | null {
  if (from === to) return null
  switch (kind) {
    case 'authorized':
      return 'booked'
    case 'accept':
      return 'accepted'
    case 'change':
      return 'change'
    case 'approve_change':
    case 'cancel_change':
    case 'reauthorized':
      return 'change_answered'
    case 'decline':
      return 'declined'
    case 'live':
      return 'live'
    case 'flag':
      return 'flagged_owner'
  }
  if (to === 'released') return 'released'
  if (kind === 'clock' && (to === 'expired' || to === 'missed' || to === 'cancelled')) return 'expired'
  if (to === 'refunded' || to === 'expired' || to === 'missed' || to === 'cancelled') return 'refunded'
  return null
}

/**
 * sql.begin with a TxLog: persist records each state move on it, and its notifications are sent only once
 * the transaction has committed (a rollback sends nothing). notify never throws, so a notification never
 * blocks or undoes a transition.
 */
async function begin<T>(fn: (tx: Tx) => Promise<T>, log: TxLog = { moved: 0, notices: [], alerts: new Set() }): Promise<T> {
  let r: T
  try {
    r = (await sql.begin((tx) => {
      txLogs.set(tx, log)
      return fn(tx)
    })) as T
  } catch (e) {
    log.moved = 0
    log.notices = []
    log.alerts.clear()
    throw e
  }
  for (const [k, b] of log.notices) await notify(k, b)
  for (const id of log.alerts) await alertOwner(id)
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

const DATE_KEYS = ['fundedAt', 'replyBy', 'dueAt', 'acceptedAt', 'liveAt', 'flagBy', 'releasedAt', 'closedAt', 'postedAt', 'postSubmittedAt', 'dueBeforeGrace'] as const

/** Patches kept in pending_tx never carry a PaymentInfo (bigints): only transitions without one wait on a tx. */
function storePatch(p: Patch): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(p)) {
    if ((k === 'paymentInfo' || k === 'stalePaymentInfo' || k === 'reauth') && v !== null) throw new Error(`storePatch: ${k} can't wait on a tx`)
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
type RunEffect = Effect | 'void_rest' | 'void_stale'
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
  if (effect === 'void_stale') return voidStale(b, now, progress, intent)
  const escrow = getEscrow()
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
    const known = b.captureTx ?? (await landedCapture(b.id, b.salt))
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

/**
 * void_stale: voids stale_payment_info, an authorization this booking will never capture (the one a higher
 * price replaced). Nothing of it is ever captured (capture only uses payment_info), so refundable > 0 is
 * refused like any void. Clears the column once nothing is capturable.
 */
async function voidStale(b: Booking, now: Date, progress: Record<string, unknown>, intent: TxIntent): Promise<EffectResult> {
  const pi = b.stalePaymentInfo
  const data: Record<string, unknown> = { effect: 'void_stale' }
  if (!pi) return { patch: {}, data: { ...data, voidSkipped: true } }
  const s = await getEscrow().state(pi)
  if (s.refundable > 0n) throw new EscrowError('already_captured', 'the replaced payment shows a capture')
  if (s.capturable === 0n) return { patch: { stalePaymentInfo: null }, data: { ...data, voidSkipped: true, staleSalt: pi.salt.toString() } }
  progress.op = 'void'
  const hash = await write(b.id, { op: 'void', pi }, now, intent)
  return { patch: { stalePaymentInfo: null }, data: { ...data, staleVoidTx: hash, staleSalt: pi.salt.toString() } }
}

type Failure = { bookingId: number; effect: RunEffect | 'authorize' | 'reauthorize'; error: unknown; progress: Record<string, unknown> }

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
  // stale_payment_info itself marks the work left; settle retries it (sweepStale counts the tries).
  if (base.effect === 'void_stale') return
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
  // Leaving change_requested without taking the re-authorization: if it was ever authorized it must be voided.
  const leaving = b.state === 'change_requested' && to !== 'change_requested' && b.reauth !== null && !b.stalePaymentInfo
  const extra: Patch = leaving ? { reauth: null, stalePaymentInfo: b.reauth!.paymentInfo } : {}
  await persist(tx, b, to, { ...patch, ...fx.patch, ...extra, pendingTx: null, pendingNonce: null }, kind, now, { ...data, ...fx.data })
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
    // A re-authorization completes from chain state: swapped if it is held, nothing if not.
    if (p?.effect === 'reauthorize') {
      const c = await completeReauth(tx, { ...bb, pendingTx: null, pendingNonce: null }, now, null, by)
      return { status: 'resolved', failure: c.failure ?? undefined }
    }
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
    if (row.status === 'needs_owner') {
      const [seen] = await tx`select 1 from booking_events where booking_id = ${b.id} and kind = 'needs_owner' and data->>'nonce' = ${String(row.nonce)}`
      if (!seen) await writeEvent(tx, b.id, 'needs_owner', now, { ...info, note: row.note })
      return { status: 'blocked' }
    }
    touched = true
    if (row.status === 'landed') {
      const col = TX_COLUMN[row.op]
      const patch: Patch = {}
      // Only a write on the booking's own payment fills its column (not a re-authorization or a stale void).
      const own = String(row.call.args[0].salt) === b.salt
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
    const attempts = (p.attempts ?? 0) + (row.status === 'reverted' ? 1 : 0)
    if (attempts > MAX_RETRIES) {
      await writeEvent(tx, b.id, 'needs_owner', now, { effect: p.effect, to: p.to, kind: p.kind, attempts: p.attempts ?? 0 })
      return { status: 'resolved' }
    }
    return rerun(b, row.status, attempts)
  }
  const rec = await reconcileLanded(tx, b.code, now)
  if (rec) return rec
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
    if (it.effect === 'authorize' && b.state === 'pending' && salt === b.salt) {
      const f = await fundLanded(tx, b, now, 'reconciled')
      if (f === 'unreadable') return { status: 'pending' }
      if (f === 'funded') return { status: 'resolved' }
      continue
    }
    if (it.effect === 'reauthorize' && b.reauth && !b.stalePaymentInfo && salt === b.reauth.paymentInfo.salt.toString()) {
      const c = await completeReauth(tx, b, now, row.landedHash, 'reconciled')
      return { status: 'resolved', failure: c.failure ?? undefined }
    }
  }
  return null
}

/**
 * M1: our authorize for this booking landed after the founder's wait. Under the row lock, a pending booking is
 * funded when the chain shows the payment collected with capturable = maxAmount and nothing captured (the
 * same check authorizeAndFund makes). The PaymentInfo was checked field by field before the authorize was
 * sent. Anything else leaves it pending (its abandon clock voids whatever is held). 'unreadable': the chain
 * could not be read, so nothing else should move now.
 */
async function fundLanded(tx: Tx, b: Booking, now: Date, by: string): Promise<'funded' | 'no' | 'unreadable'> {
  const pi = b.paymentInfo
  if (b.state !== 'pending' || !pi || !b.payer) return 'no'
  let s
  try {
    s = await getEscrow().state(pi)
  } catch {
    return 'unreadable'
  }
  if (!s.collected || s.capturable !== pi.maxAmount || s.refundable !== 0n) return 'no'
  const authTx = b.authTx ?? (await landedAuthorize(b.id, b.salt))
  const a = apply(b, 'authorized', now, { authTx: authTx ?? undefined })
  if ('error' in a) return 'no'
  await persist(tx, b, a.state, { ...a.patch, pendingTx: null, pendingNonce: null }, 'authorized', now, { by, authTx })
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

// ---- re-authorization (a higher approved price) ----

const STALE_TRIES = MAX_RETRIES

/**
 * Voids stale_payment_info now, under the row lock. A write in flight waits on its nonce like any other;
 * any other failure is counted (void_stale_failed) and left for the next settle, at most STALE_TRIES times,
 * then needs_owner (the admin page offers it again with force). Never changes the booking's state.
 */
async function sweepStale(tx: Tx, b: Booking, now: Date, force = false): Promise<Failure | null> {
  if (!b.stalePaymentInfo || b.pendingTx) return null
  const [{ n }] = await tx`select count(*)::int as n from booking_events where booking_id = ${b.id} and kind = 'void_stale_failed'`
  if (!force && n >= STALE_TRIES) return null
  const progress: Record<string, unknown> = {}
  try {
    const fx = await voidStale(b, now, progress, { effect: 'void_stale', to: b.state, kind: 'stale_voided', patch: {}, data: {} })
    await tx`update bookings set ${tx(toColumns(tx, fx.patch))}, updated_at = now() where id = ${b.id}`
    await writeEvent(tx, b.id, 'stale_voided', now, fx.data)
    return null
  } catch (error) {
    const sent = inFlight(error)
    if (sent) await setPending(tx, b.id, { op: 'void', effect: 'void_stale', to: b.state, kind: 'stale_voided', patch: {}, data: {}, attempts: 0, since: now.toISOString() }, sent.nonce)
    else if (!isLockTimeout(error)) {
      await writeEvent(tx, b.id, 'void_stale_failed', now, { code: error instanceof EscrowError ? error.code : 'unknown', attempt: n + 1 })
      if (n + 1 >= STALE_TRIES) await writeEvent(tx, b.id, 'needs_owner', now, { effect: 'void_stale', attempts: n + 1 })
    }
    return { bookingId: b.id, effect: 'void_stale', error, progress }
  }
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

type Completed = { error: string | null; failure: Failure | null }

/**
 * Completes a re-authorization from chain state, under the row lock. Not held: nothing happens. Held in
 * full: the booking swaps to the new payment (price, fee, total, PaymentInfo, salt, auth tx) and moves to
 * funded in one update; the old PaymentInfo becomes stale and is voided right after. Capture only ever
 * uses payment_info, so the two can never both be captured. Held, but the booking can't take it any more
 * (a clock overtook it): the new one becomes stale instead and the old one stays.
 */
async function completeReauth(tx: Tx, b: Booking, now: Date, authTx: Hex | null, by: string): Promise<Completed> {
  const r = b.reauth
  if (!r) return { error: null, failure: null }
  const s = await getEscrow().state(r.paymentInfo)
  if (!s.collected) return { error: "The payment didn't go through.", failure: null }
  const hash = authTx ?? (await landedAuthorize(b.id, r.paymentInfo.salt.toString()))
  if (b.stalePaymentInfo) {
    // Never: one change per booking, so one replaced payment at most. Hold everything for the owner.
    await writeEvent(tx, b.id, 'needs_owner', now, { effect: 'reauthorize', why: 'stale_slot_used' })
    return { error: NEEDS_CHECK, failure: null }
  }
  const full = s.capturable === r.paymentInfo.maxAmount && s.refundable === 0n
  const a = full ? apply(b, 'reauthorized', now, { authTx: hash ?? undefined }) : { error: MISMATCH }
  if ('error' in a) {
    const patch: Patch = { reauth: null, stalePaymentInfo: r.paymentInfo }
    await persist(tx, b, b.state, patch, 'reauth_dropped', now, { by, reason: a.error, salt: r.paymentInfo.salt.toString() })
    const failure = await sweepStale(tx, { ...b, ...patch }, now)
    return { error: a.error, failure }
  }
  const patch: Patch = { ...a.patch, stalePaymentInfo: b.paymentInfo }
  await persist(tx, b, a.state, patch, 'reauthorized', now, { by, authTx: hash, oldSalt: b.salt, salt: r.paymentInfo.salt.toString() })
  const failure = await sweepStale(tx, { ...b, ...patch, state: a.state, pendingTx: null, pendingNonce: null }, now)
  return { error: null, failure }
}

// ---- public ----

export async function getBooking(code: string): Promise<Booking | null> {
  const [r] = await sql`select * from bookings where chain_id = ${currentChainId()} and code = ${code}`
  return r ? toBooking(r) : null
}

export type NewBooking = {
  code: string
  creatorId: number
  founderId: number
  format: Format
  brief: string
  link: string | null
  goCode: string | null
  /** From the DB price, never the client. Fee and total are derived here. */
  priceCents: number
  /** newSalt().toString() */
  salt: string
  /** The PaymentInfo the founder will sign (buildPaymentInfo). authorizeAndFund only accepts this one. */
  paymentInfo?: PaymentInfo | null
  /** The founder's first booking: no fee (createBooking decides; the PaymentInfo must allow none). */
  feeWaived?: boolean
  payer?: Address | null
  now?: Date
}

/** Inserts a `pending` booking and its `created` event. */
export async function insertBooking(n: NewBooking): Promise<Booking> {
  const now = n.now ?? clockNow()
  const waived = n.feeWaived === true
  const fee = feeCents(n.priceCents, waived)
  return sql.begin(async (tx) => {
    const [r] = await tx`
      insert into bookings (chain_id, code, creator_id, founder_id, format, brief, link, go_code, price_cents, fee_cents, total_cents,
        fee_waived, state, salt, payment_info, payer, created_at, updated_at)
      values (${currentChainId()}, ${n.code}, ${n.creatorId}, ${n.founderId}, ${n.format}, ${n.brief}, ${n.link}, ${n.goCode}, ${n.priceCents}, ${fee},
        ${n.priceCents + fee}, ${waived}, 'pending', ${n.salt}, ${n.paymentInfo ? tx.json(storePaymentInfo(n.paymentInfo) as never) : null},
        ${n.payer ?? null}, ${now}, ${now})
      returning *`
    const b = toBooking(r)
    await writeEvent(tx, b.id, 'created', now, { to: 'pending' })
    return b
  }) as Promise<Booking>
}

export type SettleOptions = {
  /**
   * Let a waiting post link's hold (due + 72h) run out into missed. Only the daily sweep sets this, and only
   * after it checked the link with X (sweep.ts), so the hold's expiry never voids a post X would confirm. A
   * page view leaves the booking accepted until then.
   */
  expireSubmissions?: boolean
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
  const log: TxLog = { moved: 0, notices: [], alerts: new Set() }
  try {
    await settleLocked(code, now, failures, opts, log)
  } catch (e) {
    // An outbox lock held past 5s: nothing was signed (or it is recorded); the row is read as it stands.
    if (!isLockTimeout(e)) throw e
  }
  for (const f of failures) await recordFailure(f, now)
  const b = await getBooking(code)
  if (!b) throw new Error(`booking not found: ${code}`)
  return { booking: b, moved: log.moved }
}

/** settle's transaction: resolve, sweep a stale payment, then the clocks. */
async function settleLocked(code: string, now: Date, failures: Failure[], opts: SettleOptions, log: TxLog): Promise<void> {
  await begin(async (tx) => {
    const [r] = await tx`select * from bookings where chain_id = ${currentChainId()} and code = ${code} for update skip locked`
    if (!r) return // unknown, or busy: read below
    let b = toBooking(r)
    const res = await resolvePending(tx, b, now)
    if (res.status === 'pending' || res.status === 'blocked') return
    if (res.failure) failures.push(res.failure)
    if (res.status === 'resolved') b = (await lockRow(tx, code))!
    // A replaced authorization still held: void it (counted; never blocks the booking).
    if (b.stalePaymentInfo && !b.pendingTx) {
      const f = await sweepStale(tx, b, now)
      if (f) failures.push(f)
      b = (await lockRow(tx, code))!
    }
    for (let i = 0; i < MAX_CLOCK_STEPS; i++) {
      if (i > 0) {
        const again = await lockRow(tx, code)
        if (!again) return
        b = again
      }
      // Something still in flight or queued for retry: clocks wait. A definite failure was cleared, so they run.
      if (b.pendingTx) return
      const step = nextOnClock(b, now)
      if (!step) return
      if (step.error) {
        const [seen] = await tx`select 1 from booking_events where booking_id = ${b.id} and kind = ${step.error}`
        if (!seen) await writeEvent(tx, b.id, step.error, now, { state: b.state })
        return
      }
      if (step.state === 'missed' && b.postSubmittedUrl) {
        // The waiting link held the clock as long as it may (due + 72h). Only the sweep, after checking the
        // link with X, lets it expire: recorded, then missed as usual.
        if (!opts.expireSubmissions) return
        const [seen] = await tx`select 1 from booking_events where booking_id = ${b.id} and kind = 'submission_expired'`
        if (!seen) await writeEvent(tx, b.id, 'submission_expired', now, { url: b.postSubmittedUrl, submittedAt: b.postSubmittedAt?.toISOString() ?? null })
      }
      const m = await transition(tx, b, step.state, step.effect, transitionPatch(step.state, now), 'clock', now, {})
      if (m.failure) failures.push(m.failure)
      if (!m.moved) return
    }
  }, log)
}

type Role = 'creator' | 'founder' | 'owner'
const ROLE: Record<Event, Role> = {
  authorized: 'founder',
  reauthorized: 'founder',
  accept: 'creator',
  change: 'creator',
  decline: 'creator',
  live: 'creator',
  approve_change: 'founder',
  cancel_change: 'founder',
  flag: 'founder',
  release: 'owner',
  refund: 'owner',
}

export function ownerXIds(): string[] {
  return (process.env.KIT_OWNER_X_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

async function hasRole(tx: Tx, b: Booking, xUserId: string, need: Role): Promise<boolean> {
  if (need === 'owner') return ownerXIds().includes(xUserId)
  const [r] = await tx`select id from creators where x_user_id = ${xUserId}`
  if (!r) return false
  return Number(r.id) === (need === 'creator' ? b.creatorId : b.founderId)
}

/**
 * One person's action on a booking. Settles first, then under the row lock (5s at most): checks the role,
 * resolves a timed-out write, applies the event, runs its effect and persists. `authorized` is not an
 * action: only authorizeAndFund moves a booking to funded.
 */
export async function act(
  code: string,
  who: { xUserId: string },
  event: Event,
  input: EventInput = {},
  now: Date = clockNow(),
): Promise<Booking | { error: string }> {
  if (event === 'authorized' || event === 'reauthorized') return { error: "This booking can't do that now." }
  if (!(await getBooking(code))) return { error: NOT_FOUND }
  await settle(code, now)
  const failures: Failure[] = []
  let refused: { error: string } | null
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
      const r = apply(b, event, now, input)
      if ('error' in r) return r
      const m = await transition(tx, b, r.state, r.effect, r.patch, event, now, { by: who.xUserId })
      if (m.failure) failures.push(m.failure)
      if (!m.moved) {
        const e = m.failure?.error
        if (e instanceof EscrowError && e.code === 'already_captured') return { error: PAID_OUT }
        if (isLockTimeout(e)) return { error: BUSY }
        return { error: inFlight(e) ? CONFIRMING : EFFECT_ERROR }
      }
      return null
    })) as { error: string } | null
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
    // Another booking went live with this post first; the transaction rolled back, so nothing moved.
    if (event === 'live' && isPostReused(e)) return { error: POST_USED }
    throw e
  }
  for (const f of failures) await recordFailure(f, now)
  if (refused) return refused
  return (await getBooking(code))!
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

export const FREE_USED = 'Your free first booking is already used. Book again.'

/**
 * True when another booking of this founder used the free first booking: it reached funded, or it is a waived
 * booking whose authorize may still land (pending_tx set, or an outbox row still signed, sent or waiting on
 * the owner). `except`: the booking asking. Only the running chain counts: a Sepolia booking never uses the
 * mainnet free booking.
 */
export async function freeFirstUsed(db: Db, founderId: number, except: number | null = null): Promise<boolean> {
  const chainId = currentChainId()
  const [used] = await db`
    select 1 from bookings b
    where b.chain_id = ${chainId} and b.founder_id = ${founderId} and b.id <> ${except ?? -1}
      and (b.funded_at is not null or (b.fee_waived and (b.pending_tx is not null or exists (
        select 1 from operator_txs o where o.chain_id = ${chainId} and o.booking_id = b.id and o.status in ('signed', 'sent', 'needs_owner')))))
    limit 1`
  return !!used
}

/**
 * The PaymentInfo this booking accepts, rebuilt from the server's own values: operator, payer, receiver =
 * the creator's payout address, USDC, maxAmount = the total, fee bps 0..1000 (0..0 when the fee is
 * waived), fee receiver and salt. Expiries are taken from `pi` (paymentWindowOk checks them). Null when
 * the creator has no payout address.
 */
async function expectedPaymentInfo(tx: Tx, b: Booking, pi: PaymentInfo, payer: Address, totalCents: number, salt: bigint): Promise<PaymentInfo | null> {
  const [c] = await tx`select payout_address from creators where id = ${b.creatorId}`
  if (!c?.payout_address) return null
  const cfg = chainConfig()
  return {
    operator: cfg.operator,
    payer: getAddress(payer),
    receiver: getAddress(c.payout_address),
    token: cfg.usdc,
    maxAmount: usdcUnits(totalCents),
    preApprovalExpiry: pi.preApprovalExpiry,
    authorizationExpiry: pi.authorizationExpiry,
    refundExpiry: pi.refundExpiry,
    minFeeBps: MIN_FEE_BPS,
    maxFeeBps: b.feeWaived ? 0 : MAX_FEE_BPS,
    feeReceiver: cfg.feeReceiver,
    salt,
  }
}

/**
 * The only path to `funded` (Task 3 calls it with the founder's signature). Under the row lock:
 * 1. the booking is pending and the founder is this booking's founder;
 * 2. the stored PaymentInfo equals one rebuilt here (operator, receiver = creator payout address, USDC,
 *    maxAmount = total, fee bps 0..1000, fee receiver, salt), its expiries follow policy (paymentWindowOk),
 *    and the payer matches;
 * 3. authorize through the outbox, unless the chain already shows it collected (a retry);
 * 4. the chain shows collected with capturable = maxAmount and nothing captured;
 * 5. persist funded. auth_tx is only ever our own authorize hash.
 * A booking already funded for this founder is returned as is (double submit).
 */
export async function authorizeAndFund(
  code: string,
  founderXId: string,
  signature: Hex,
  payer: Address,
  now: Date = clockNow(),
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
      if (res.status === 'pending') return { error: CONFIRMING }
      if (res.status === 'blocked') return { error: NEEDS_CHECK }
      if (res.status === 'resolved') b = (await lockRow(tx, code))!
      if (b.pendingTx) return { error: EFFECT_ERROR }
      if (b.state !== 'pending') {
        if (b.state === 'abandoned') return { error: 'This booking timed out. Book again.' }
        return b.fundedAt ? null : { error: "This booking can't take a payment now." }
      }

      const pi = b.paymentInfo
      const expected = pi ? await expectedPaymentInfo(tx, b, pi, payer, b.totalCents, BigInt(b.salt)) : null
      if (!pi || !expected || !samePaymentInfo(pi, expected) || !paymentWindowOk(pi, b.createdAt, now) || (b.payer && !isAddressEqual(b.payer, payer)))
        return { error: MISMATCH }
      if (b.feeWaived) {
        // The free first booking is the founder's first to reach funded: one at a time per founder.
        await tx`select pg_advisory_xact_lock(hashtext('kit.free_first'), ${b.founderId}::int)`
        if (await freeFirstUsed(tx, b.founderId, b.id)) return { error: FREE_USED }
      }

      const escrow = getEscrow()
      let authTx: Hex | null = b.authTx
      const progress: Record<string, unknown> = { op: 'authorize' }
      try {
        let s = await escrow.state(pi)
        if (!s.collected) {
          if (now.getTime() >= pi.preApprovalExpiry * 1000) return { error: 'This payment window closed. Book again.' }
          authTx = await write(b.id, { op: 'authorize', pi, signature }, now, { effect: 'authorize', to: null, kind: 'authorized', patch: {}, data: {} })
          s = await escrow.state(pi)
        }
        if (!s.collected || s.capturable !== pi.maxAmount || s.refundable !== 0n) return { error: "The payment didn't go through." }
      } catch (error) {
        // Kept with its nonce: the founder's next try waits on that tx, never a second authorize.
        await keepAfterFailure(tx, b, error, { effect: 'authorize', to: null, kind: 'authorized', patch: {}, data: {} }, progress, false, 0, now)
        failure = { bookingId: b.id, effect: 'authorize', error, progress }
        if (isLockTimeout(error)) return { error: BUSY }
        return { error: inFlight(error) ? CONFIRMING : EFFECT_ERROR }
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

/**
 * A higher approved price, step 1 (Task 5). Under the row lock, for the booking's founder only: the change
 * must still be approvable and ask for a higher total. Builds the new PaymentInfo (new salt, maxAmount = the
 * new total, same payer and receiver, fee bps as the booking's) and stores it as `reauth`. The booking
 * stays change_requested and its old authorization stays as it is.
 * - A stored reauth that is still signable is returned as is (the same typed data).
 * - A stored reauth the chain shows held is completed now (a lost response): the booking moves to funded.
 * - Otherwise its window has closed (nobody can authorize it any more: only our operator can) and a new
 *   one replaces it.
 */
export async function startReauth(
  code: string,
  founderXId: string,
  now: Date = clockNow(),
): Promise<{ reauth: Reauth } | { funded: Booking } | { error: string }> {
  if (!(await getBooking(code))) return { error: NOT_FOUND }
  await settle(code, now)
  const failures: Failure[] = []
  let out: { reauth: Reauth } | { funded: true } | { error: string }
  try {
    out = (await begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      let b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      if (!(await hasRole(tx, b, founderXId, 'founder'))) return { error: "You can't do that on this booking." }
      const res = await resolvePending(tx, b, now)
      if (res.status === 'pending') return { error: CONFIRMING }
      if (res.status === 'blocked') return { error: NEEDS_CHECK }
      if (res.failure) failures.push(res.failure)
      if (res.status === 'resolved') b = (await lockRow(tx, code))!
      if (b.pendingTx) return { error: EFFECT_ERROR }
      const no = changeApprovalError(b, now)
      if (no) return { error: no }
      const c = b.change!
      if (!needsReauth(b) || c.priceCents === null || c.feeCents === null || c.totalCents === null) return { error: "This change doesn't need a new payment." }
      if (!b.payer || !b.paymentInfo) return { error: MISMATCH }

      if (b.reauth) {
        let held: boolean
        try {
          held = (await getEscrow().state(b.reauth.paymentInfo)).collected
        } catch (error) {
          failures.push({ bookingId: b.id, effect: 'reauthorize', error, progress: {} })
          return { error: EFFECT_ERROR }
        }
        if (held) {
          const done = await completeReauth(tx, b, now, null, founderXId)
          if (done.failure) failures.push(done.failure)
          return done.error ? { error: done.error } : { funded: true as const }
        }
        if (now.getTime() < b.reauth.paymentInfo.preApprovalExpiry * 1000 - 5 * 60_000) return { reauth: b.reauth }
      }

      const [cr] = await tx`select payout_address from creators where id = ${b.creatorId}`
      if (!cr?.payout_address) return { error: "They can't take bookings yet." }
      const pi = buildPaymentInfo({
        payer: b.payer,
        receiver: getAddress(cr.payout_address),
        totalCents: c.totalCents,
        salt: newSalt(),
        now,
        maxFeeBps: b.feeWaived ? 0 : MAX_FEE_BPS,
      })
      const reauth: Reauth = { paymentInfo: pi, createdAt: now.toISOString(), priceCents: c.priceCents, feeCents: c.feeCents, totalCents: c.totalCents }
      await tx`update bookings set ${tx(toColumns(tx, { reauth }))}, updated_at = now() where id = ${b.id}`
      await writeEvent(tx, b.id, 'reauth_started', now, { by: founderXId, totalCents: c.totalCents, salt: pi.salt.toString() })
      return { reauth }
    })) as typeof out
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
    throw e
  }
  for (const f of failures) await recordFailure(f, now)
  if ('funded' in out) return { funded: (await getBooking(code))! }
  return out
}

/**
 * A higher approved price, step 2: the founder's signature for the stored reauth. Same checks as
 * authorizeAndFund, against the reauth: the stored PaymentInfo equals one rebuilt here (salt = the reauth's,
 * maxAmount = the change's total, payer = the booking's payer), its window follows policy from when it was
 * built, and the change is still approvable. Then authorize through the outbox (unless the chain already
 * shows it held), and only once the new authorization is on chain does the booking swap to it and void the
 * old one (completeReauth). A timed-out authorize is kept with its nonce; it completes when it lands.
 */
export async function authorizeChange(
  code: string,
  founderXId: string,
  signature: Hex,
  payer: Address,
  now: Date = clockNow(),
): Promise<Booking | { error: string }> {
  if (!(await getBooking(code))) return { error: NOT_FOUND }
  await settle(code, now)
  const failures: Failure[] = []
  let refused: { error: string } | null
  try {
    refused = (await begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      let b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      if (!(await hasRole(tx, b, founderXId, 'founder'))) return { error: "You can't do that on this booking." }
      const res = await resolvePending(tx, b, now)
      if (res.status === 'pending') return { error: CONFIRMING }
      if (res.status === 'blocked') return { error: NEEDS_CHECK }
      if (res.failure) failures.push(res.failure)
      if (res.status === 'resolved') b = (await lockRow(tx, code))!
      if (b.pendingTx) return { error: EFFECT_ERROR }
      // Double submit after the swap.
      if (b.state !== 'change_requested' && b.change?.answer === 'approved' && !b.reauth) return null
      const r = b.reauth
      const c = b.change
      if (!r || !c) return { error: "This booking can't take a payment now." }
      const no = changeApprovalError(b, now)
      if (no) return { error: no }
      if (!needsReauth(b)) return { error: "This change doesn't need a new payment." }
      if (!b.payer || !isAddressEqual(b.payer, payer)) return { error: 'Pay from the same wallet as before.' }
      const pi = r.paymentInfo
      const expected = await expectedPaymentInfo(tx, b, pi, b.payer, c.totalCents!, BigInt(pi.salt))
      if (
        !expected ||
        !samePaymentInfo(pi, expected) ||
        !paymentWindowOk(pi, new Date(r.createdAt), now) ||
        pi.salt.toString() === b.salt ||
        r.totalCents !== c.totalCents ||
        r.priceCents !== c.priceCents ||
        r.feeCents !== feeCents(r.priceCents, b.feeWaived) ||
        r.priceCents + r.feeCents !== r.totalCents
      )
        return { error: MISMATCH }

      let authTx: Hex | null = null
      const progress: Record<string, unknown> = { op: 'authorize' }
      try {
        const s = await getEscrow().state(pi)
        if (!s.collected) {
          if (now.getTime() >= pi.preApprovalExpiry * 1000) return { error: 'This payment window closed. Approve again.' }
          authTx = await write(b.id, { op: 'authorize', pi, signature }, now, { effect: 'reauthorize', to: null, kind: 'reauthorized', patch: {}, data: {} })
        }
      } catch (error) {
        // Kept with its nonce: the next try (or settle) waits on that tx, never a second authorize.
        await keepAfterFailure(tx, b, error, { effect: 'reauthorize', to: null, kind: 'reauthorized', patch: {}, data: {} }, progress, false, 0, now)
        failures.push({ bookingId: b.id, effect: 'reauthorize', error, progress })
        if (isLockTimeout(error)) return { error: BUSY }
        return { error: inFlight(error) ? CONFIRMING : EFFECT_ERROR }
      }
      const done = await completeReauth(tx, b, now, authTx, founderXId)
      if (done.failure) failures.push(done.failure)
      return done.error ? { error: done.error } : null
    })) as { error: string } | null
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
    throw e
  }
  for (const f of failures) await recordFailure(f, now)
  if (refused) return refused
  return (await getBooking(code))!
}

/** The owner retries voiding a replaced authorization after the automatic tries ran out (admin page). */
export async function ownerVoidStale(code: string, who: { xUserId: string }, now: Date = clockNow()): Promise<Booking | { error: string }> {
  if (!ownerXIds().includes(who.xUserId)) return { error: "You can't do that on this booking." }
  if (!(await getBooking(code))) return { error: NOT_FOUND }
  await settle(code, now)
  let failure: Failure | null = null
  let refused: { error: string } | null
  try {
    refused = (await begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      let b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      const res = await resolvePending(tx, b, now)
      if (res.status === 'pending') return { error: CONFIRMING }
      if (res.status === 'blocked') return { error: NEEDS_CHECK }
      if (res.status === 'resolved') b = (await lockRow(tx, code))!
      if (b.pendingTx) return { error: EFFECT_ERROR }
      if (!b.stalePaymentInfo) return null
      failure = await sweepStale(tx, b, now, true)
      if (!failure) return null
      if (isLockTimeout(failure.error)) return { error: BUSY }
      return { error: inFlight(failure.error) ? CONFIRMING : EFFECT_ERROR }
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
 * the daily sweep checks it (post-check.ts verifySubmitted). Only for the booking's creator, while accepted
 * and before the due date: a submission made in time holds the missed clock (machine.ts nextOnClock).
 */
export async function submitPost(code: string, who: { xUserId: string }, url: string, now: Date = clockNow()): Promise<Booking | { error: string }> {
  try {
    const out = await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      const b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      if (!(await hasRole(tx, b, who.xUserId, 'creator'))) return { error: "You can't do that on this booking." }
      if (b.state !== 'accepted' || !b.dueAt || now.getTime() >= b.dueAt.getTime()) return { error: CANT }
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
      if (!b || b.state !== 'accepted' || !b.postSubmittedUrl || b.postSubmittedUrl !== checkedUrl || !b.dueAt) return false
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

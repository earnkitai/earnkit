import { getAddress, isAddressEqual, type Address, type Hex } from 'viem'
import type { Sql, TransactionSql } from 'postgres'
import { sql } from '../db'
import { now as clockNow } from '../clock'
import { chainConfig } from '../chain/config'
import { getEscrow } from '../chain/escrow'
import { EscrowError } from '../chain/errors'
import { MAX_FEE_BPS, MIN_FEE_BPS, usdcUnits, type PaymentInfo } from '../chain/payment-info'
import {
  apply,
  feeCents,
  nextOnClock,
  PAID_OUT,
  pastCaptureLimit,
  paymentWindowOk,
  PENDING_DROP_MS,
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
} from './machine'

/**
 * Applies machine transitions to kit.bookings under a row lock.
 *
 * Order: lock, resolve any timed-out write, decide, run the escrow effect, then persist. On an escrow
 * failure the row keeps its state; effect_failed is written after the transaction, and the next settle
 * retries. A write that timed out with a hash is kept in pending_tx and resolved by its receipt before
 * anything else moves: landed completes the original transition, reverted allows a retry.
 *
 * Locks: settle (the read path) uses skip locked and returns the row as it is if someone holds it.
 * act and authorizeAndFund wait at most 5s (lock_timeout), then answer "Busy".
 */

type Tx = TransactionSql
type Db = Tx | Sql
type Row = Record<string, any>

const EFFECT_ERROR = "The payment didn't go through. Try again in a minute."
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
    payer: r.payer as Address | null,
    paymentInfo: loadPaymentInfo(r.payment_info),
    salt: r.salt,
    authTx: r.auth_tx as Hex | null,
    captureTx: r.capture_tx as Hex | null,
    voidTx: r.void_tx as Hex | null,
    pendingTx: (r.pending_tx ?? null) as PendingTx | null,
    pendingTxAt: r.pending_tx_at ?? null,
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
  payer: 'payer',
  paymentInfo: 'payment_info',
  salt: 'salt',
  authTx: 'auth_tx',
  captureTx: 'capture_tx',
  voidTx: 'void_tx',
  pendingTx: 'pending_tx',
  pendingTxAt: 'pending_tx_at',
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
    if (k === 'paymentInfo') out[col] = v === null ? null : db.json(storePaymentInfo(v as PaymentInfo) as never)
    else if (k === 'change' || k === 'pendingTx') out[col] = v === null ? null : db.json(v as never)
    else out[col] = v
  }
  return out
}


async function writeEvent(db: Db, bookingId: number, kind: string, at: Date, data: Record<string, unknown>) {
  await db`insert into booking_events (booking_id, kind, at, data) values (${bookingId}, ${kind}, ${at}, ${db.json(data as never)})`
}

async function lockRow(tx: Tx, code: string): Promise<Booking | null> {
  const [r] = await tx`select * from bookings where code = ${code} for update`
  return r ? toBooking(r) : null
}

async function persist(tx: Tx, b: Booking, to: BookingState, patch: Patch, kind: string, now: Date, data: Record<string, unknown>) {
  const cols = toColumns(tx, { ...patch, state: to })
  await tx`update bookings set ${tx(cols)}, updated_at = now() where id = ${b.id}`
  await writeEvent(tx, b.id, kind, now, { from: b.state, to, ...data })
}

const isLockTimeout = (e: unknown) => (e as { code?: string } | null)?.code === '55P03'

// ---- patches kept in pending_tx (JSON) ----

const DATE_KEYS = ['fundedAt', 'replyBy', 'dueAt', 'acceptedAt', 'liveAt', 'flagBy', 'releasedAt', 'closedAt'] as const

function storePatch(p: Patch): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(p)) out[k] = v instanceof Date ? v.toISOString() : v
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
type EffectResult = { patch: Patch; data: Record<string, unknown>; rest?: { error: unknown; hash: Hex | null } }

/**
 * Runs one effect through the escrow after reading its state, so a retry never moves money twice.
 * - capture: skipped when refundable already covers the total (an earlier capture landed). Anything still
 *   capturable afterwards (a lower approved price) is voided; if that void fails the capture still counts.
 * - void: if anything was captured (refundable > 0) it is not a refund: already_captured, no state move,
 *   whatever is still capturable. Skipped when nothing is capturable.
 * - void_rest: after a release, voids only what is still capturable.
 * `progress` records what happened on chain before a failure (op in flight, a capture that landed).
 */
async function runEffect(b: Booking, effect: RunEffect, now: Date, progress: Record<string, unknown>): Promise<EffectResult> {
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
    if (s.refundable >= total) {
      data.captureSkipped = true
    } else {
      if (pastCaptureLimit(b, now)) throw new EscrowError('reverted', 'past the authorization expiry; capture not sent')
      progress.op = 'capture'
      patch.captureTx = await escrow.capture(pi, total, usdcUnits(b.feeCents))
      data.captureTx = progress.captureTx = patch.captureTx
      s = await escrow.state(pi)
    }
  }
  if (s.capturable === 0n) {
    if (effect !== 'capture') data.voidSkipped = true
    return { patch, data }
  }
  progress.op = 'void'
  try {
    patch.voidTx = await escrow.void(pi)
    data.voidTx = patch.voidTx
  } catch (error) {
    if (effect !== 'capture') throw error
    data.restVoidFailed = true
    return { patch, data, rest: { error, hash: unresolvedHash(error) } }
  }
  return { patch, data }
}

type Failure = { bookingId: number; effect: RunEffect | 'authorize'; error: unknown; progress: Record<string, unknown> }

/** A sent-but-unconfirmed write: keep it so nothing moves until its receipt says what happened. */
function unresolvedHash(error: unknown): Hex | null {
  return error instanceof EscrowError && error.txHash && (error.code === 'timeout' || error.code === 'unknown') ? error.txHash : null
}

async function setPending(tx: Tx, bookingId: number, p: PendingTx, now: Date) {
  await tx`update bookings set pending_tx = ${tx.json(p as never)}, pending_tx_at = ${now}, updated_at = now() where id = ${bookingId}`
}

type Moved = { moved: boolean; failure: Failure | null }

/**
 * The transition `to` with its effect. Persists on success (moved). On failure the row's state does not
 * change, and the hash is kept in pending_tx when the write may still land (or, with keepIntent, the
 * intent is kept with no hash so the next read retries it). A release whose capture landed
 * but whose remainder void failed still moves, with a void_rest follow-up kept in pending_tx.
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
  keepIntent = false,
): Promise<Moved> {
  let fx: EffectResult = { patch: {}, data: {} }
  if (effect) {
    const progress: Record<string, unknown> = {}
    try {
      fx = await runEffect(b, effect, now, progress)
    } catch (error) {
      const hash = unresolvedHash(error)
      if (hash || effect === 'void_rest' || keepIntent) {
        const op = (progress.op as Op) ?? (effect === 'void_rest' ? 'void' : effect)
        await setPending(tx, b.id, { hash, op, effect, to, kind, patch: storePatch(patch), data: { ...data, ...progress } }, now)
      }
      return { moved: false, failure: { bookingId: b.id, effect, error, progress } }
    }
  }
  await persist(tx, b, to, { ...patch, ...fx.patch, pendingTx: null, pendingTxAt: null }, kind, now, { ...data, ...fx.data })
  if (fx.rest) {
    await setPending(tx, b.id, { hash: fx.rest.hash, op: 'void', effect: 'void_rest', to, kind: 'remainder', patch: {}, data: {} }, now)
    return { moved: true, failure: { bookingId: b.id, effect: 'void_rest', error: fx.rest.error, progress: {} } }
  }
  return { moved: true, failure: null }
}

type Resolved = { status: 'none' | 'pending' | 'resolved'; failure?: Failure }

/**
 * Resolves pending_tx before anything else moves.
 * - pending receipt: wait, unless it has been pending for 30 min (dropped or replaced): clear it, write
 *   tx_dropped, and re-run the intended transition, which reads chain state first so it cannot double-move.
 * - reverted: cleared (tx_reverted) so the caller may retry; a void_rest is retried at once.
 * - success: the landed hash goes on the row first (auth_tx, capture_tx or void_tx), then the original
 *   transition re-runs against chain state (the landed write is skipped, any rest is done).
 * - no hash (a void_rest that failed outright): retried.
 */
async function resolvePending(tx: Tx, b: Booking, now: Date): Promise<Resolved> {
  const p = b.pendingTx
  if (!p) return { status: 'none' }
  let r: 'success' | 'reverted' | 'pending' | 'retry' = 'retry'
  if (p.hash) {
    try {
      r = await getEscrow().receipt(p.hash)
    } catch {
      r = 'pending' // cannot tell yet: keep waiting
    }
  }
  const info = { hash: p.hash, op: p.op, effect: p.effect }
  if (r === 'pending') {
    const since = b.pendingTxAt?.getTime() ?? now.getTime()
    if (now.getTime() - since < PENDING_DROP_MS) return { status: 'pending' }
    await tx`update bookings set pending_tx = null, pending_tx_at = null, updated_at = now() where id = ${b.id}`
    await writeEvent(tx, b.id, 'tx_dropped', now, info)
    if (p.effect === 'authorize' || !p.to) return { status: 'resolved' }
  } else if (r === 'reverted') {
    await tx`update bookings set pending_tx = null, pending_tx_at = null, updated_at = now() where id = ${b.id}`
    await writeEvent(tx, b.id, 'tx_reverted', now, info)
    if (p.effect !== 'void_rest') return { status: 'resolved' }
  } else if (r === 'success') {
    const landed: Patch = p.op === 'authorize' ? { authTx: p.hash } : p.op === 'capture' ? { captureTx: p.hash } : { voidTx: p.hash }
    if (typeof p.data.captureTx === 'string') landed.captureTx = p.data.captureTx as Hex
    const cols = toColumns(tx, { ...landed, pendingTx: null, pendingTxAt: null })
    await tx`update bookings set ${tx(cols)}, updated_at = now() where id = ${b.id}`
    await writeEvent(tx, b.id, 'tx_landed', now, info)
    if (p.effect === 'authorize' || !p.to) return { status: 'resolved' }
    b = { ...b, ...landed }
  } else {
    await tx`update bookings set pending_tx = null, pending_tx_at = null where id = ${b.id}`
  }
  const keep: Patch = {}
  if (b.captureTx) keep.captureTx = b.captureTx
  if (b.voidTx) keep.voidTx = b.voidTx
  const res = await transition(tx, { ...b, pendingTx: null, pendingTxAt: null }, p.to!, p.effect as RunEffect, { ...loadPatch(p.patch), ...keep }, p.kind, now, {
    ...p.data,
    resolvedTx: p.hash,
    resolvedBy: r,
  }, true)
  return { status: 'resolved', failure: res.failure ?? undefined }
}

/**
 * Writes effect_failed, unless the last one for this booking had the same effect and code and is under
 * an hour old (a stuck retry would otherwise write one per read). Non-escrow errors keep only their class
 * name: raw messages can quote the RPC URL.
 */
async function recordFailure(f: Failure, now: Date) {
  const e = f.error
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

// ---- public ----

export async function getBooking(code: string): Promise<Booking | null> {
  const [r] = await sql`select * from bookings where code = ${code}`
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
  payer?: Address | null
  now?: Date
}

/** Inserts a `pending` booking and its `created` event. */
export async function insertBooking(n: NewBooking): Promise<Booking> {
  const now = n.now ?? clockNow()
  const fee = feeCents(n.priceCents)
  return sql.begin(async (tx) => {
    const [r] = await tx`
      insert into bookings (code, creator_id, founder_id, format, brief, link, go_code, price_cents, fee_cents, total_cents,
        state, salt, payment_info, payer, created_at, updated_at)
      values (${n.code}, ${n.creatorId}, ${n.founderId}, ${n.format}, ${n.brief}, ${n.link}, ${n.goCode}, ${n.priceCents}, ${fee},
        ${n.priceCents + fee}, 'pending', ${n.salt}, ${n.paymentInfo ? tx.json(storePaymentInfo(n.paymentInfo) as never) : null},
        ${n.payer ?? null}, ${now}, ${now})
      returning *`
    const b = toBooking(r)
    await writeEvent(tx, b.id, 'created', now, { to: 'pending' })
    return b
  }) as Promise<Booking>
}

/**
 * The read path: resolves a timed-out write, then applies every clock due at `now` (effect first).
 * Never waits: if another request holds the row, returns it as it is. Throws only for an unknown code.
 */
export async function settle(code: string, now: Date = clockNow()): Promise<Booking> {
  let failure: Failure | null = null
  await sql.begin(async (tx) => {
    const [r] = await tx`select * from bookings where code = ${code} for update skip locked`
    if (!r) return // unknown, or busy: read below
    let b = toBooking(r)
    const res = await resolvePending(tx, b, now)
    if (res.status === 'pending') return
    if (res.failure) {
      failure = res.failure
      return
    }
    for (let i = 0; i < MAX_CLOCK_STEPS; i++) {
      if (i > 0 || res.status === 'resolved') {
        const again = await lockRow(tx, code)
        if (!again) return
        b = again
      }
      const step = nextOnClock(b, now)
      if (!step) return
      if (step.error) {
        const [seen] = await tx`select 1 from booking_events where booking_id = ${b.id} and kind = ${step.error}`
        if (!seen) await writeEvent(tx, b.id, step.error, now, { state: b.state })
        return
      }
      const m = await transition(tx, b, step.state, step.effect, transitionPatch(step.state, now), 'clock', now, {})
      if (m.failure) failure = m.failure
      if (!m.moved) return
    }
  })
  if (failure) await recordFailure(failure, now)
  const b = await getBooking(code)
  if (!b) throw new Error(`booking not found: ${code}`)
  return b
}

type Role = 'creator' | 'founder' | 'owner'
const ROLE: Record<Event, Role> = {
  authorized: 'founder',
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
  if (event === 'authorized') return { error: "This booking can't do that now." }
  if (!(await getBooking(code))) return { error: NOT_FOUND }
  await settle(code, now)
  const failures: Failure[] = []
  let refused: { error: string } | null
  try {
    refused = (await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      let b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      if (!(await hasRole(tx, b, who.xUserId, ROLE[event]))) return { error: "You can't do that on this booking." }
      const res = await resolvePending(tx, b, now)
      if (res.status === 'pending') return { error: CONFIRMING }
      if (res.failure) failures.push(res.failure)
      if (res.status === 'resolved') b = (await lockRow(tx, code))!
      // A released booking answers PAID_OUT below, even if its remainder void still needs a retry.
      if (res.failure && b.state !== 'released') return { error: b.pendingTx ? CONFIRMING : EFFECT_ERROR }
      const r = apply(b, event, now, input)
      if ('error' in r) return r
      const m = await transition(tx, b, r.state, r.effect, r.patch, event, now, { by: who.xUserId })
      if (m.failure) failures.push(m.failure)
      if (!m.moved) {
        const e = m.failure?.error
        if (e instanceof EscrowError && e.code === 'already_captured') return { error: PAID_OUT }
        return { error: unresolvedHash(e) ? CONFIRMING : EFFECT_ERROR }
      }
      return null
    })) as { error: string } | null
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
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

/**
 * The only path to `funded` (Task 3 calls it with the founder's signature). Under the row lock:
 * 1. the booking is pending and the founder is this booking's founder;
 * 2. the stored PaymentInfo equals one rebuilt here (operator, receiver = creator payout address, USDC,
 *    maxAmount = total, fee bps 0..1000, fee receiver, salt), its expiries follow policy (paymentWindowOk),
 *    and the payer matches;
 * 3. escrow.authorize, unless the chain already shows it collected (a retry);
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
    refused = (await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      let b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      if (!(await hasRole(tx, b, founderXId, 'founder'))) return { error: "You can't do that on this booking." }
      const res = await resolvePending(tx, b, now)
      if (res.status === 'pending') return { error: CONFIRMING }
      if (res.status === 'resolved') b = (await lockRow(tx, code))!
      if (b.state !== 'pending') {
        if (b.state === 'abandoned') return { error: 'This booking timed out. Book again.' }
        return b.fundedAt ? null : { error: "This booking can't take a payment now." }
      }

      const pi = b.paymentInfo
      const [c] = await tx`select payout_address from creators where id = ${b.creatorId}`
      if (!pi || !c?.payout_address) return { error: MISMATCH }
      const cfg = chainConfig()
      const expected: PaymentInfo = {
        operator: cfg.operator,
        payer: getAddress(payer),
        receiver: getAddress(c.payout_address),
        token: cfg.usdc,
        maxAmount: usdcUnits(b.totalCents),
        preApprovalExpiry: pi.preApprovalExpiry,
        authorizationExpiry: pi.authorizationExpiry,
        refundExpiry: pi.refundExpiry,
        minFeeBps: MIN_FEE_BPS,
        maxFeeBps: MAX_FEE_BPS,
        feeReceiver: cfg.feeReceiver,
        salt: BigInt(b.salt),
      }
      if (!samePaymentInfo(pi, expected) || !paymentWindowOk(pi, b.createdAt, now) || (b.payer && !isAddressEqual(b.payer, payer)))
        return { error: MISMATCH }

      const escrow = getEscrow()
      let authTx: Hex | null = b.authTx
      const progress: Record<string, unknown> = { op: 'authorize' }
      try {
        let s = await escrow.state(pi)
        if (!s.collected) {
          if (now.getTime() >= pi.preApprovalExpiry * 1000) return { error: 'This payment window closed. Book again.' }
          authTx = await escrow.authorize(pi, signature)
          s = await escrow.state(pi)
        }
        if (!s.collected || s.capturable !== pi.maxAmount || s.refundable !== 0n) return { error: "The payment didn't go through." }
      } catch (error) {
        const hash = unresolvedHash(error)
        if (hash) {
          const pending: PendingTx = { hash, op: 'authorize', effect: 'authorize', to: null, kind: 'authorized', patch: {}, data: {} }
          await tx`update bookings set pending_tx = ${tx.json(pending as never)}, updated_at = now() where id = ${b.id}`
        }
        failure = { bookingId: b.id, effect: 'authorize', error, progress }
        return { error: hash ? CONFIRMING : EFFECT_ERROR }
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

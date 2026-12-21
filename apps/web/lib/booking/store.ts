import type { Address, Hex } from 'viem'
import type { Sql, TransactionSql } from 'postgres'
import { sql } from '../db'
import { now as clockNow } from '../clock'
import { getEscrow } from '../chain/escrow'
import { EscrowError } from '../chain/errors'
import { usdcUnits, type PaymentInfo } from '../chain/payment-info'
import {
  apply,
  feeCents,
  nextOnClock,
  pastCaptureLimit,
  transitionPatch,
  type Booking,
  type BookingChange,
  type BookingState,
  type Effect,
  type Event,
  type EventInput,
  type Format,
  type Patch,
} from './machine'

/**
 * Applies machine transitions to kit.bookings under a row lock (select ... for update inside sql.begin).
 * Order: lock, decide, run the escrow effect, then persist. On an escrow failure nothing is written in
 * that transaction; an effect_failed event is written after it, and the next settle retries. The lock is
 * held across the chain call, so at most one settle runs per booking at a time.
 */

type Tx = TransactionSql
type Db = Tx | Sql
type Row = Record<string, any>

const EFFECT_ERROR = "The payment didn't go through. Try again in a minute."
const MAX_CLOCK_STEPS = 3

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
    else if (k === 'change') out[col] = v === null ? null : db.json(v as never)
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

// ---- escrow effects ----

type EffectResult = { patch: Patch; data: Record<string, unknown> }

/**
 * Runs one effect through the escrow after reading its state, so a retry never moves money twice.
 * capture: skipped when refundable already covers the total (an earlier capture landed). After a capture,
 * anything still capturable (a lower approved price) is voided. void: skipped when nothing is capturable.
 */
async function runEffect(b: Booking, effect: Effect, now: Date, data: Record<string, unknown>): Promise<EffectResult> {
  const escrow = getEscrow()
  const pi = b.paymentInfo
  if (!pi) {
    if (effect === 'void') return { patch: {}, data: { effect, voidSkipped: true } } // never authorized: nothing to return
    throw new EscrowError('nothing_capturable', 'booking has no payment to capture')
  }
  const patch: Patch = {}
  data.effect = effect
  let s = await escrow.state(pi)
  if (effect === 'capture') {
    const total = usdcUnits(b.totalCents)
    if (s.refundable >= total) {
      data.captureSkipped = true
    } else {
      if (pastCaptureLimit(b, now)) throw new EscrowError('reverted', 'past the authorization expiry; capture not sent')
      patch.captureTx = await escrow.capture(pi, total, usdcUnits(b.feeCents))
      data.captureTx = patch.captureTx
      s = await escrow.state(pi)
    }
  }
  if (s.capturable === 0n) {
    if (effect === 'void') data.voidSkipped = true
  } else {
    patch.voidTx = await escrow.void(pi)
    data.voidTx = patch.voidTx
  }
  return { patch, data }
}

/** progress: what already happened on chain before the failure (e.g. a capture whose remainder void failed). */
type Failure = { bookingId: number; effect: Effect; error: unknown; progress: Record<string, unknown> }

async function recordFailure(f: Failure, now: Date) {
  const e = f.error
  const data = {
    ...f.progress,
    effect: f.effect,
    ...(e instanceof EscrowError
      ? { code: e.code, message: e.message, txHash: e.txHash ?? null }
      : { code: 'unknown', message: e instanceof Error ? e.message : String(e) }),
  }
  console.error('[booking] effect failed', f.bookingId, data.effect, data.code, data.message)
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
 * Applies every clock that is due at `now`, running its escrow effect first. Call it on every read.
 * Throws only if the code is unknown; escrow failures are recorded and leave the booking as it was.
 */
export async function settle(code: string, now: Date = clockNow()): Promise<Booking> {
  let failure: Failure | null = null
  const found = (await sql.begin(async (tx) => {
    for (let i = 0; i < MAX_CLOCK_STEPS; i++) {
      const b = await lockRow(tx, code)
      if (!b) return false
      const step = nextOnClock(b, now)
      if (!step) return true
      if (step.error) {
        const [seen] = await tx`select 1 from booking_events where booking_id = ${b.id} and kind = ${step.error}`
        if (!seen) await writeEvent(tx, b.id, step.error, now, { state: b.state })
        return true
      }
      let fx: EffectResult = { patch: {}, data: {} }
      if (step.effect) {
        const progress: Record<string, unknown> = {}
        try {
          fx = await runEffect(b, step.effect, now, progress)
        } catch (error) {
          failure = { bookingId: b.id, effect: step.effect, error, progress }
          return true
        }
      }
      await persist(tx, b, step.state, { ...transitionPatch(step.state, now), ...fx.patch }, 'clock', now, fx.data)
    }
    return true
  })) as boolean
  if (failure) await recordFailure(failure, now)
  if (!found) throw new Error(`booking not found: ${code}`)
  return (await getBooking(code))!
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

async function mayAct(tx: Tx, b: Booking, who: { xUserId: string }, event: Event): Promise<boolean> {
  const need = ROLE[event]
  if (need === 'owner') return ownerXIds().includes(who.xUserId)
  const [r] = await tx`select id from creators where x_user_id = ${who.xUserId}`
  if (!r) return false
  return Number(r.id) === (need === 'creator' ? b.creatorId : b.founderId)
}

/**
 * One person's action on a booking. Settles clocks first, then checks the role, applies the event,
 * runs its escrow effect and persists, all under the row lock.
 */
export async function act(
  code: string,
  who: { xUserId: string },
  event: Event,
  input: EventInput = {},
  now: Date = clockNow(),
): Promise<Booking | { error: string }> {
  if (!(await getBooking(code))) return { error: 'Booking not found.' }
  await settle(code, now)
  let failure: Failure | null = null
  const refused = (await sql.begin(async (tx) => {
    const b = await lockRow(tx, code)
    if (!b) return { error: 'Booking not found.' }
    if (!(await mayAct(tx, b, who, event))) return { error: "You can't do that on this booking." }
    const r = apply(b, event, now, input)
    if ('error' in r) return r
    let fx: EffectResult = { patch: {}, data: {} }
    if (r.effect) {
      const progress: Record<string, unknown> = {}
      try {
        fx = await runEffect(b, r.effect, now, progress)
      } catch (error) {
        failure = { bookingId: b.id, effect: r.effect, error, progress }
        return { error: EFFECT_ERROR }
      }
    }
    await persist(tx, b, r.state, { ...r.patch, ...fx.patch }, event, now, { by: who.xUserId, ...fx.data })
    return null
  })) as { error: string } | null
  if (failure) await recordFailure(failure, now)
  if (refused) return refused
  return (await getBooking(code))!
}

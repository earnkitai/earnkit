import { sql, operatorSql } from '../db'
import { now as clockNow } from '../clock'
import { dropEligible, markDropped } from '../chain/outbox'
import { act, ownerVoidStale, ownerXIds } from './store'
import type { BookingState } from './machine'

/**
 * The owner's desk (/admin, Task 5). Only KIT_OWNER_X_IDS may see or use any of it; the page answers 404
 * to everyone else. It lists what needs the owner and offers Release, Refund (both through act, which
 * checks the owner role again), a retry of a replaced payment's void, and Mark tx dropped.
 */

type Done = { ok: true } | { error: string }
const NOT_YOU = "You can't do that."
const done = (r: object): Done => ('error' in r ? { error: String((r as { error: string }).error) } : { ok: true })

export function isOwner(xUserId: string | null | undefined): boolean {
  return typeof xUserId === 'string' && xUserId.length > 0 && ownerXIds().includes(xUserId)
}

export type OwnerItem = {
  code: string
  /** flagged: the founder flagged it. tx: an operator tx waits on the owner. old_payment: a replaced payment could not be voided. */
  why: 'flagged' | 'tx' | 'old_payment'
  state: BookingState
  totalCents: number
  creator: string
  founder: string
  note: string | null
  /** tx only */
  nonce?: number
  op?: string
  /** tx only: the chain shows Mark tx dropped would be allowed now (the same check the action runs). */
  canDrop?: boolean
}

export async function bookingsNeedingOwner(): Promise<OwnerItem[]> {
  const txs = await operatorSql`select nonce, booking_id, op, note from operator_txs where status = 'needs_owner' order by nonce`
  const txIds = txs.map((t) => Number(t.booking_id))
  const rows = await sql`
    select b.id, b.code, b.state, b.total_cents, b.flag_note, b.stale_payment_info is not null as stale,
      (select count(*)::int from booking_events e where e.booking_id = b.id and e.kind = 'void_stale_failed') as stale_fails,
      c.handle as creator, f.handle as founder
    from bookings b join creators c on c.id = b.creator_id join creators f on f.id = b.founder_id
    where b.state = 'flagged' or b.id = any(${txIds}::bigint[])
      or (b.stale_payment_info is not null and b.pending_tx is null)
    order by b.id`
  const out: OwnerItem[] = []
  for (const r of rows) {
    const base = { code: r.code as string, state: r.state as BookingState, totalCents: Number(r.total_cents), creator: String(r.creator), founder: String(r.founder) }
    if (r.state === 'flagged') out.push({ ...base, why: 'flagged', note: r.flag_note ?? null })
    for (const t of txs.filter((x) => Number(x.booking_id) === Number(r.id))) {
      const canDrop = 'ok' in (await dropEligible(Number(t.nonce)))
      out.push({ ...base, why: 'tx', note: t.note ?? null, nonce: Number(t.nonce), op: String(t.op), canDrop })
    }
    if (r.stale && Number(r.stale_fails) >= 5) out.push({ ...base, why: 'old_payment', note: null })
  }
  return out
}

export async function ownerRelease(code: string, xUserId: string, now: Date = clockNow()): Promise<Done> {
  return done(await act(code, { xUserId }, 'release', {}, now))
}

export async function ownerRefund(code: string, xUserId: string, now: Date = clockNow()): Promise<Done> {
  return done(await act(code, { xUserId }, 'refund', {}, now))
}

export async function ownerVoidOld(code: string, xUserId: string, now: Date = clockNow()): Promise<Done> {
  if (!isOwner(xUserId)) return { error: NOT_YOU }
  return done(await ownerVoidStale(code, { xUserId }, now))
}

const DROP_ERRORS = {
  not_waiting: 'That transaction is not waiting on you.',
  may_land: 'That transaction may still land. Wait for it.',
  landed: 'It already has a receipt. Refresh.',
  unreachable: "Couldn't reach Base. Try again.",
} as const

export async function markTxDropped(nonce: number, xUserId: string, _now: Date = clockNow()): Promise<Done> {
  if (!isOwner(xUserId)) return { error: NOT_YOU }
  if (!Number.isSafeInteger(nonce) || nonce < 0) return { error: DROP_ERRORS.not_waiting }
  const r = await markDropped(nonce)
  return 'error' in r ? { error: DROP_ERRORS[r.error] } : { ok: true }
}

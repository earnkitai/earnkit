import { sql, operatorSql } from '../db'
import { now as clockNow } from '../clock'
import { currentChainId } from '../chain/config'
import { dropEligible, markDropped } from '../chain/outbox'
import { act, getBooking, ownerXIds } from './store'
import { apply, FINAL_STATES, type Booking, type BookingState } from './machine'

/**
 * The owner's desk (/admin, Task 5). Only KIT_OWNER_X_IDS may see or use any of it; the page answers 404
 * to everyone else. It lists what needs the owner and offers Release, Refund (both through act, which
 * checks the owner role again), a retry of a replaced payment's void, and Mark tx dropped.
 *
 * Task 6 adds what the daily sweep can't finish on its own (this page is how the owner hears of it in
 * v7.1; Task 9 adds an email): a write retried or in flight for over a day, or a landed write still being
 * reconciled a day after the first try (stuck), and a closed booking still holding a replaced payment
 * (stale_closed). Release and Refund show only where act would take them now.
 */

const D = 24 * 3600_000
const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** The clock a non-final, non-flagged booking waits on, and its plain reason when it is overdue. */
const OVERDUE: Partial<Record<BookingState, string>> = {
  live: 'Release',
  requested: 'Reply',
  countered: 'Reply',
  accepted: 'Pay',
  funded: 'Close',
}

type Done = { ok: true } | { error: string }
const NOT_YOU = "You can't do that."
const done = (r: object): Done => ('error' in r ? { error: String((r as { error: string }).error) } : { ok: true })

export function isOwner(xUserId: string | null | undefined): boolean {
  return typeof xUserId === 'string' && xUserId.length > 0 && ownerXIds().includes(xUserId)
}

export type OwnerItem = {
  code: string
  /**
   * flagged: the founder flagged it. tx: an operator tx waits on the owner. old_payment: a replaced payment
   * could not be voided. stuck: a write retried or in flight, or a reconcile, for over a day. stale_closed: a
   * closed booking still holds a replaced payment. overdue: a clock more than a day past due that has not
   * moved (a stopped cron, or a clock effect that keeps failing).
   */
  why: 'flagged' | 'tx' | 'old_payment' | 'stuck' | 'stale_closed' | 'overdue'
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
  /** act would take the owner's Release (or Refund) now: nothing pending or waiting on the owner, and the machine allows it. */
  canRelease: boolean
  canRefund: boolean
}

/** What act would allow the owner now (it re-checks everything when tapped). */
function ownerCan(b: Booking | null, blocked: boolean, now: Date): { canRelease: boolean; canRefund: boolean } {
  if (!b || blocked || b.pendingTx) return { canRelease: false, canRefund: false }
  return { canRelease: !('error' in apply(b, 'release', now)), canRefund: !('error' in apply(b, 'refund', now)) }
}

export async function bookingsNeedingOwner(now: Date = clockNow()): Promise<OwnerItem[]> {
  const dayAgo = new Date(now.getTime() - D)
  // Only the running chain: another chain's bookings and outbox rows are never listed or acted on here (C1).
  const chainId = currentChainId()
  // A tx_reconciled attempt older than a day with no state move after it (one expression, selected and filtered).
  const stuckReconcile = sql`exists (
        select 1 from booking_events r where r.booking_id = b.id and r.kind = 'tx_reconciled' and r.at < ${dayAgo}
          and r.id > coalesce((select max(m.id) from booking_events m where m.booking_id = b.id and (m.data ? 'from' or m.kind = 'created')), 0)
      )`
  // The clock each state waits on (funded: the longest the post hold can keep it, due + 24h, as machine.ts
  // nextOnClock; live: the payout time, when the re-read decides).
  const clockDue = sql`case b.state
        when 'live' then b.flag_by
        when 'requested' then b.reply_by
        when 'countered' then b.reply_by
        when 'accepted' then b.reply_by
        when 'funded' then b.due_at + interval '24 hours'
      end`
  const txs = await operatorSql`select nonce, booking_id, op, note from operator_txs where chain_id = ${chainId} and status = 'needs_owner' order by nonce`
  const txIds = txs.map((t) => Number(t.booking_id))
  const rows = await sql`
    select b.id, b.code, b.state, b.total_cents, b.flag_note, b.stale_payment_info is not null as stale, b.pending_tx,
      (select count(*)::int from booking_events e where e.booking_id = b.id and e.kind = 'void_stale_failed') as stale_fails,
      (b.pending_tx is not null and coalesce((b.pending_tx->>'since')::timestamptz, b.updated_at) < ${dayAgo}) as stuck_write,
      ${stuckReconcile} as stuck_reconcile,
      ${clockDue} as clock_due,
      c.handle as creator, f.handle as founder
    from bookings b join creators c on c.id = b.creator_id join creators f on f.id = b.founder_id
    where b.chain_id = ${chainId} and (b.state = 'flagged' or b.id = any(${txIds}::bigint[])
      or (b.stale_payment_info is not null and b.pending_tx is null)
      or (b.pending_tx is not null and coalesce((b.pending_tx->>'since')::timestamptz, b.updated_at) < ${dayAgo})
      or ${stuckReconcile}
      or ${clockDue} < ${dayAgo})
    order by b.id`
  const out: OwnerItem[] = []
  for (const r of rows) {
    const state = r.state as BookingState
    const mine = txs.filter((x) => Number(x.booking_id) === Number(r.id))
    const can = ownerCan(await getBooking(String(r.code)), mine.length > 0, now)
    const base = { code: r.code as string, state, totalCents: Number(r.total_cents), creator: String(r.creator), founder: String(r.founder), ...can }
    if (state === 'flagged') out.push({ ...base, why: 'flagged', note: r.flag_note ?? null })
    for (const t of mine) {
      const canDrop = 'ok' in (await dropEligible(Number(t.nonce)))
      out.push({ ...base, why: 'tx', note: t.note ?? null, nonce: Number(t.nonce), op: String(t.op), canDrop })
    }
    if (r.stuck_write || r.stuck_reconcile) {
      const p = r.pending_tx as { effect?: string } | null
      out.push({ ...base, why: 'stuck', note: r.stuck_write ? `${p?.effect ?? 'write'} retrying` : 'reconciling a landed write' })
    }
    const clock = r.clock_due as Date | null
    if (OVERDUE[state] && clock && clock.getTime() < dayAgo.getTime())
      out.push({ ...base, why: 'overdue', note: `${OVERDUE[state]} was due ${day(clock)}, more than a day ago. The daily sweep has not moved it.` })
    if (r.stale && FINAL_STATES.includes(state)) out.push({ ...base, why: 'stale_closed', note: null })
    else if (r.stale && Number(r.stale_fails) >= 5) out.push({ ...base, why: 'old_payment', note: null })
  }
  return out
}

export async function ownerRelease(code: string, xUserId: string, now: Date = clockNow()): Promise<Done> {
  return done(await act(code, { xUserId }, 'release', {}, now))
}

export async function ownerRefund(code: string, xUserId: string, now: Date = clockNow()): Promise<Done> {
  return done(await act(code, { xUserId }, 'refund', {}, now))
}

/**
 * v7.2: a higher price no longer replaces a payment (haggling happens before money), so nothing writes
 * stale_payment_info and there is no old payment to void. Kept for the admin button until Task 8 removes it.
 */
export async function ownerVoidOld(_code: string, xUserId: string, _now: Date = clockNow()): Promise<Done> {
  if (!isOwner(xUserId)) return { error: NOT_YOU }
  return { error: 'There is no old payment to void.' }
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

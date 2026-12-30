import { sql, operatorSql } from '../db'
import { now as clockNow } from '../clock'
import { currentChainId } from '../chain/config'
import { dropEligible, markDropped } from '../chain/outbox'
import { extrasLeft } from './payments'
import { act, getBooking, ownerXIds } from './store'
import { apply, type Booking, type BookingState, type Format } from './machine'
import { CALL_TRIES_ALERT, openDecision, ownerDecidesBy, ownerTurn, rushed } from './call-rules'

/**
 * The owner's desk (/admin, Task 5). Only KIT_OWNER_X_IDS may see or use any of it; the page answers 404
 * to everyone else. It lists what needs the owner and offers Release, Refund (both through act, which
 * checks the owner role again) and Mark tx dropped.
 *
 * It also lists what the hourly sweep can't finish on its own: a write retried or in flight for over a day,
 * or a landed write still being reconciled a day after the first try (stuck), and a clock that has not
 * moved (overdue). v7.2 replaces no payment, so there is no old payment to void. Release and Refund show
 * only where act would take them now.
 */

const D = 24 * 3600_000
const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })


type Done = { ok: true } | { error: string }
export const NOT_YOU = "You can't do that."
const done = (r: object): Done => ('error' in r ? { error: String((r as { error: string }).error) } : { ok: true })

export function isOwner(xUserId: string | null | undefined): boolean {
  return typeof xUserId === 'string' && xUserId.length > 0 && ownerXIds().includes(xUserId)
}

export type OwnerItem = {
  code: string
  /**
   * flagged: the founder flagged it. tx: an operator tx waits on the owner. stuck: a write retried or in
   * flight, or a reconcile, for over a day. overdue: money held on a clock that has not moved: a live
   * booking more than 6h past its payout time (the re-read can't read X), or a funded one more than a day
   * past due + 24h (a stopped cron, or a void that keeps failing).
   */
  why: 'flagged' | 'tx' | 'stuck' | 'overdue'
  state: BookingState
  totalCents: number
  creator: string
  founder: string
  note: string | null
  /** A call (v8.0): what each side said, in order, one line each; and what the person would be paid. */
  sides?: string[]
  callPriceCents?: number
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

const REASON: Record<string, string> = {
  deleted: 'Deleted',
  missing_must_have: 'Missing a must-have',
  wrong_account: 'Wrong account',
  broke_must_have: 'Broke a written must-have',
  no_show: 'No-show',
  other: 'Something went wrong',
  had_call: 'Says the call already happened',
  time_not_agreed: 'The payout is due, but the founder never agreed to the time',
}

/** What both sides of a call said, for the owner, and what makes the time itself doubtful. */
function sidesOf(b: Booking): string[] {
  const r = b.callReport
  const out: string[] = []
  if (r) {
    const who = { creator: 'The person', founder: 'The founder' }
    const said = (side: keyof typeof who, what: string, note: string | null) => out.push(`${who[side]}: ${what}${note ? `. "${note}"` : ''}`)
    said(r.by, r.reason === 'no_show' ? "the other side didn't show up" : r.reason === 'had_call' ? 'we already had the call' : 'something went wrong', r.note)
    const other = r.by === 'creator' ? 'founder' : 'creator'
    if (r.answer) said(other, r.answer === 'agree' ? 'agrees' : 'disagrees', r.answerNote)
    else if (r.answerBy) said(other, 'has not answered', null)
  }
  for (const side of ['creator', 'founder'] as const) {
    const n = b.callNotes?.[side]
    if (n) out.push(`${side === 'creator' ? 'The person' : 'The founder'} added: "${n.note}"`)
  }
  if (b.callAt && !b.callAgreed) out.push('The founder never agreed to the time.')
  if (r?.by === 'founder' && r.reason === 'no_show' && rushed(b)) out.push('The founder entered the time less than 24 hours before the call.')
  const by = ownerDecidesBy(b)
  if (by) out.push(`Decide by ${by.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' })} UTC, or the founder is refunded in full.`)
  return out
}

/** The flag's reason, then the founder's note. */
function flagLine(reason: unknown, note: unknown): string | null {
  const parts = [typeof reason === 'string' ? REASON[reason] : null, typeof note === 'string' && note ? note : null].filter(Boolean)
  return parts.length ? parts.join(': ') : null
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
  // When a booking holding money is overdue: live, 6h past its payout time (flag_by); funded, a day past the
  // longest the post hold can keep it (due + 24h, as machine.ts nextOnClock); accepted with a built payment, a
  // day past its pay clock (its lapse void kept failing, so an authorization may still be held). Other unpaid
  // states hold nothing.
  const overdueAt = sql`case b.state
        when 'live' then b.flag_by + interval '6 hours' -- machine.ts LIVE_OVERDUE_MS
        when 'funded' then b.due_at + interval '48 hours'
        when 'accepted' then case when b.payment_info is not null then b.reply_by + interval '24 hours' end
      end`
  // A call's saved refund or payout that keeps failing (call-rules.ts ownerTurn): the owner may push it.
  const failing = sql`(b.format = 'call' and b.state in ('funded', 'live', 'flagged') and b.call_decision is not null
        and (b.call_tries >= ${CALL_TRIES_ALERT} or (b.call_decision->>'dueAt')::timestamptz + interval '6 hours' < ${now}))`
  const txs = await operatorSql`select nonce, booking_id, op, note from operator_txs where chain_id = ${chainId} and status = 'needs_owner' order by nonce`
  const txIds = txs.map((t) => Number(t.booking_id))
  const rows = await sql`
    select b.id, b.code, b.state, b.total_cents, b.flag_note, b.flag_reason, b.due_at, b.pending_tx, b.post_reject_reason, b.format, ${failing} as failing,
      (b.pending_tx is not null and coalesce((b.pending_tx->>'since')::timestamptz, b.updated_at) < ${dayAgo}) as stuck_write,
      ${stuckReconcile} as stuck_reconcile,
      ${overdueAt} < ${now} as overdue,
      c.handle as creator, f.handle as founder
    from bookings b join creators c on c.id = b.creator_id join creators f on f.id = b.founder_id
    where b.chain_id = ${chainId} and (b.state = 'flagged' or b.id = any(${txIds}::bigint[])
      or (b.pending_tx is not null and coalesce((b.pending_tx->>'since')::timestamptz, b.updated_at) < ${dayAgo})
      or ${stuckReconcile}
      or ${overdueAt} < ${now} or ${failing})
    order by b.id`
  const out: OwnerItem[] = []
  for (const r of rows) {
    const state = r.state as BookingState
    const mine = txs.filter((x) => Number(x.booking_id) === Number(r.id))
    const b = await getBooking(String(r.code))
    const can = ownerCan(b, mine.length > 0, now)
    const call = b?.format === 'call' ? b : null
    const sides = call ? sidesOf(call) : []
    const saved = call ? openDecision(call) : null
    const base = { code: r.code as string, state, totalCents: Number(r.total_cents), creator: String(r.creator), founder: String(r.founder), ...can, ...(sides.length ? { sides } : {}), ...(call ? { callPriceCents: call.priceCents } : {}) }
    // A flagged call is the owner's only once both sides had their say.
    if (state === 'flagged' && (!call || (!saved && ownerTurn(call, now)))) out.push({ ...base, why: 'flagged', note: flagLine(r.flag_reason, r.flag_note) })
    for (const t of mine) {
      const canDrop = 'ok' in (await dropEligible(Number(t.nonce)))
      out.push({ ...base, why: 'tx', note: t.note ?? null, nonce: Number(t.nonce), op: String(t.op), canDrop })
    }
    if (r.stuck_write || r.stuck_reconcile) {
      const p = r.pending_tx as { effect?: string } | null
      out.push({ ...base, why: 'stuck', note: r.stuck_write ? `${p?.effect ?? 'write'} retrying` : 'reconciling a landed write' })
    }
    if (saved) {
      if (r.failing) out.push({ ...base, why: 'overdue', note: `The ${saved.to === 'released' ? 'payout' : 'refund'} is decided but has not gone through (${call?.callTries ?? 0} failed tries). It keeps trying on its own.` })
    } else if (r.overdue && state === 'live') out.push({ ...base, why: 'overdue', note: r.format === 'call' ? 'Payout waiting. The sweep has not finished it.' : r.post_reject_reason ? `Payout waiting. ${r.post_reject_reason}` : 'Payout waiting on X' })
    else if (r.overdue && state === 'funded' && r.due_at)
      // A post's hold runs a day past its due date; a call with no time picked closes on the day itself.
      out.push({ ...base, why: 'overdue', note: `Close was due ${day(new Date((r.due_at as Date).getTime() + (r.format === 'call' ? 0 : D)))}, more than a day ago. The sweep has not moved it.` })
    else if (r.overdue && state === 'accepted')
      out.push({ ...base, why: 'overdue', note: 'Unpaid yes past its pay time by a day. The sweep has not closed it.' })
  }
  // Two payments landed for one booking and the extra one is not back with its payer yet (payments.ts).
  for (const x of await extrasLeft()) {
    const b = await getBooking(x.code)
    if (!b || !x.failed) continue
    const [c] = await sql`select (select handle from creators where id = ${b.creatorId}) as creator, (select handle from creators where id = ${b.founderId}) as founder`
    out.push({ code: b.code, state: b.state, totalCents: b.totalCents, creator: String(c.creator), founder: String(c.founder), canRelease: false, canRefund: false, why: 'stuck', note: `Paid twice. Kept: ${x.keptTx ?? 'none'}. Still to return: ${x.authorizeTx}. It keeps trying on its own.` })
  }
  return out
}

export async function ownerRelease(code: string, xUserId: string, now: Date = clockNow()): Promise<Done> {
  // Owner first: nobody else reaches act's settle (no re-read, no chain call); act checks the role again.
  if (!isOwner(xUserId)) return { error: NOT_YOU }
  return done(await act(code, { xUserId }, 'release', {}, now))
}

export async function ownerRefund(code: string, xUserId: string, now: Date = clockNow()): Promise<Done> {
  if (!isOwner(xUserId)) return { error: NOT_YOU }
  return done(await act(code, { xUserId }, 'refund', {}, now))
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

export type OpenOffer = { code: string; founder: string; creator: string; priceCents: number; format: Format; replyBy: Date }

/**
 * Open offers to people not on EarnKit (v7.3), for the owner to copy the offer link and pass it on: the
 * running chain only, still requested and inside the reply window, newest first, at most 50.
 */
export async function openOffersToUnclaimed(now: Date = clockNow()): Promise<OpenOffer[]> {
  const rows = await sql`
    select b.code, b.price_cents, b.format, b.reply_by, c.handle as creator, f.handle as founder
    from bookings b join creators c on c.id = b.creator_id join creators f on f.id = b.founder_id
    where b.chain_id = ${currentChainId()} and b.unclaimed and b.state = 'requested' and b.reply_by > ${now}
    order by b.created_at desc, b.id desc
    limit 50`
  return rows.map((r) => ({
    code: String(r.code),
    founder: String(r.founder),
    creator: String(r.creator),
    priceCents: Number(r.price_cents),
    format: r.format as Format,
    replyBy: new Date(r.reply_by as Date),
  }))
}

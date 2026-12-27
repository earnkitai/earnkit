import type { Hex } from 'viem'
import { operatorSql, sql } from '../db'
import { fromJson, type OperatorCall } from '../chain/call'
import { currentChainId } from '../chain/config'
import { EscrowError, getEscrow } from '../chain/escrow'
import { sendOperatorTx, type TxStatus } from '../chain/outbox'
import type { PaymentInfo } from '../chain/payment-info'
import type { Booking } from './machine'

/**
 * Never two payments for one booking.
 *
 * The outbox has a row for every authorize we ever signed for a booking, written before it is sent, and only our
 * operator can use a founder's signature. So a new payment (a new salt) is safe exactly when each of those rows is dead:
 * - reverted: mined and refused. Its nonce is spent, so no copy of it can land.
 * - dropped: only with the chain's proof (escrow.neverLanded): in one and the same block its nonce is spent and the
 *   payment is not collected. One block, because two reads can come from two nodes, and one that is behind reads a landed
 *   payment as missing.
 * Anything else holds the money or may still take it: signed, sent and needs_owner may land, and landed did, whatever a
 * state read says. An expired signature needs no rule of its own: the outbox keeps sending the tx until its nonce is
 * spent, and past its expiry it can only be mined as reverted.
 *
 * Bookings from before this rule may have two payments that landed. returnExtras finds and voids the one the booking
 * does not point at.
 */

export type AuthorizeRow = { nonce: number; salt: string; status: TxStatus; hash: Hex | null; pi: PaymentInfo }

async function authorizes(bookingId: number): Promise<AuthorizeRow[]> {
  const rows = await operatorSql`
    select nonce, status, landed_hash, call::text as call_text from operator_txs
    where chain_id = ${currentChainId()} and booking_id = ${bookingId} and op = 'authorize' order by nonce`
  return rows.map((r) => {
    const pi = fromJson<OperatorCall>(r.call_text).args[0]
    return { nonce: Number(r.nonce), salt: pi.salt.toString(), status: r.status as TxStatus, hash: r.landed_hash as Hex | null, pi }
  })
}

/** False only when it is certain that this authorize never took the money and never will. */
async function mayHold(r: AuthorizeRow): Promise<boolean> {
  if (r.status === 'reverted') return false
  if (r.status !== 'dropped') return true
  return !(await getEscrow().neverLanded(r.pi, r.nonce).catch(() => false))
}

/** Our authorize that landed for this booking's current payment, if any. */
export async function landedPayment(b: Booking): Promise<{ hash: Hex; nonce: number } | null> {
  const r = (await authorizes(b.id)).filter((x) => x.salt === b.salt && x.status === 'landed').at(-1)
  return r ? { hash: r.hash!, nonce: r.nonce } : null
}

/** Extras already dealt with (returnExtras), by nonce. Read in the caller's transaction. */
async function closedExtras(db: typeof sql, bookingId: number): Promise<Set<number>> {
  const rows = await db`select data->>'nonce' as n from booking_events where booking_id = ${bookingId} and kind = 'extra_payment'`
  return new Set(rows.map((r) => Number(r.n)))
}

/** A payment of this booking may hold money or still take it. 'other': leaving out the current one. */
export async function paymentOpen(db: unknown, b: Booking, which: 'any' | 'other'): Promise<boolean> {
  const closed = await closedExtras(db as typeof sql, b.id)
  for (const r of await authorizes(b.id)) {
    if (closed.has(r.nonce) || (which === 'other' && r.salt === b.salt)) continue
    if (await mayHold(r)) return true
  }
  return false
}

/** The current payment took the money, or that can't be ruled out: a read that says "not collected" is behind. */
export async function currentMayHold(b: Booking): Promise<boolean> {
  if (b.fundedAt || b.authTx) return true
  for (const r of await authorizes(b.id)) if (r.salt === b.salt && (await mayHold(r))) return true
  return false
}

/**
 * The escrow for this booking's own payment. Collected is for good (through a capture, a void and the payer's own
 * reclaim), so once the payment landed, a read without it comes from a node that is behind. It throws, to be tried
 * again: taken at its word, a refund would be recorded with the money still held.
 */
export function escrowFor(b: Booking): Pick<ReturnType<typeof getEscrow>, 'state'> {
  return {
    async state(pi) {
      const s = await getEscrow().state(pi)
      if (!s.collected && (await currentMayHold(b))) throw new EscrowError('unknown', 'the chain read is behind: the payment is not there yet')
      return s
    },
  }
}

export type Extra = { nonce: number; authorizeTx: Hex | null; keptTx: Hex | null }

/**
 * Under the row lock, once nothing of the booking is in flight: voids every payment that landed besides the current one,
 * so its payer has it back in full. Each is closed by one extra_payment event, written only when the chain shows
 * nothing left to return (the sweep looks at a booking until then). `pending`: a void is on its way. `failed`: the void
 * was refused or could not be sent; the owner is told, and the next read tries again.
 */
export async function returnExtras(db: unknown, b: Booking, now: Date): Promise<{ pending: boolean; failed: Extra[] }> {
  const tx = db as typeof sql
  const out = { pending: false, failed: [] as Extra[] }
  const rows = (await authorizes(b.id)).filter((r) => r.salt !== b.salt && (r.status === 'landed' || r.status === 'dropped'))
  if (!rows.length) return out
  const closed = await closedExtras(tx, b.id)
  for (const r of rows) {
    if (closed.has(r.nonce)) continue
    const extra: Extra = { nonce: r.nonce, authorizeTx: r.hash, keptTx: b.authTx }
    const close = (result: string, voidTx: Hex | null) =>
      tx`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'extra_payment', ${now}, ${tx.json({ ...extra, result, voidTx } as never)})`
    if (r.status === 'dropped' && !(await mayHold(r))) {
      await close('never_landed', null)
      continue
    }
    const s = await getEscrow().state(r.pi).catch(() => null)
    if (!s?.collected) continue // unreadable, or a node that is behind
    const [done] = await operatorSql`
      select landed_hash from operator_txs where chain_id = ${currentChainId()} and booking_id = ${b.id} and op = 'void' and status = 'landed'
        and call->'args'->0->'salt'->>'$n' = ${r.salt} limit 1`
    if (done || s.capturable === 0n) {
      if (s.refundable > 0n) out.failed.push(extra) // paid out: the owner's to sort out
      else await close('returned', (done?.landed_hash as Hex | undefined) ?? null)
      continue
    }
    try {
      const v = await sendOperatorTx(b.id, { op: 'void', pi: r.pi }, now, { effect: 'void', to: null, kind: 'extra_payment', patch: {}, data: {} })
      if (v.status === 'landed') await close('returned', v.hash)
      else if (v.status === 'pending') return { ...out, pending: true }
      else out.failed.push(extra)
    } catch (e) {
      console.error('[booking] extra payment not returned', b.id, r.nonce, e instanceof EscrowError ? e.code : 'unknown')
      out.failed.push(extra)
    }
  }
  for (const x of out.failed) {
    const [seen] = await tx`select 1 from booking_events where booking_id = ${b.id} and kind = 'extra_payment_failed' and data->>'nonce' = ${String(x.nonce)}`
    if (!seen) await tx`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'extra_payment_failed', ${now}, ${tx.json(x as never)})`
  }
  return out
}

/** Bookings on the running chain with a landed payment besides their current one, not yet returned. failed: a try was refused. */
export async function extrasLeft(): Promise<{ code: string; authorizeTx: Hex | null; keptTx: Hex | null; failed: boolean }[]> {
  const rows = await sql`
    select b.code, b.auth_tx, o.landed_hash,
      exists (select 1 from booking_events e where e.booking_id = b.id and e.kind = 'extra_payment_failed' and e.data->>'nonce' = o.nonce::text) as failed
    from bookings b join operator_txs o on o.chain_id = b.chain_id and o.booking_id = b.id
    where b.chain_id = ${currentChainId()} and o.op = 'authorize' and o.status in ('landed', 'dropped')
      and o.call->'args'->0->'salt'->>'$n' is distinct from b.salt
      and not exists (select 1 from booking_events e where e.booking_id = b.id and e.kind = 'extra_payment' and e.data->>'nonce' = o.nonce::text)
    order by b.id, o.nonce`
  return rows.map((r) => ({ code: String(r.code), authorizeTx: r.landed_hash as Hex | null, keptTx: r.auth_tx as Hex | null, failed: r.failed === true }))
}

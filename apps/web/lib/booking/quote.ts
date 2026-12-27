import type { Sql, TransactionSql } from 'postgres'
import { currentChainId } from '../chain/config'
import { feeCents, SIGN_MARGIN_MS, type Format } from './machine'

/**
 * What the founder pays for an accepted booking, and the free first booking rule behind it. One place for the
 * pay card (app/b/[code]/page.tsx), the "said yes" email and its reminder (notify), and preparePayment: no
 * imports from store or notify, so all of them can use it.
 */

type Db = TransactionSql | Sql

/** Moved to machine.ts (lockWindowOk uses it too); kept exported here for callers. */
export { SIGN_MARGIN_MS }

/**
 * True when another booking of this founder used the free first booking: it reached funded, or it is a waived
 * booking whose authorize may still land (pending_tx set, or an outbox row still signed, sent or waiting on
 * the owner). `except`: the booking asking. Only the running chain counts: a Sepolia booking never uses the
 * mainnet free booking. A call never counts (v8.0): it always carries its fee, so it uses nothing up.
 */
export async function freeFirstUsed(db: Db, founderId: number, except: number | null = null): Promise<boolean> {
  const chainId = currentChainId()
  const [used] = await db`
    select 1 from bookings b
    where b.chain_id = ${chainId} and b.founder_id = ${founderId} and b.id <> ${except ?? -1} and b.format <> 'call'
      and (b.funded_at is not null or (b.fee_waived and (b.pending_tx is not null or exists (
        select 1 from operator_txs o where o.chain_id = ${chainId} and o.booking_id = b.id and o.status in ('signed', 'sent', 'needs_owner')))))
    limit 1`
  return !!used
}

/** Whether this booking has no fee now: never a call, else the founder's free first booking while it is unused. */
export async function feeWaivedNow(db: Db, b: { id: number; founderId: number; format: Format }): Promise<boolean> {
  return b.format !== 'call' && !(await freeFirstUsed(db, b.founderId, b.id))
}

export type Quote = { priceCents: number; feeCents: number; totalCents: number; feeWaived: boolean }
export type QuoteBooking = {
  id: number
  founderId: number
  format: Format
  priceCents: number
  feeCents: number
  totalCents: number
  feeWaived: boolean
  paymentInfo: { preApprovalExpiry: number } | null
}

/** preparePayment's rule: a signable stored payment is kept unless it is free and the free booking is gone. */
export function keepsStored(pi: { preApprovalExpiry: number }, feeWaived: boolean, waivedNow: boolean, now: Date): boolean {
  return now.getTime() < pi.preApprovalExpiry * 1000 - SIGN_MARGIN_MS && (waivedNow || !feeWaived)
}

/**
 * The money an accepted booking asks for now: a stored, still-signable payment as built, else price + fee as
 * preparePayment would build it (no fee while the founder's free first booking is unused). Pay decides again
 * under the lock.
 */
export async function payQuote(db: Db, b: QuoteBooking, now: Date): Promise<Quote> {
  const waived = await feeWaivedNow(db, b)
  if (b.paymentInfo && keepsStored(b.paymentInfo, b.feeWaived, waived, now))
    return { priceCents: b.priceCents, feeCents: b.feeCents, totalCents: b.totalCents, feeWaived: b.feeWaived }
  const fee = feeCents(b.priceCents, waived, b.format)
  return { priceCents: b.priceCents, feeCents: fee, totalCents: b.priceCents + fee, feeWaived: waived }
}

import type { Address } from 'viem'
import { feeRule, type Format } from '../formats'
import type { Booking } from './machine'

/**
 * Small pure rules that a post (machine.ts) and a call (call-rules.ts) share: the fee, the capture limit, and how input
 * is checked. No imports from either at run time, so both can use it.
 */

const H = 3600_000

/** The lowest price a booking or a change may have ($1). Below it the rounded fee could pass 10% of the total. */
export const MIN_PRICE_CENTS = 100
/** The highest offer or counter price ($100,000). */
export const MAX_PRICE_CENTS = 100_000_00
/** The founder pays within this of the yes. */
export const PAY_MS = 48 * H
/** The founder answers a counter within this. */
export const COUNTER_MS = 48 * H
/** Money still held this long past the time it should have moved is the owner's to decide. */
export const LIVE_OVERDUE_MS = 6 * H
export const NOTE_MAX = 500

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

export const plus = (d: Date, ms: number) => new Date(d.getTime() + ms)
export const reached = (now: Date, t: Date | null) => t !== null && now.getTime() >= t.getTime()
/** Capture is refused by the contract from authorizationExpiry on, so we never try. */
export function pastCaptureLimit(b: Booking, now: Date): boolean {
  return b.paymentInfo !== null && now.getTime() >= b.paymentInfo.authorizationExpiry * 1000
}

export const clean = (s: string | undefined) => {
  const t = typeof s === 'string' ? s.trim() : ''
  return t ? t : null
}
export const validDate = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime())
export const validReceiver = (a: unknown): a is Address => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a)

/** Price, fee and total for an agreed price (provisional until pay decides the waiver). */
export function pricePatch(b: Booking, priceCents: number): Pick<Booking, 'priceCents' | 'feeCents' | 'totalCents'> {
  const fee = feeCents(priceCents, b.feeWaived, b.format)
  return { priceCents, feeCents: fee, totalCents: priceCents + fee }
}

export const PAID_OUT = 'This booking was already paid out.'
export const ONE_COUNTER = 'One counter per request.'
export const CANT = "This booking can't do that now."
export const MOVED = 'This booking has moved on. Refresh to see where it is.'
export const NO_WALLET = 'Add a payout wallet.'
export const EXPIRED = 'The escrow authorization has expired, so this can only be refunded.'
export const noteTooLong = `Keep the note under ${NOTE_MAX} characters.`

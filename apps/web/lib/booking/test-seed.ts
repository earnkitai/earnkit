import assert from 'node:assert/strict'
import { zeroAddress, type Address } from 'viem'
import { sql } from '../db'
import { buildPaymentInfo } from '../chain/payment-info'
import { act, getBooking, insertRequest } from './store'
import { newCode, newSalt } from './code'
import { feeCents, maxFeeBpsFor, type Booking, type Format } from './machine'

/**
 * Test seeds for the request-first flow (tests only). A request goes through insertRequest and the creator's
 * accept through act, as in the app. seedPayment stands in for preparePayment (pay.ts): it builds the
 * PaymentInfo the founder signs on the accepted row (receiver = bookings.receiver).
 */

const H = 3600_000
const D = 24 * H

export type RequestSeed = {
  creatorId: number
  founderId: number
  format?: Format
  brief?: string
  priceCents?: number
  preferredAt?: Date
  link?: string | null
  mustTag?: string | null
  /** The founder's post a reply or a quote is for. */
  target?: { postId: string; url: string } | null
  /** A request to a creator who isn't live (v7.3): 7 days to reply, no creator notice. */
  unclaimed?: boolean
  now: Date
}

export async function seedRequest(o: RequestSeed): Promise<Booking> {
  return insertRequest({
    code: newCode(),
    creatorId: o.creatorId,
    founderId: o.founderId,
    format: o.format ?? 'video',
    brief: o.brief ?? 'Show the app',
    priceCents: o.priceCents ?? 54000,
    preferredAt: o.preferredAt ?? new Date(o.now.getTime() + 10 * D),
    link: o.link ?? null,
    mustTag: o.mustTag ?? null,
    target: o.target,
    callTopic: o.format === 'call' ? 'feedback' : undefined,
    now: o.now,
    unclaimed: o.unclaimed,
  })
}

/** The creator's yes at `now`, due `dueAt` (default now + 10d), paid out to `receiver`. */
export async function seedAccept(code: string, creatorXId: string, receiver: Address, now: Date, dueAt: Date = new Date(now.getTime() + 10 * D)): Promise<Booking> {
  const r = await act(code, { xUserId: creatorXId }, 'accept', { dueAt, receiver }, now)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  assert.equal(r.state, 'accepted')
  return r
}

/**
 * The PaymentInfo built at pay time on an accepted row: new salt, receiver = bookings.receiver, the total
 * (no fee when `feeWaived`). `payer` zero leaves the payer column empty (the first wallet that pays sets it).
 */
export async function seedPayment(
  code: string,
  now: Date,
  o: { payer?: Address; receiver?: Address; feeWaived?: boolean } = {},
): Promise<Booking> {
  const b = (await getBooking(code))!
  assert.equal(b.state, 'accepted')
  const waived = o.feeWaived === true
  const fee = feeCents(b.priceCents, waived, b.format)
  const payer = o.payer ?? zeroAddress
  const salt = newSalt()
  const pi = buildPaymentInfo({
    payer,
    receiver: o.receiver ?? b.receiver!,
    totalCents: b.priceCents + fee,
    salt,
    now,
    maxFeeBps: maxFeeBpsFor(b.format, waived),
  })
  const stored = { ...pi, maxAmount: pi.maxAmount.toString(), salt: pi.salt.toString() }
  await sql`
    update bookings set fee_waived = ${waived}, fee_cents = ${fee}, total_cents = ${b.priceCents + fee}, salt = ${salt.toString()},
      payment_info = ${sql.json(stored as never)}, payer = ${payer === zeroAddress ? null : payer}, payment_built_at = ${now}, updated_at = now()
    where id = ${b.id}`
  return (await getBooking(code))!
}

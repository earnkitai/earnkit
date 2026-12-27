import { createPublicClient, getAddress, http, isAddress, isHex, zeroAddress, type Address, type Hex } from 'viem'
import { base, baseSepolia } from 'viem/chains'
import { sql } from '../db'
import { now as clockNow } from '../clock'
import { chainConfig, fakeEscrowOn } from '../chain/config'
import { getEscrow } from '../chain/escrow'
import { erc20Abi } from '../chain/abi'
import { fakeUsdcBalance } from '../chain/fake-escrow'
import { redactedMessage } from '../chain/errors'
import { paymentOpen } from './payments'
import { IN_FLIGHT, txsToResolve } from '../chain/outbox'
import { buildPaymentInfo, receiveAuthTypedData, withZeroPayer, type PaymentInfo } from '../chain/payment-info'
import { authorizeAndFund, freeFirstUsed, fundLanded, getBooking, lockRow, PAY_CLOSED, settle } from './store'
import { feeCents, maxFeeBpsFor, nextOnClock, PAY_MIN_DUE_MS } from './machine'
import { newSalt } from './code'
import { feeWaivedNow, keepsStored } from './quote'

/**
 * Paying for an accepted request (v7.2 Task 5: request first, pay after yes).
 *
 * preparePayment: under the row lock, builds (or returns the still-signable) PaymentInfo the founder signs on
 * the accepted row: payer 0x0 (the wallet is not known yet), receiver = bookings.receiver (fixed at the yes),
 * total = price + fee (no fee on the founder's free first booking), and the USDC ReceiveWithAuthorization
 * typed data. submitSignature: the founder's connected wallet becomes the payer (once, only while nothing is
 * set), then authorizeAndFund does everything else. It is the only path to `funded`.
 */

const NOT_FOUND = 'Booking not found.'
const CONFIRMING = 'Still confirming your payment.'
const BUSY = 'Busy. Try again in a moment.'
const NO_BASE = "Couldn't reach Base. Try again."
export const PAID = 'Paid. Refresh.'

/** bigints as decimal strings, so the result crosses a server action and JSON as is. */
type Wire<T> = { [K in keyof T]: T[K] extends bigint ? string : T[K] extends object ? Wire<T[K]> : T[K] }
export type WirePaymentInfo = Wire<PaymentInfo>
export type WireTypedData = Wire<ReturnType<typeof receiveAuthTypedData>>

export function wire<T>(v: T): Wire<T> {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)))
}

export type Prepared = {
  typedData: WireTypedData
  paymentInfo: WirePaymentInfo
  priceCents: number
  feeCents: number
  totalCents: number
  feeWaived: boolean
  chainId: number
}

/** For the request sheet: true when this signed-in person's next booking is free (decided again at pay time). */
export async function firstBookingFree(founderXId: string): Promise<boolean> {
  const [f] = await sql`select id from creators where x_user_id = ${founderXId}`
  return f ? !(await freeFirstUsed(sql, Number(f.id))) : true
}

const isLockTimeout = (e: unknown) => (e as { code?: string } | null)?.code === '55P03'

/**
 * The payment the founder signs for an accepted request. Founder only, state accepted, nothing in flight, the
 * pay clock not run out, and the post date at least PAY_MIN_DUE_MS away. A stored PaymentInfo still signable
 * (2 minutes left at least, no payer set by a failed try) is returned as is, so a double tap signs the same thing; one the chain shows
 * collected funds the row (fundLanded) and answers PAID. Otherwise a new one: new salt, payer 0x0, payer
 * column cleared, fee waived only while the founder's free first booking is unused (never for a call, which also
 * has no date to check).
 */
export async function preparePayment(code: string, founderXId: string, now: Date = clockNow()): Promise<Prepared | { error: string }> {
  if (typeof code !== 'string' || !/^[a-z2-7]{10}$/.test(code)) return { error: NOT_FOUND }
  // Role first, on the row as it stands (M5): a stranger never triggers a settle or a chain read.
  const found = await getBooking(code)
  const [me] = found ? await sql`select id from creators where x_user_id = ${founderXId}` : []
  if (!found || !me || Number(me.id) !== found.founderId) return { error: NOT_FOUND }
  await settle(code, now)
  let out: { pi: PaymentInfo; b: { priceCents: number; feeCents: number; totalCents: number; feeWaived: boolean } } | { error: string }
  try {
    out = await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      const b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      const [f] = await tx`select id from creators where x_user_id = ${founderXId}`
      if (!f || Number(f.id) !== b.founderId) return { error: NOT_FOUND }
      if (b.state !== 'accepted') {
        if (b.state === 'lapsed') return { error: PAY_CLOSED }
        return { error: b.fundedAt ? PAID : "This booking can't take a payment now." }
      }
      if (b.pendingTx) return { error: CONFIRMING }
      // An authorize of an earlier PaymentInfo that may still land: never build a second one under it.
      const open = await txsToResolve(b.id, null)
      if (open.some((r) => IN_FLIGHT.includes(r.status) || r.status === 'needs_owner')) return { error: CONFIRMING }
      if (nextOnClock(b, now)) return { error: PAY_CLOSED }
      // A call has no date yet: the founder picks the time after paying.
      if (b.format !== 'call' && (!b.dueAt || b.dueAt.getTime() < now.getTime() + PAY_MIN_DUE_MS)) {
        const [c] = await tx`select handle from creators where id = ${b.creatorId}`
        return { error: `The post date is too close. Ask @${c?.handle ?? 'them'} for a new one.` }
      }
      if (!b.receiver) return { error: "This booking can't take a payment now." }

      const stored = b.paymentInfo
      if (stored) {
        const s = await getEscrow().state(stored)
        if (s.collected) {
          const r = await fundLanded(tx, b, now, 'prepare')
          if (r === 'funded') return { error: PAID }
          if (r === 'unreadable') return { error: NO_BASE }
          return { error: CONFIRMING }
        }
        // Not collected, says one read. A new payment only once every one sent before is certain never to land.
        if (await paymentOpen(tx, b, 'any')) return { error: CONFIRMING }
        // A stored free booking whose free first booking got used meanwhile is rebuilt with the fee (quote.ts rule).
        const waivedNow = !b.feeWaived || (await feeWaivedNow(tx, b))
        // A payer set by a failed try (nothing collected, nothing in flight: checked above) is not kept: the
        // payment is rebuilt with a new salt so the founder can switch wallet (M-4).
        if (!b.payer && keepsStored(stored, b.feeWaived, waivedNow, now)) return { pi: stored, b }
      }

      const waived = await feeWaivedNow(tx, b)
      const fee = feeCents(b.priceCents, waived, b.format)
      const total = b.priceCents + fee
      const salt = newSalt()
      const pi = buildPaymentInfo({ payer: zeroAddress, receiver: getAddress(b.receiver), totalCents: total, salt, now, maxFeeBps: maxFeeBpsFor(b.format, waived) })
      const row = { ...pi, maxAmount: pi.maxAmount.toString(), salt: pi.salt.toString() }
      await tx`
        update bookings set payment_info = ${tx.json(row as never)}, salt = ${salt.toString()}, fee_cents = ${fee}, total_cents = ${total},
          fee_waived = ${waived}, payment_built_at = ${now}, payer = null, updated_at = now()
        where id = ${b.id}`
      await tx`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'payment_built', ${now}, ${tx.json({ feeWaived: waived, totalCents: total } as never)})`
      return { pi, b: { priceCents: b.priceCents, feeCents: fee, totalCents: total, feeWaived: waived } }
    })
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
    console.error(`booking: prepare failed ${redactedMessage(e)}`)
    return { error: NO_BASE }
  }
  if ('error' in out) return out
  // The signed message never carries a payer: the nonce is getHash(pi with payer 0x0), `from` is the signer.
  const zero = withZeroPayer(out.pi)
  let nonce: Hex
  try {
    nonce = await getEscrow().nonce(zero)
  } catch (e) {
    console.error(`booking: nonce read failed ${redactedMessage(e)}`)
    return { error: NO_BASE }
  }
  return {
    typedData: wire(receiveAuthTypedData(zero, nonce)),
    paymentInfo: wire(zero),
    priceCents: out.b.priceCents,
    feeCents: out.b.feeCents,
    totalCents: out.b.totalCents,
    feeWaived: out.b.feeWaived,
    chainId: chainConfig().chainId,
  }
}

/** ECDSA is 65 bytes; ERC-1271 and ERC-6492 (undeployed smart wallet) signatures are longer. */
const MAX_SIGNATURE_HEX = 20_000

export async function submitSignature(code: string, founderXId: string, payer: Address, signature: Hex): Promise<{ ok: true } | { error: string }> {
  if (typeof code !== 'string' || !/^[a-z2-7]{10}$/.test(code)) return { error: NOT_FOUND }
  const b = await getBooking(code)
  const [founder] = b ? await sql`select id from creators where x_user_id = ${founderXId}` : []
  if (!b || !founder || Number(founder.id) !== b.founderId) return { error: NOT_FOUND }
  if (typeof payer !== 'string' || !isAddress(payer, { strict: false }) || payer.toLowerCase() === zeroAddress)
    return { error: "That wallet address isn't valid." }
  if (typeof signature !== 'string' || !isHex(signature) || signature.length < 132 || signature.length > MAX_SIGNATURE_HEX)
    return { error: "The signature isn't valid. Try again." }
  const who = getAddress(payer)
  // The first wallet that pays becomes the payer, in the column and in the stored PaymentInfo, and only
  // while the booking is accepted (unpaid) with nothing set. authorizeAndFund then rebuilds and checks everything.
  await sql`
    update bookings set payer = ${who}, payment_info = jsonb_set(payment_info, '{payer}', to_jsonb(${who}::text)), updated_at = now()
    where id = ${b.id} and state = 'accepted' and payer is null and payment_info is not null and pending_tx is null`
  const r = await authorizeAndFund(code, founderXId, signature, who)
  return 'error' in r ? r : { ok: true }
}

/** The payer's USDC on the booking chain, in base units (6 decimals). The fake escrow has plenty unless a test set it. */
export async function usdcBalance(address: Address): Promise<bigint> {
  if (fakeEscrowOn()) return fakeUsdcBalance(address)
  const cfg = chainConfig()
  const pub = createPublicClient({ chain: cfg.chainId === 8453 ? base : baseSepolia, transport: http(cfg.rpcUrl) })
  try {
    return await pub.readContract({ address: cfg.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(address)] })
  } catch (e) {
    throw new Error(`usdc balance failed: ${redactedMessage(e)}`)
  }
}

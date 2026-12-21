import { createPublicClient, getAddress, http, isAddress, isHex, zeroAddress, type Address, type Hex } from 'viem'
import { base, baseSepolia } from 'viem/chains'
import { sql } from '../db'
import { chainConfig, fakeEscrowOn } from '../chain/config'
import { erc20Abi } from '../chain/abi'
import { redactedMessage } from '../chain/errors'
import { receiveAuthTypedData, type PaymentInfo } from '../chain/payment-info'
import { authorizeAndFund, freeFirstUsed, getBooking } from './store'

/**
 * Paying for an accepted request. v7.2: createBooking is gone (Task 3 adds the request sheet, Task 5
 * preparePayment builds the PaymentInfo on the accepted row).
 * submitSignature: the founder's connected wallet becomes the payer (once, only while nothing is set),
 * then authorizeAndFund does everything else. It is the only path to `funded`.
 */

export const MAX_BRIEF = 1000

const NOT_FOUND = 'Booking not found.'

/** bigints as decimal strings, so the result crosses a server action and JSON as is. */
type Wire<T> = { [K in keyof T]: T[K] extends bigint ? string : T[K] extends object ? Wire<T[K]> : T[K] }
export type WirePaymentInfo = Wire<PaymentInfo>
export type WireTypedData = Wire<ReturnType<typeof receiveAuthTypedData>>

export function wire<T>(v: T): Wire<T> {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)))
}

export type Created = { code: string; typedData: WireTypedData; paymentInfo: WirePaymentInfo; feeWaived: boolean }

/**
 * No booking of this founder reached funded (or is a free one whose authorize may still land): their next one
 * has no fee (owner amendment 2026-12-21).
 */
async function firstIsFree(founderId: number): Promise<boolean> {
  return !(await freeFirstUsed(sql, founderId))
}

/**
 * Bookings one person may start a minute: 10. KIT_BOOK_PER_MINUTE overrides it outside production only (e2e
 * books as one person often); in production it is ignored.
 */
export function bookPerMinute(env: Record<string, string | undefined> = process.env): number {
  if (env.NODE_ENV === 'production') return 10
  const n = Number(env.KIT_BOOK_PER_MINUTE)
  return Number.isInteger(n) && n > 0 ? n : 10
}

/** For the Book sheet: true when this signed-in person's next booking is free. */
export async function firstBookingFree(founderXId: string): Promise<boolean> {
  const [f] = await sql`select id from creators where x_user_id = ${founderXId}`
  return f ? firstIsFree(Number(f.id)) : true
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
  // while the booking is accepted (unpaid) with nothing set. Task 5 rewrites this with preparePayment. authorizeAndFund then rebuilds and checks everything.
  await sql`
    update bookings set payer = ${who}, payment_info = jsonb_set(payment_info, '{payer}', to_jsonb(${who}::text)), updated_at = now()
    where id = ${b.id} and state = 'accepted' and payer is null and payment_info is not null and pending_tx is null`
  const r = await authorizeAndFund(code, founderXId, signature, who)
  return 'error' in r ? r : { ok: true }
}

/** The payer's USDC on the booking chain, in base units (6 decimals). The fake escrow has plenty. */
export async function usdcBalance(address: Address): Promise<bigint> {
  if (fakeEscrowOn()) return 1_000_000_000_000n
  const cfg = chainConfig()
  const pub = createPublicClient({ chain: cfg.chainId === 8453 ? base : baseSepolia, transport: http(cfg.rpcUrl) })
  try {
    return await pub.readContract({ address: cfg.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(address)] })
  } catch (e) {
    throw new Error(`usdc balance failed: ${redactedMessage(e)}`)
  }
}

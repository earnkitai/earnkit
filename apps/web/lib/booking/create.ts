import { createPublicClient, getAddress, http, isAddress, isHex, zeroAddress, type Address, type Hex } from 'viem'
import { base, baseSepolia } from 'viem/chains'
import { sql } from '../db'
import { now as clockNow } from '../clock'
import { liveCreatorByHandle } from '../creator'
import { normaliseHandle } from '../handle'
import { BAD_EMAIL, setEmailFor } from '../home'
import { chainConfig, currentChainId, fakeEscrowOn } from '../chain/config'
import { getEscrow } from '../chain/escrow'
import { erc20Abi } from '../chain/abi'
import { redactedMessage } from '../chain/errors'
import { buildPaymentInfo, cents, MAX_FEE_BPS, receiveAuthTypedData, type PaymentInfo } from '../chain/payment-info'
import { authorizeAndFund, authorizeChange, freeFirstUsed, getBooking, insertBooking } from './store'
import { feeCents, MIN_PRICE_CENTS, PENDING_MS, type Format } from './machine'
import { newCode, newSalt } from './code'

/**
 * Creating a booking and paying for it (Task 3).
 *
 * createBooking: checks the founder, the creator and the input, takes the price from the DB, builds the
 * PaymentInfo the founder signs (payer 0x0: the wallet is not known yet) with the same clock it inserts
 * the booking with, stores it, and returns the USDC ReceiveWithAuthorization typed data to sign.
 * submitSignature: the founder's connected wallet becomes the payer (once, only while nothing is set),
 * then authorizeAndFund does everything else. It is the only path to `funded`.
 */

export const MAX_BRIEF = 1000
const MAX_LINK = 500
/** Open (pending) payments one founder may have at a time. Each one expires after 30 minutes. */
const MAX_OPEN = 5

const SIGN_IN = 'Sign in again.'
const NOT_FOUND = 'Booking not found.'
const BAD_LINK = 'Use an https link.'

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

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/** A link the founder typed: https, no credentials, at most 500 characters. Null when blank. */
function cleanLink(raw: string | undefined): string | null | { error: string } {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s) return null
  if (s.length > MAX_LINK) return { error: BAD_LINK }
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return { error: BAD_LINK }
    return u.toString()
  } catch {
    return { error: BAD_LINK }
  }
}

export async function createBooking(
  founderXId: string,
  handle: string,
  format: string,
  brief: string,
  link?: string,
  email?: string,
  now: Date = clockNow(),
): Promise<Created | { error: string }> {
  if (format !== 'post' && format !== 'video' && format !== 'podcast') return { error: 'Pick a format.' }
  const text = typeof brief === 'string' ? brief.trim() : ''
  if (!text) return { error: 'Add a brief.' }
  if (text.length > MAX_BRIEF) return { error: 'Keep the brief under 1,000 characters.' }
  const url = cleanLink(link)
  if (url && typeof url === 'object') return url

  const [founder] = await sql`select id from creators where x_user_id = ${founderXId}`
  if (!founder) return { error: SIGN_IN }
  const h = normaliseHandle(typeof handle === 'string' ? handle : '')
  const [c] = h ? await sql`select id, payout_address from creators where handle_lc = ${h} and live = true` : []
  if (c && Number(c.id) === Number(founder.id)) return { error: "You can't book yourself." }
  // The same read the page shows its prices from (unset prices come from reach).
  const page = c ? await liveCreatorByHandle(h!) : null
  if (!c || !page) return { error: "They aren't taking bookings." }
  if (!c.payout_address || !isAddress(c.payout_address, { strict: false })) return { error: "They can't take bookings yet." }

  // Checked now, saved only once the booking exists (M1).
  const mail = typeof email === 'string' ? email.trim() : ''
  if (mail && (mail.length > 254 || !EMAIL.test(mail))) return { error: BAD_EMAIL }

  const [{ n }] = await sql`
    select count(*)::int as n from bookings
    where chain_id = ${currentChainId()} and founder_id = ${founder.id} and state = 'pending' and created_at > ${new Date(now.getTime() - PENDING_MS)}`
  if (n >= MAX_OPEN) return { error: 'Too many open payments. Try again in a few minutes.' }

  const priceCents = cents(page.prices[format as Format])
  // M7: never a price whose rounded fee could pass 10% of the total (the escrow's cap). Page prices are $20+.
  if (!Number.isSafeInteger(priceCents) || priceCents < MIN_PRICE_CENTS) return { error: "They can't take bookings yet." }
  const feeWaived = await firstIsFree(Number(founder.id))
  const salt = newSalt()
  // Same `now` as the insert: authorizeAndFund refuses a window that starts later than created_at.
  const pi = buildPaymentInfo({
    payer: zeroAddress,
    receiver: getAddress(c.payout_address),
    totalCents: priceCents + feeCents(priceCents, feeWaived),
    salt,
    now,
    maxFeeBps: feeWaived ? 0 : MAX_FEE_BPS,
  })
  let nonce: Hex
  try {
    nonce = await getEscrow().nonce(pi)
  } catch (e) {
    console.error(`booking: nonce read failed ${redactedMessage(e)}`)
    return { error: "Couldn't reach Base. Try again." }
  }
  const b = await insertBooking({
    code: newCode(),
    creatorId: Number(c.id),
    founderId: Number(founder.id),
    format: format as Format,
    brief: text,
    link: url,
    goCode: url ? newCode() : null,
    priceCents,
    salt: salt.toString(),
    paymentInfo: pi,
    feeWaived,
    now,
  })
  if (mail) {
    const r = await setEmailFor(founderXId, mail)
    if ('error' in r) console.error('booking: email not saved')
  }
  return { code: b.code, typedData: wire(receiveAuthTypedData(pi, nonce)), paymentInfo: wire(pi), feeWaived }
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
  // A higher approved price: the founder signed the stored re-authorization (same payer as before).
  if (b.state === 'change_requested') {
    const r = await authorizeChange(code, founderXId, signature, who)
    return 'error' in r ? r : { ok: true }
  }
  // The first wallet that pays becomes the payer, in the column and in the stored PaymentInfo, and only
  // while the booking is pending with nothing set. authorizeAndFund then rebuilds and checks everything.
  await sql`
    update bookings set payer = ${who}, payment_info = jsonb_set(payment_info, '{payer}', to_jsonb(${who}::text)), updated_at = now()
    where id = ${b.id} and state = 'pending' and payer is null and payment_info is not null and pending_tx is null`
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

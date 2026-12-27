import { createPublicClient, getAddress, http, isAddress, isAddressEqual, isHex, zeroAddress, type Address, type Hex } from 'viem'
import { base, baseSepolia } from 'viem/chains'
import { sql, operatorSql } from '../db'
import { now as clockNow } from '../clock'
import { chainConfig, currentChainId, fakeEscrowOn } from '../chain/config'
import { getEscrow } from '../chain/escrow'
import { redactedMessage } from '../chain/errors'
import { IN_FLIGHT } from '../chain/outbox'
import { buildPaymentInfo, receiveAuthTypedData, withZeroPayer, type PaymentInfo } from '../chain/payment-info'
import { authorizeAndFund, freeFirstUsed, getBooking, lockRow, storeLock } from './store'
import { feeCents, maxFeeBpsFor, nextOnClock, SIGN_MARGIN_MS, type Booking, type BookingLock } from './machine'
import { newSalt } from './code'
import { usdcBalance, wire, type Prepared } from './pay'
import { feeWaivedNow } from './quote'

/**
 * Lock it on yes (v7.3 Task 6). When the creator is live with a saved payout wallet, the founder may sign the
 * USDC ReceiveWithAuthorization at request time: receiver = that wallet, total = offer + fee (the free first
 * booking decided now), preApprovalExpiry = the reply deadline, authorizationExpiry = 45 days from signing. It is
 * kept in bookings.lock; nothing goes on chain before the yes.
 *
 * At the yes (acceptRequest), fundFromLock copies the lock into the payment columns and calls authorizeAndFund
 * with window 'lock': the same outbox, fee assert, free-first lock and state reads as pay after yes. Anything that
 * no longer matches (a counter, a new price, a new wallet, an expiring signature, a used waiver, a short balance,
 * or any failure) falls back to pay after yes: the row stays accepted with its 48h pay clock.
 * A call (v8.0) is never locked: it is always paid after the yes.
 */

const NOT_FOUND = 'Booking not found.'
const BUSY = 'Busy. Try again in a moment.'
const NO_BASE = "Couldn't reach Base. Try again."
const CANT = "This request can't be locked now. You pay after the yes."
export const LOCK_REFUSED = "That signature didn't check out. Your request is sent; pay after the yes."
/** ECDSA is 65 bytes; ERC-1271 and ERC-6492 (undeployed smart wallet) signatures are longer (as submitSignature). */
const MAX_SIGNATURE_HEX = 20_000

const isLockTimeout = (e: unknown) => (e as { code?: string } | null)?.code === '55P03'
const validCode = (code: unknown): code is string => typeof code === 'string' && /^[a-z2-7]{10}$/.test(code)

async function founderOf(b: Booking, founderXId: string): Promise<boolean> {
  const [f] = await sql`select id from creators where x_user_id = ${founderXId}`
  return !!f && Number(f.id) === b.founderId
}

function publicClient() {
  const cfg = chainConfig()
  return createPublicClient({ chain: cfg.chainId === 8453 ? base : baseSepolia, transport: http(cfg.rpcUrl) })
}

/**
 * The lock to sign on a request just sent. Founder only; the booking is requested (not to an unclaimed creator),
 * its reply clock has not run out, the creator is live with a saved payout wallet, and no lock is signed yet. A
 * still-unsigned lock is returned as is while it matches (same wallet, price and waiver, still signable); else a
 * new one is built and stored (unsigned).
 */
export async function prepareLock(code: string, founderXId: string, now: Date = clockNow()): Promise<Prepared | { error: string }> {
  if (!validCode(code)) return { error: NOT_FOUND }
  const found = await getBooking(code)
  if (!found || !(await founderOf(found, founderXId))) return { error: NOT_FOUND }
  let out: { lock: BookingLock } | { error: string }
  try {
    out = await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      const b = await lockRow(tx, code)
      if (!b) return { error: NOT_FOUND }
      if (b.format === 'call' || b.state !== 'requested' || b.unclaimed || !b.replyBy || nextOnClock(b, now)) return { error: CANT }
      if (b.lock?.signature) return { error: 'This request is already locked.' }
      const [c] = await tx`select live, payout_address from creators where id = ${b.creatorId}`
      if (!c || c.live !== true || !c.payout_address || !isAddress(String(c.payout_address), { strict: false })) return { error: CANT }
      const receiver = getAddress(String(c.payout_address))
      const pre = Math.floor(b.replyBy.getTime() / 1000)
      if (now.getTime() >= pre * 1000 - SIGN_MARGIN_MS) return { error: CANT }
      const waived = await feeWaivedNow(tx, b)

      const stored = b.lock
      if (
        stored &&
        isAddressEqual(stored.receiver, receiver) &&
        stored.priceCents === b.priceCents &&
        stored.feeWaived === waived &&
        stored.paymentInfo.preApprovalExpiry === pre
      )
        return { lock: stored }

      const fee = feeCents(b.priceCents, waived, b.format)
      const total = b.priceCents + fee
      const salt = newSalt()
      const pi = buildPaymentInfo({ payer: zeroAddress, receiver, totalCents: total, salt, now, maxFeeBps: maxFeeBpsFor(b.format, waived), preApprovalExpiry: pre })
      const lock: BookingLock = {
        paymentInfo: pi,
        salt: salt.toString(),
        priceCents: b.priceCents,
        feeWaived: waived,
        feeCents: fee,
        totalCents: total,
        receiver,
        replyBy: b.replyBy.toISOString(),
        signedAt: now.toISOString(),
        signature: null,
        payer: null,
      }
      await tx`update bookings set lock = ${tx.json(storeLock(lock) as never)}, updated_at = now() where id = ${b.id} and chain_id = ${currentChainId()}`
      await tx`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'lock_built', ${now}, ${tx.json({ feeWaived: waived, totalCents: total } as never)})`
      return { lock }
    })
  } catch (e) {
    if (isLockTimeout(e)) return { error: BUSY }
    console.error(`booking: lock prepare failed ${redactedMessage(e)}`)
    return { error: NO_BASE }
  }
  if ('error' in out) return out
  const zero = withZeroPayer(out.lock.paymentInfo)
  let nonce: Hex
  try {
    nonce = await getEscrow().nonce(zero)
  } catch (e) {
    console.error(`booking: lock nonce read failed ${redactedMessage(e)}`)
    return { error: NO_BASE }
  }
  return {
    typedData: wire(receiveAuthTypedData(zero, nonce)),
    paymentInfo: wire(zero),
    priceCents: out.lock.priceCents,
    feeCents: out.lock.feeCents,
    totalCents: out.lock.totalCents,
    feeWaived: out.lock.feeWaived,
    chainId: chainConfig().chainId,
  }
}

/**
 * The founder's signature on the lock. Founder, requested, before reply_by, the lock unsigned. Unless the fake
 * escrow is on, the signature is checked against the payer (ERC-1271 and ERC-6492 aware) before it is kept.
 * Nothing goes on chain. The signature is stored, never logged.
 */
export async function submitLock(code: string, founderXId: string, payer: Address, signature: Hex, now: Date = clockNow()): Promise<{ ok: true } | { error: string }> {
  if (!validCode(code)) return { error: NOT_FOUND }
  const b = await getBooking(code)
  if (!b || !(await founderOf(b, founderXId))) return { error: NOT_FOUND }
  if (typeof payer !== 'string' || !isAddress(payer, { strict: false }) || payer.toLowerCase() === zeroAddress)
    return { error: "That wallet address isn't valid." }
  if (typeof signature !== 'string' || !isHex(signature) || signature.length < 132 || signature.length > MAX_SIGNATURE_HEX)
    return { error: "The signature isn't valid. Try again." }
  const lock = b.lock
  if (b.format === 'call' || b.state !== 'requested' || !b.replyBy || now.getTime() >= b.replyBy.getTime() || !lock || lock.signature) return { error: CANT }
  const who = getAddress(payer)

  if (!fakeEscrowOn()) {
    let ok = false
    try {
      const zero = withZeroPayer(lock.paymentInfo)
      const td = receiveAuthTypedData(zero, await getEscrow().nonce(zero))
      ok = await publicClient().verifyTypedData({ address: who, ...td, message: { ...td.message, from: who }, signature })
    } catch (e) {
      console.error(`booking: lock signature check failed ${redactedMessage(e)}`)
      ok = false
    }
    if (!ok) return { error: LOCK_REFUSED }
  }

  // Only the lock that was checked: a rebuilt one (new salt) is not signed by this signature.
  const rows = await sql`
    update bookings set lock = lock || ${sql.json({ signature, payer: who } as never)}, updated_at = now()
    where id = ${b.id} and chain_id = ${currentChainId()} and state = 'requested' and reply_by > ${now}
      and lock is not null and lock->>'signature' is null and lock->>'salt' = ${lock.salt}
    returning id`
  if (!rows.length) return { error: CANT }
  await sql`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'lock_signed', ${now}, ${sql.json({ payer: who } as never)})`
  return { ok: true }
}

/**
 * in_flight: the authorize was sent and has no receipt yet (or landed after the error). It is not a fallback to
 * pay after yes: the copied payment stays, the booking waits on the tx, and the founder hears `locked_on_yes`
 * from the landing (store.ts fundLanded), or the lapse voids whatever is held.
 */
export type LockFallback = 'none' | 'countered' | 'price' | 'wallet' | 'expired' | 'waiver' | 'balance' | 'failed' | 'in_flight'

async function fellBack(bookingId: number, reason: LockFallback, now: Date): Promise<{ fallback: LockFallback }> {
  await sql`insert into booking_events (booking_id, kind, at, data) values (${bookingId}, 'lock_fallback', ${now}, ${sql.json({ reason } as never)})`
  return { fallback: reason }
}

/** Why a signed lock can't fund this accepted row now (null: it can, as far as the row says). */
function rowFallback(b: Booking, lock: BookingLock, now: Date): LockFallback | null {
  if (b.counter) return 'countered'
  if (b.priceCents !== lock.priceCents) return 'price'
  if (!b.receiver || !isAddressEqual(b.receiver, lock.receiver)) return 'wallet'
  if (now.getTime() >= lock.paymentInfo.preApprovalExpiry * 1000 - SIGN_MARGIN_MS) return 'expired'
  return null
}

/**
 * At the yes: funds an accepted request from its signed lock, or says why it falls back to pay after yes.
 * Checks (in order): a counter, the price, the receiver fixed at the yes against the signed one, the
 * pre-approval margin, the waiver, the payer's USDC. Then, under the row lock, the lock is copied into the
 * payment columns (payment_built_at = signedAt) and authorizeAndFund(window 'lock') runs: the only path to
 * funded. An authorize that may still land is 'in_flight' (nothing cleared). Any other error is 'failed'; when nothing of it is in flight or landed, the copied payment is cleared
 * so preparePayment builds a fresh one. One lock is used once: a recorded fallback is returned as is.
 */
export async function fundFromLock(code: string, now: Date = clockNow()): Promise<{ funded: true } | { fallback: LockFallback }> {
  try {
    return await fundFromLockInner(code, now)
  } catch (e) {
    console.error(`booking: lock fund failed ${redactedMessage(e)}`)
    const left = await clearCopied(code, now).catch(() => 'kept' as const)
    const reason: LockFallback = left === 'in_flight' ? 'in_flight' : 'failed'
    const b = await getBooking(code).catch(() => null)
    if (b) await fellBack(b.id, reason, now).catch(() => {})
    return { fallback: reason }
  }
}

async function fundFromLockInner(code: string, now: Date): Promise<{ funded: true } | { fallback: LockFallback }> {
  if (!validCode(code)) return { fallback: 'none' }
  const b = await getBooking(code)
  const lock = b?.lock
  if (!b || b.format === 'call' || !lock?.signature || !lock.payer || b.unclaimed) return { fallback: 'none' }
  if (b.fundedAt && b.salt === lock.salt) return { funded: true }
  if (b.state !== 'accepted') return { fallback: 'none' }
  const [seen] = await sql`select data from booking_events where booking_id = ${b.id} and kind = 'lock_fallback' order by id desc limit 1`
  if (seen) return { fallback: (seen.data?.reason as LockFallback) ?? 'failed' }

  const early = rowFallback(b, lock, now)
  if (early) return fellBack(b.id, early, now)
  if (lock.feeWaived && (await freeFirstUsed(sql, b.founderId, b.id))) return fellBack(b.id, 'waiver', now)
  let have: bigint
  try {
    have = await usdcBalance(lock.payer)
  } catch (e) {
    console.error(`booking: lock balance read failed ${redactedMessage(e)}`)
    return fellBack(b.id, 'failed', now)
  }
  if (have < lock.paymentInfo.maxAmount) return fellBack(b.id, 'balance', now)

  const [f] = await sql`select x_user_id from creators where id = ${b.founderId}`
  if (!f) return fellBack(b.id, 'failed', now)
  const payer = getAddress(lock.payer)
  const pi: PaymentInfo = { ...lock.paymentInfo, payer }

  // Under the row lock: the row is still the one checked, and no other payment is on it.
  let copied: LockFallback | null
  try {
    copied = await sql.begin(async (tx) => {
      await tx`set local lock_timeout = '5s'`
      const r = await lockRow(tx, code)
      if (!r || r.state !== 'accepted' || r.pendingTx) return 'failed' as const
      const again = rowFallback(r, lock, now)
      if (again) return again
      if (r.paymentInfo && r.salt !== lock.salt) return 'failed' as const
      if (!r.paymentInfo) {
        const row = { ...pi, maxAmount: pi.maxAmount.toString(), salt: pi.salt.toString() }
        await tx`
          update bookings set payment_info = ${tx.json(row as never)}, salt = ${lock.salt}, fee_cents = ${lock.feeCents}, total_cents = ${lock.totalCents},
            fee_waived = ${lock.feeWaived}, payment_built_at = ${new Date(lock.signedAt)}, payer = ${payer}, updated_at = now()
          where id = ${r.id} and chain_id = ${currentChainId()}`
        await tx`insert into booking_events (booking_id, kind, at, data) values (${r.id}, 'lock_applied', ${now}, ${tx.json({ feeWaived: lock.feeWaived, totalCents: lock.totalCents } as never)})`
      }
      return null
    })
  } catch (e) {
    if (!isLockTimeout(e)) throw e
    copied = 'failed'
  }
  if (copied) return fellBack(b.id, copied, now)

  const r = await authorizeAndFund(code, String(f.x_user_id), lock.signature, payer, now, { window: 'lock' })
  if (!('error' in r)) return { funded: true }
  const left = await clearCopied(code, now)
  return fellBack(b.id, left === 'in_flight' ? 'in_flight' : 'failed', now)
}

/**
 * After a failed fund from the lock: the copied payment is cleared (payment_info, salt, payer) so preparePayment
 * builds a fresh one, but only while the row is accepted with the lock's salt, nothing is pending, and the outbox
 * has no authorize for that salt (any status: one that may land or did land is never cleared under).
 */
async function clearCopied(code: string, now: Date): Promise<'cleared' | 'in_flight' | 'kept'> {
  return sql.begin(async (tx) => {
    await tx`set local lock_timeout = '5s'`
    const r = await lockRow(tx, code)
    if (!r || !r.lock || r.salt !== r.lock.salt) return 'kept' as const
    // Funded meanwhile, or an authorize of this salt that may still land (or did): the booking waits on it.
    if (r.fundedAt || r.pendingTx) return 'in_flight' as const
    if (r.state !== 'accepted') return 'kept' as const
    const rows = await operatorSql`
      select status from operator_txs
      where chain_id = ${currentChainId()} and booking_id = ${r.id} and op = 'authorize' and call->'args'->0->'salt'->>'$n' = ${r.lock.salt}`
    if (rows.some((x) => [...IN_FLIGHT, 'needs_owner', 'landed'].includes(String(x.status)))) return 'in_flight' as const
    // A reverted or dropped one: nothing was collected, but the payment is not cleared under any recorded authorize
    // (preparePayment rebuilds it anyway: a payer set by a failed try is never kept).
    if (rows.length) return 'kept' as const
    await tx`update bookings set payment_info = null, salt = null, payer = null, updated_at = now() where id = ${r.id} and chain_id = ${currentChainId()}`
    await tx`insert into booking_events (booking_id, kind, at, data) values (${r.id}, 'lock_cleared', ${now}, ${tx.json({} as never)})`
    return 'cleared' as const
  }) as Promise<'cleared' | 'in_flight' | 'kept'>
}

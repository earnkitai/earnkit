import { parseGwei, type Hex } from 'viem'
import { operatorSql } from '../db'
import { fromJson, operatorCall, toJson, type EscrowCall, type OperatorCall } from './call'
import { currentChainId } from './config'
import { getEscrow, type Fees } from './escrow'
import { EscrowError, type TxReceiptStatus } from './errors'

/**
 * The operator transaction outbox (kit.operator_txs). The ONLY path that sends operator transactions.
 *
 * Write-ahead: simulate, then under one advisory lock allocate the nonce, sign locally and record the
 * row (hash and raw), commit, and only then broadcast. Any error after the commit still leaves the hash
 * and nonce recorded, so a lost broadcast response can never lead to a second nonce for the same write.
 *
 * Nonces: max(the chain's confirmed nonce, the highest nonce in the outbox + 1). A nonce the outbox holds
 * is never given out again, so no other write can take a slot one of ours may still land in.
 *
 * Resolution (resolveOperatorTx), per row: any hash with a success receipt -> landed; any reverted ->
 * reverted; no receipt and the slot used -> needs_owner (should be impossible: only we use our nonces);
 * no receipt, slot open, our nonce next, 30 minutes since the last send -> replace: same call, same
 * nonce, fees max(1.25x our highest, current estimate), at most KIT_MAX_FEE_GWEI and 3 replacements.
 * Over the cap or the limit, a replacement that cannot be signed, or one the node calls underpriced ->
 * needs_owner, and nothing more is sent for that row. A replacement whose broadcast fails for a transient
 * reason (RPC trouble) stays recorded and is resent on each of the next reads, at most MAX_BROADCAST_RETRIES
 * times, then needs_owner.
 *
 * Every row carries the booking transition it completes (intent), so a landed write can be completed from
 * chain state even if the booking lost track of it (store.ts).
 *
 * Locks: the chain's confirmed nonce is read before the advisory lock (a stale value is safe: the outbox's
 * own max covers our sends). The pool has lock_timeout 5s, so a held lock fails with 55P03, never a hang.
 *
 * Rows are written on their own pool (operatorSql), never inside a booking transaction: the commit must
 * happen before broadcast, whatever the caller's transaction does later.
 *
 * Chains: nonces are per chain. Every row stores chain_id, the key is (chain_id, nonce), and every query
 * here reads and moves only the running chain's rows (currentChainId).
 */

export type TxStatus = 'signed' | 'sent' | 'landed' | 'reverted' | 'dropped' | 'needs_owner'
/** The booking transition a write completes: pending_tx without op and attempts (dates as ISO strings). */
/** The effects a write can complete: authorize (pay), capture, void, and void_rest (the remainder after a capture). */
export type TxEffect = 'authorize' | 'capture' | 'void' | 'void_rest'
export type TxIntent = { effect: TxEffect; to: string | null; kind: string; patch: Record<string, unknown>; data: Record<string, unknown> }

export type OperatorTx = {
  nonce: number
  bookingId: number
  op: EscrowCall['op']
  call: OperatorCall
  hashes: Hex[]
  rawLast: Hex
  maxFee: bigint
  prioFee: bigint
  gas: bigint
  replacements: number
  /** Failed broadcasts of the latest replacement (raw_last) since it was signed. */
  broadcastFails: number
  status: TxStatus
  note: string | null
  landedHash: Hex | null
  sentAt: Date
  intent: TxIntent | null
}
/** A write the node may still mine. */
export const IN_FLIGHT: readonly TxStatus[] = ['signed', 'sent']
/** Rows a resolution still looks at (needs_owner only reads receipts: it may still land). */
const UNRESOLVED: readonly TxStatus[] = ['signed', 'sent', 'needs_owner']

export const REPLACE_AFTER_MS = 30 * 60_000
export const MAX_REPLACEMENTS = 3
/** Resends of a replacement whose broadcast failed for a transient reason, one per read. */
export const MAX_BROADCAST_RETRIES = 3
const POLL_MS = 1000

/** KIT_MAX_FEE_GWEI (default 1 gwei): no operator tx is ever signed with a higher max fee per gas. */
export function maxFeeCap(): bigint {
  const raw = process.env.KIT_MAX_FEE_GWEI?.trim()
  if (raw && /^\d+(\.\d+)?$/.test(raw)) {
    const v = parseGwei(raw)
    if (v > 0n) return v
  }
  return parseGwei('1')
}

type Row = Record<string, any>
function toTx(r: Row): OperatorTx {
  return {
    nonce: Number(r.nonce),
    bookingId: Number(r.booking_id),
    op: r.op,
    call: fromJson<OperatorCall>(r.call_text),
    hashes: r.hashes as Hex[],
    rawLast: r.raw_last as Hex,
    maxFee: BigInt(r.max_fee),
    prioFee: BigInt(r.prio_fee),
    gas: BigInt(r.gas),
    replacements: r.replacements,
    broadcastFails: Number(r.broadcast_fails ?? 0),
    status: r.status,
    note: r.note,
    landedHash: r.landed_hash,
    sentAt: r.sent_at,
    intent: (r.intent ?? null) as TxIntent | null,
  }
}

export async function getOperatorTx(nonce: number): Promise<OperatorTx | null> {
  const [r] = await operatorSql`select *, call::text as call_text from operator_txs where chain_id = ${currentChainId()} and nonce = ${nonce}`
  return r ? toTx(r) : null
}

/** A booking's rows still to resolve, plus the one its pending intent points at (whatever its status). */
export async function txsToResolve(bookingId: number, pendingNonce: number | null): Promise<OperatorTx[]> {
  const rows = await operatorSql`
    select *, call::text as call_text from operator_txs
    where chain_id = ${currentChainId()} and booking_id = ${bookingId} and (status in ('signed', 'sent', 'needs_owner') or nonce = ${pendingNonce ?? -1})
    order by nonce`
  return rows.map(toTx)
}

/** This booking's landed rows that carry an intent (store.ts completes any the booking lost track of). */
export async function landedWithIntent(bookingId: number): Promise<OperatorTx[]> {
  const rows = await operatorSql`
    select *, call::text as call_text from operator_txs
    where chain_id = ${currentChainId()} and booking_id = ${bookingId} and status = 'landed' and intent is not null
    order by nonce`
  return rows.map(toTx)
}

/** Postgres lock_timeout (55P03): someone else holds the lock; nothing was done. */
export const isLockTimeout = (e: unknown) => (e as { code?: string } | null)?.code === '55P03'

/**
 * A broadcast failure worth retrying: RPC trouble (not an EscrowError, or timeout or unknown). An underpriced
 * replacement is final: resending the same raw can't help.
 */
function transientBroadcast(e: unknown): boolean {
  if (!(e instanceof EscrowError)) return !/underpriced/i.test(e instanceof Error ? e.message : String(e))
  if (e.code === 'underpriced') return false
  return (e.code === 'timeout' || e.code === 'unknown') && !/underpriced/i.test(e.message)
}

function logFailure(what: string, nonce: number, e: unknown) {
  const code = e instanceof EscrowError ? e.code : 'unknown'
  console.error('[outbox]', what, nonce, e instanceof Error ? e.constructor.name : typeof e, code)
}

async function setStatus(nonce: number, status: TxStatus, extra: { hash?: Hex; note?: string } = {}) {
  await operatorSql`
    update operator_txs set status = ${status}, landed_hash = coalesce(${extra.hash ?? null}, landed_hash),
      note = coalesce(${extra.note ?? null}, note), updated_at = now()
    where chain_id = ${currentChainId()} and nonce = ${nonce} and status in ('signed', 'sent', 'needs_owner')`
}

async function needsOwner(nonce: number, note: string) {
  console.error('[outbox] needs_owner', nonce, note)
  await operatorSql`
    update operator_txs set status = 'needs_owner', note = ${note}, updated_at = now()
    where chain_id = ${currentChainId()} and nonce = ${nonce} and status in ('signed', 'sent')`
}

/** Broadcasts a recorded raw tx. Never throws: the row already holds its hash, the receipt decides. */
async function broadcast(nonce: number, raw: Hex): Promise<boolean> {
  try {
    await getEscrow().broadcast(raw)
  } catch (e) {
    logFailure('broadcast failed', nonce, e)
    return false
  }
  await operatorSql`update operator_txs set status = 'sent', updated_at = now() where chain_id = ${currentChainId()} and nonce = ${nonce} and status = 'signed'`.catch(() => {})
  return true
}

type Receipts = { landed: Hex | null; reverted: Hex | null; unknown: boolean }
async function receipts(hashes: Hex[]): Promise<Receipts> {
  const out: Receipts = { landed: null, reverted: null, unknown: false }
  for (const h of hashes) {
    let r: TxReceiptStatus
    try {
      r = await getEscrow().receipt(h)
    } catch {
      out.unknown = true
      continue
    }
    if (r === 'success') return { ...out, landed: h }
    if (r === 'reverted') out.reverted = h
  }
  return out
}

/** Marks the row landed or reverted from receipts. True when it did. */
async function settleByReceipt(nonce: number, r: Receipts): Promise<boolean> {
  if (r.landed) await setStatus(nonce, 'landed', { hash: r.landed })
  else if (r.reverted) await setStatus(nonce, 'reverted', { hash: r.reverted })
  else return false
  return true
}

export type SendResult = { nonce: number; hash: Hex; status: 'landed' | 'reverted' | 'pending' }

/**
 * Sends one operator write for a booking: simulate (a definite refusal throws its EscrowError and
 * nothing is recorded), allocate the nonce, sign, record, commit, broadcast, then wait for the receipt
 * (escrow.receiptWaitMs). Errors before the commit throw (nothing was signed and recorded); after it,
 * nothing throws: the result is landed, reverted or pending, always with the hash and nonce.
 */
export async function sendOperatorTx(bookingId: number, call: EscrowCall, now: Date, intent: TxIntent | null = null): Promise<SendResult> {
  const escrow = getEscrow()
  const c = operatorCall(call)
  const { gas, fees } = await escrow.prepare(c)
  if (fees.maxFeePerGas > maxFeeCap()) throw new EscrowError('unknown', 'network fee is above KIT_MAX_FEE_GWEI; not sent')
  const fee: Fees = { maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas > fees.maxFeePerGas ? fees.maxFeePerGas : fees.maxPriorityFeePerGas }
  // Read before the lock, so a slow node never holds it. Stale is safe: max+1 below covers our own sends.
  const chain = await escrow.confirmedNonce()
  const chainId = currentChainId()
  const t = await operatorSql.begin(async (db) => {
    await db`select pg_advisory_xact_lock(hashtext('kit.operator_txs'))`
    const [m] = await db`select max(nonce) as n from operator_txs where chain_id = ${chainId}`
    const nonce = Math.max(chain, m.n === null ? 0 : Number(m.n) + 1)
    const { raw, hash } = await escrow.sign(c, { nonce, gas, fees: fee })
    await db`
      insert into operator_txs (chain_id, nonce, booking_id, op, call, hashes, raw_last, max_fee, prio_fee, gas, status, sent_at, intent)
      values (${chainId}, ${nonce}, ${bookingId}, ${call.op}, ${db.json(JSON.parse(toJson(c)))}, ${db.array([hash])}, ${raw},
        ${fee.maxFeePerGas.toString()}, ${fee.maxPriorityFeePerGas.toString()}, ${gas.toString()}, 'signed', ${now},
        ${intent ? db.json(intent as never) : null})`
    return { nonce, hash, raw }
  })
  const ok = await broadcast(t.nonce, t.raw)
  const deadline = Date.now() + (ok ? escrow.receiptWaitMs() : 0)
  for (;;) {
    const r = await receipts([t.hash])
    if (await settleByReceipt(t.nonce, r)) return { nonce: t.nonce, hash: t.hash, status: r.landed ? 'landed' : 'reverted' }
    if (Date.now() >= deadline) return { nonce: t.nonce, hash: t.hash, status: 'pending' }
    await new Promise((res) => setTimeout(res, POLL_MS))
  }
}

const bump = (x: bigint) => (x * 125n + 99n) / 100n
const maxOf = (a: bigint, b: bigint) => (a > b ? a : b)

/** Same call, same nonce, higher fees; recorded before it is broadcast. */
async function replace(tx: OperatorTx, now: Date): Promise<void> {
  const escrow = getEscrow()
  if (tx.replacements >= MAX_REPLACEMENTS) return needsOwner(tx.nonce, 'max_replacements')
  // Our highest fees so far are on the row (each replacement is above the one before).
  let maxFee = bump(tx.maxFee)
  let prio = bump(tx.prioFee)
  try {
    const est = await escrow.estimateFees()
    maxFee = maxOf(maxFee, est.maxFeePerGas)
    prio = maxOf(prio, est.maxPriorityFeePerGas)
  } catch {
    // 1.25x our own is enough to replace; the estimate only raises it
  }
  if (prio > maxFee) prio = maxFee
  if (maxFee > maxFeeCap()) return needsOwner(tx.nonce, 'fee_cap')
  let signed: { raw: Hex; hash: Hex } | null
  try {
    signed = await operatorSql.begin(async (db) => {
      const [r] = await db`select status, replacements from operator_txs where chain_id = ${currentChainId()} and nonce = ${tx.nonce} for update`
      if (!r || !IN_FLIGHT.includes(r.status) || r.replacements !== tx.replacements) return null // someone else moved it
      const s = await escrow.sign(tx.call, { nonce: tx.nonce, gas: tx.gas, fees: { maxFeePerGas: maxFee, maxPriorityFeePerGas: prio } })
      await db`
        update operator_txs set hashes = array_append(hashes, ${s.hash}::text), raw_last = ${s.raw}, max_fee = ${maxFee.toString()},
          prio_fee = ${prio.toString()}, replacements = replacements + 1, broadcast_fails = 0, status = 'signed',
          sent_at = ${now}, updated_at = now()
        where chain_id = ${currentChainId()} and nonce = ${tx.nonce}`
      return s
    })
  } catch (e) {
    if (isLockTimeout(e)) return // someone else is moving this row; the next read looks again
    logFailure('replacement not signed', tx.nonce, e)
    return needsOwner(tx.nonce, 'replace_failed')
  }
  if (!signed) return
  if (await sendReplacement(tx.nonce, signed.raw, 0)) await settleByReceipt(tx.nonce, await receipts([...tx.hashes, signed.hash]))
}

/**
 * Broadcasts a recorded replacement. `fails` is how many broadcasts of it failed before. A transient failure
 * is counted and left for the next read (the row stays signed); the one after MAX_BROADCAST_RETRIES retries,
 * an underpriced answer, or any other definite refusal is needs_owner. True when the node took it.
 */
async function sendReplacement(nonce: number, raw: Hex, fails: number): Promise<boolean> {
  try {
    await getEscrow().broadcast(raw)
  } catch (e) {
    logFailure('replacement not sent', nonce, e)
    if (!transientBroadcast(e) || fails >= MAX_BROADCAST_RETRIES) {
      await needsOwner(nonce, 'replace_failed')
      return false
    }
    await operatorSql`
      update operator_txs set broadcast_fails = ${fails + 1}, updated_at = now()
      where chain_id = ${currentChainId()} and nonce = ${nonce} and status in ('signed', 'sent') and raw_last = ${raw}`
    return false
  }
  await operatorSql`
    update operator_txs set status = 'sent', broadcast_fails = 0, updated_at = now()
    where chain_id = ${currentChainId()} and nonce = ${nonce} and status in ('signed', 'sent') and raw_last = ${raw}`
  return true
}

/**
 * Moves one row as far as the chain allows and returns it. Never sends a new nonce. Lookup errors leave
 * the row as it is (never a guess). `now` is the caller's clock (the 30-minute replacement rule).
 */
export async function resolveOperatorTx(nonce: number, now: Date, depth = 0): Promise<OperatorTx> {
  const reload = async () => (await getOperatorTx(nonce))!
  const tx = await reload()
  // In case the node lost it (a known tx is fine), then look at the receipt once more.
  const rebroadcast = async () => {
    // A replacement the node has not taken yet is resent with its count; anything else as before.
    const ok = tx.broadcastFails > 0 ? await sendReplacement(nonce, tx.rawLast, tx.broadcastFails) : await broadcast(nonce, tx.rawLast)
    if (ok) await settleByReceipt(nonce, await receipts(tx.hashes))
    return reload()
  }
  if (!UNRESOLVED.includes(tx.status)) return tx
  const escrow = getEscrow()
  const r = await receipts(tx.hashes)
  if (await settleByReceipt(nonce, r)) return reload()
  if (r.unknown || tx.status === 'needs_owner') return tx
  let confirmed: number
  try {
    confirmed = await escrow.confirmedNonce()
  } catch {
    return tx
  }
  if (confirmed > nonce) {
    // The slot is used. Only the outbox uses our nonces, so one of ours must have landed: look once more.
    const again = await receipts(tx.hashes)
    if (await settleByReceipt(nonce, again)) return reload()
    if (again.unknown) return tx
    await needsOwner(nonce, 'dropped')
    return reload()
  }
  if (confirmed < nonce) {
    // An earlier tx of ours holds the queue: move that one (its booking completes on its own next read).
    if (depth === 0 && (await getOperatorTx(confirmed))) await resolveOperatorTx(confirmed, now, 1)
    return rebroadcast()
  }
  // A replacement still waiting to reach the node is resent (counted), never replaced again.
  if (tx.broadcastFails > 0 || now.getTime() - tx.sentAt.getTime() < REPLACE_AFTER_MS) return rebroadcast()
  await replace(tx, now)
  return reload()
}

/** A needs_owner tx the chain proved can never land (escrow.neverLanded): dropped without the owner. */
export async function dropProven(nonce: number): Promise<void> {
  await operatorSql`
    update operator_txs set status = 'dropped', note = coalesce(note, '') || ' chain:dropped', updated_at = now()
    where chain_id = ${currentChainId()} and nonce = ${nonce} and status = 'needs_owner'`
}

export type DropResult = { ok: true } | { error: 'not_waiting' | 'may_land' | 'landed' | 'unreachable' }

/**
 * The owner's ruling that a needs_owner tx will never land (admin "Mark tx dropped"). Allowed only when the
 * chain proves it: the operator's confirmed nonce is past this row's (its slot is used), and none of its
 * hashes has a receipt (so the slot went to something else). A receipt means it landed or reverted: the row
 * is resolved by receipt instead. Any read error refuses. The booking then re-runs its intent (tx_dropped).
 */
export async function markDropped(nonce: number): Promise<DropResult> {
  const c = await checkDrop(nonce, true)
  if ('error' in c) return c
  const done = await operatorSql`
    update operator_txs set status = 'dropped', note = coalesce(note, '') || ' owner:dropped', updated_at = now()
    where chain_id = ${currentChainId()} and nonce = ${nonce} and status = 'needs_owner' returning nonce`
  return done.length ? { ok: true } : { error: 'not_waiting' }
}

/** The same check markDropped runs, read only (the admin page shows "Mark tx dropped" only when it is ok). */
export async function dropEligible(nonce: number): Promise<DropResult> {
  return checkDrop(nonce, false)
}

/** markDropped's rule. `settle`: a receipt found resolves the row by it (markDropped); the admin list only reads. */
async function checkDrop(nonce: number, settle: boolean): Promise<DropResult> {
  const tx = await getOperatorTx(nonce)
  if (!tx || tx.status !== 'needs_owner') return { error: 'not_waiting' }
  let confirmed: number
  try {
    confirmed = await getEscrow().confirmedNonce()
  } catch {
    return { error: 'unreachable' }
  }
  if (confirmed <= nonce) return { error: 'may_land' }
  const r = await receipts(tx.hashes)
  if (r.unknown) return { error: 'unreachable' }
  if (r.landed || r.reverted) {
    if (settle) await settleByReceipt(nonce, r)
    return { error: 'landed' }
  }
  return { ok: true }
}

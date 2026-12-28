import { hexToString, isAddressEqual, keccak256, toHex, zeroAddress, type Address, type Hex } from 'viem'
import { chainConfig } from './config'
import { now as clockNow } from '../clock'
import { paymentInfoHash, withZeroPayer, type PaymentInfo } from './payment-info'
import { EscrowError, type EscrowState, type TxReceiptStatus } from './errors'
import { fromJson, operatorCall, toJson, type EscrowCall, type OperatorCall } from './call'
import type { Escrow, Fees } from './escrow'

/**
 * In-memory escrow for tests and e2e (KIT_FAKE_ESCROW=1, never in production; see getEscrow).
 * State is keyed by salt and follows the v1.1.0 contract rules we rely on, including its expiry and
 * fee receiver checks. "now" is lib/clock now() unless a test injects one with setClock.
 *
 * It is a faithful single-sender mempool:
 * - the chain keeps a confirmed nonce; a tx mines only when its nonce equals it, higher nonces queue;
 * - a tx mines at once (automine) unless its nonce is held (slowNext); a held nonce blocks every later one;
 * - a same-nonce tx needs fees at least 1.1x (else "replacement transaction underpriced"); both stay
 *   minable, but only one of them can ever be mined, and the other never gets a receipt;
 * - the state change applies at mine time, against the state then: a tx the contract would refuse
 *   then is mined as reverted;
 * - a known tx or a used nonce on broadcast returns normally, like the real escrow;
 * - lostResponseNext: the node takes the tx, but the broadcast call throws.
 * It also keeps USDC balances (payer, receiver, fee receiver) so tests can check where money went.
 */
type Op = 'authorize' | 'capture' | 'void'
type Failable = Op | 'state' | 'broadcast' | 'sign' | 'nonce' | 'fees'
/** A write attempt (prepare), with the old args shape: capture [amount, fee], authorize [signature], void []. */
type Call = { op: Op; salt: string; args: unknown[] }
type Sent = { op: Op; salt: string; nonce: number; hash: Hex; maxFeePerGas: bigint; args: unknown[] }
type Mined = { op: Op; salt: string; nonce: number; hash: Hex; status: 'success' | 'reverted' }
type Pooled = { op: Op; salt: string; nonce: number; call: OperatorCall; fees: Fees; seq: number }
type Raw = { nonce: number; gas: bigint; fees: Fees; call: OperatorCall }

const DEFAULT_FEES: Fees = { maxFeePerGas: 10_000_000n, maxPriorityFeePerGas: 1_000_000n } // 0.01 / 0.001 gwei

/**
 * One fake chain per process. Next bundles route handlers and server actions separately (each gets its own
 * copy of this module), so the state lives on globalThis: the daily sweep route sees the authorizations the
 * pay action made, as one real chain would.
 */
type Shared = {
  store: Map<string, EscrowState>
  calls: Call[]
  sent: Sent[]
  mined: Mined[]
  failing: Map<Failable, { error: Error; times: number }>
  slow: Set<Op>
  held: Set<number>
  receipts: Map<Hex, TxReceiptStatus>
  pool: Map<Hex, Pooled>
  balances: Map<string, bigint>
  /** A payer's USDC wallet balance as usdcBalance reads it (setUsdcBalance); unset: plenty. */
  wallets?: Map<string, bigint>
  v: { fees: Fees; confirmed: number; seq: number; lostResponses: number; clock: (() => Date) | null; staleView?: ((s: EscrowState) => EscrowState) | null }
}
const SHARED = Symbol.for('earnkit.fakeEscrow')
const g = globalThis as unknown as Record<symbol, Shared | undefined>
const S: Shared = (g[SHARED] ??= {
  store: new Map(),
  calls: [],
  sent: [],
  mined: [],
  failing: new Map(),
  slow: new Set(),
  held: new Set(),
  receipts: new Map(),
  pool: new Map(),
  balances: new Map(),
  v: { fees: { ...DEFAULT_FEES }, confirmed: 0, seq: 0, lostResponses: 0, clock: null, staleView: null },
})
S.wallets ??= new Map()
const { store, calls, sent, mined, failing, slow, held, receipts, pool, balances } = S
const wallets = S.wallets

/** The fake's USDC wallet balance of `a` (pay.ts usdcBalance with the fake escrow): plenty unless a test set it. */
export function fakeUsdcBalance(a: Address): bigint {
  return wallets.get(a.toLowerCase()) ?? 1_000_000_000_000n
}
const V = S.v

/** Throws the queued failure for `op`, if any. */
function failIfQueued(op: Failable) {
  const f = failing.get(op)
  if (!f) return
  if (--f.times <= 0) failing.delete(op)
  throw f.error
}
function nowS(): number {
  return Math.floor((V.clock ?? clockNow)().getTime() / 1000)
}
function key(pi: PaymentInfo) {
  return pi.salt.toString()
}
function readKey(k: string): EscrowState {
  return { ...(store.get(k) ?? { collected: false, capturable: 0n, refundable: 0n }) }
}
function addBalance(a: Address, d: bigint) {
  const k = a.toLowerCase()
  balances.set(k, (balances.get(k) ?? 0n) + d)
}
function oldArgs(c: OperatorCall): unknown[] {
  if (c.fn === 'authorize') return [c.args[3]]
  if (c.fn === 'capture') return [c.args[1], c.args[2]]
  return []
}

/**
 * The contract's checks and effect for `c` against state `s` at time now. Throws the EscrowError the real
 * simulation would map to. `move` is the money it moves, applied only when mined.
 */
function run(c: OperatorCall, s: EscrowState): { next: EscrowState; move: () => void } {
  const pi = c.args[0]
  if (c.fn === 'authorize') {
    const amount = c.args[1]
    if (s.collected) throw new EscrowError('already_collected', 'payment already collected')
    if (nowS() >= pi.preApprovalExpiry) throw new EscrowError('reverted', 'escrow refused: AfterPreApprovalExpiry')
    if (amount <= 0n) throw new EscrowError('bad_amount', 'escrow refused: ZeroAmount')
    if (amount > pi.maxAmount) throw new EscrowError('bad_amount', 'escrow refused: ExceedsMaxAmount')
    return { next: { collected: true, capturable: amount, refundable: 0n }, move: () => addBalance(pi.payer, -amount) }
  }
  if (c.fn === 'capture') {
    const [, amount, fee, feeReceiver] = c.args
    if (amount <= 0n) throw new EscrowError('bad_amount', 'amount must be above zero')
    if (nowS() >= pi.authorizationExpiry) throw new EscrowError('reverted', 'escrow refused: AfterAuthorizationExpiry')
    if (amount > s.capturable) throw new EscrowError('nothing_capturable', 'nothing capturable for that amount')
    const minFee = (amount * BigInt(pi.minFeeBps)) / 10_000n
    const maxFee = (amount * BigInt(pi.maxFeeBps)) / 10_000n
    if (fee < minFee || fee > maxFee) throw new EscrowError('bad_amount', 'fee out of range')
    if (fee > 0n && isAddressEqual(feeReceiver, zeroAddress)) throw new EscrowError('reverted', 'escrow refused: ZeroFeeReceiver (a fee needs a fee receiver)')
    return {
      next: { collected: true, capturable: s.capturable - amount, refundable: s.refundable + amount },
      move: () => {
        addBalance(pi.receiver, amount - fee)
        addBalance(feeReceiver, fee)
      },
    }
  }
  if (s.capturable === 0n) throw new EscrowError('nothing_capturable', 'nothing to void')
  return { next: { ...s, capturable: 0n }, move: () => addBalance(pi.payer, s.capturable) }
}

function encodeRaw(r: Raw): Hex {
  return toHex(toJson(r))
}
function decodeRaw(raw: Hex): Raw {
  return fromJson<Raw>(hexToString(raw))
}

/** Mines `hash` (its nonce must be the confirmed one): every other tx with that nonce is gone for good. */
function mineTx(hash: Hex, forceRevert = false) {
  const t = pool.get(hash)!
  for (const [h, o] of pool) if (o.nonce === t.nonce) pool.delete(h)
  held.delete(t.nonce)
  V.confirmed = t.nonce + 1
  let status: 'success' | 'reverted' = 'reverted'
  if (!forceRevert) {
    try {
      const r = run(t.call, readKey(t.salt))
      store.set(t.salt, r.next)
      r.move()
      status = 'success'
    } catch {
      // the contract refuses it now: mined, reverted, nothing moves
    }
  }
  receipts.set(hash, status)
  mined.push({ op: t.op, salt: t.salt, nonce: t.nonce, hash, status })
}

/** The newest tx waiting at the confirmed nonce (a replacement over its original), if any. */
function next(): Hex | null {
  let best: [Hex, Pooled] | null = null
  for (const e of pool) if (e[1].nonce === V.confirmed && (!best || e[1].seq > best[1].seq)) best = e
  return best ? best[0] : null
}

function automine() {
  for (let h = next(); h && !held.has(V.confirmed); h = next()) mineTx(h)
}

export const fakeEscrow: Escrow = {
  async nonce(pi) {
    return paymentInfoHash(withZeroPayer(pi), chainConfig().chainId)
  },
  async hash(pi) {
    return paymentInfoHash(pi, chainConfig().chainId)
  },
  async state(pi) {
    failIfQueued('state')
    const s = readKey(key(pi))
    return V.staleView ? V.staleView(s) : s
  },
  async neverLanded(pi, nonce) {
    const seen = await fakeEscrow.state(pi)
    // A node that is behind on this payment is behind on the nonce too: it answers from an older block.
    if (seen.collected !== readKey(key(pi)).collected) return false
    return !seen.collected && V.confirmed > nonce
  },
  async receipt(hash) {
    return receipts.get(hash) ?? 'pending'
  },
  async confirmedNonce() {
    failIfQueued('nonce')
    return V.confirmed
  },
  async estimateFees() {
    failIfQueued('fees')
    return { ...V.fees }
  },
  async prepare(call) {
    const op = call.fn
    calls.push({ op, salt: key(call.args[0]), args: oldArgs(call) })
    failIfQueued(op)
    run(call, readKey(key(call.args[0]))) // the simulation: a refusal sends nothing
    return { gas: 100_000n, fees: { ...V.fees } }
  },
  async sign(call, tx) {
    failIfQueued('sign')
    const raw = encodeRaw({ nonce: tx.nonce, gas: tx.gas, fees: tx.fees, call })
    return { raw, hash: keccak256(raw) }
  },
  async broadcast(raw) {
    failIfQueued('broadcast')
    const r = decodeRaw(raw)
    const hash = keccak256(raw)
    if (receipts.has(hash) || pool.has(hash) || r.nonce < V.confirmed) return // already known / nonce too low
    for (const o of pool.values()) {
      if (o.nonce !== r.nonce) continue
      if (r.fees.maxFeePerGas * 10n < o.fees.maxFeePerGas * 11n || r.fees.maxPriorityFeePerGas * 10n < o.fees.maxPriorityFeePerGas * 11n)
        throw new EscrowError('underpriced', 'broadcast refused: replacement transaction underpriced')
    }
    const op = r.call.fn
    if (slow.delete(op)) held.add(r.nonce)
    const salt = key(r.call.args[0])
    pool.set(hash, { op, salt, nonce: r.nonce, call: r.call, fees: r.fees, seq: ++V.seq })
    sent.push({ op, salt, nonce: r.nonce, hash, maxFeePerGas: r.fees.maxFeePerGas, args: oldArgs(r.call) })
    automine()
    if (V.lostResponses > 0) {
      V.lostResponses -= 1
      throw new EscrowError('unknown', 'broadcast failed: socket hang up')
    }
  },
  receiptWaitMs() {
    return 0
  },
}

/** Test-only handle. App code never imports this. */
export const fakeEscrowControl = {
  escrow: fakeEscrow,
  /**
   * The next `times` calls of `op` throw `error` (default: a reverted EscrowError). For a write op the
   * simulation (prepare) throws, so nothing is signed or sent. Also: state reads, broadcast (the node
   * never got it), sign, nonce (the confirmed-nonce read) and fees (the fee estimate).
   */
  failNext(op: Failable, error?: Error, times = 1) {
    failing.set(op, { error: error ?? new EscrowError('reverted', `fake failure: ${op}`), times })
  },
  /** Forgets every queued failNext and slowNext; a tx already waiting stays. */
  clearFailures() {
    failing.clear()
    slow.clear()
  },
  /** The next broadcast `op` is held: its nonce (and every later one) waits until mine/mineNext. */
  slowNext(op: Op) {
    slow.add(op)
  },
  /** The next broadcast reaches the node (and may mine), then the call throws as if the response was lost. */
  lostResponseNext() {
    V.lostResponses += 1
  },
  /** Mines a waiting tx. Its nonce must be the confirmed one. The state change applies now. */
  mine(hash: Hex) {
    const t = pool.get(hash)
    if (!t) throw new Error(`fake escrow: no pending tx ${hash}`)
    if (t.nonce !== V.confirmed) throw new Error(`fake escrow: nonce ${t.nonce} waits for ${V.confirmed}`)
    mineTx(hash)
    automine()
  },
  /** Mines whatever waits at the confirmed nonce (the newest replacement). Returns its hash. */
  mineNext(): Hex {
    const h = next()
    if (!h) throw new Error(`fake escrow: nothing waits at nonce ${V.confirmed}`)
    fakeEscrowControl.mine(h)
    return h
  },
  /** Mines a waiting tx as reverted: its nonce is used, nothing changes. */
  revert(hash: Hex) {
    const t = pool.get(hash)
    if (!t) throw new Error(`fake escrow: no pending tx ${hash}`)
    if (t.nonce !== V.confirmed) throw new Error(`fake escrow: nonce ${t.nonce} waits for ${V.confirmed}`)
    mineTx(hash, true)
    automine()
  },
  /** A waiting tx is evicted: no receipt ever, its nonce stays open. */
  drop(hash: Hex) {
    if (!pool.delete(hash)) throw new Error(`fake escrow: no pending tx ${hash}`)
  },
  /** Something outside the outbox used the confirmed nonce (everything waiting with it is gone). */
  useNonce(nonce: number) {
    if (nonce !== V.confirmed) throw new Error(`fake escrow: nonce ${nonce} is not the confirmed one (${V.confirmed})`)
    for (const [h, o] of pool) if (o.nonce === nonce) pool.delete(h)
    held.delete(nonce)
    V.confirmed += 1
    automine()
  },
  /** Applies a write directly, as if it landed long ago (test setup only: no nonce, no mempool). */
  force(call: EscrowCall) {
    const c = operatorCall(call)
    const r = run(c, readKey(key(c.args[0])))
    store.set(key(c.args[0]), r.next)
    r.move()
  },
  /**
   * A lagging RPC node: state reads return `view(real state)` until cleared with null. Writes still
   * simulate and mine against the real state (as the node that takes them would).
   */
  staleReads(view: ((s: EscrowState) => EscrowState) | null) {
    V.staleView = view
  },
  /** The fee estimate the fake reports (default 0.01 gwei max, 0.001 gwei tip). */
  setFees(f: Fees) {
    V.fees = { ...f }
  },
  /** USDC moved to (or from, negative) an address by mined writes. */
  balance(a: Address): bigint {
    return balances.get(a.toLowerCase()) ?? 0n
  },
  /** The USDC wallet balance usdcBalance reports for `a` (null: back to plenty). */
  setUsdcBalance(a: Address, units: bigint | null) {
    if (units === null) wallets.delete(a.toLowerCase())
    else wallets.set(a.toLowerCase(), units)
  },
  /** Replace the fake's clock (null restores lib/clock now()). */
  setClock(fn: (() => Date) | null) {
    V.clock = fn
  },
  /** Every write attempt (simulated), refused or not. */
  calls: calls as readonly Call[],
  /** Every tx the node took (originals and replacements). */
  sent: sent as readonly Sent[],
  /** Every tx mined, in nonce order. */
  mined: mined as readonly Mined[],
  confirmedNonce: () => V.confirmed,
  reset() {
    store.clear()
    calls.length = 0
    sent.length = 0
    mined.length = 0
    failing.clear()
    slow.clear()
    held.clear()
    receipts.clear()
    pool.clear()
    balances.clear()
    wallets.clear()
    V.fees = { ...DEFAULT_FEES }
    V.confirmed = 0
    V.seq = 0
    V.lostResponses = 0
    V.clock = null
    V.staleView = null
  },
}

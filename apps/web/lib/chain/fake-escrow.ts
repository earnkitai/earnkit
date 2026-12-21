import { isAddressEqual, keccak256, toHex, zeroAddress, type Hex } from 'viem'
import { chainConfig } from './config'
import { now as clockNow } from '../clock'
import { captureFeeReceiver, paymentInfoHash, withZeroPayer, type PaymentInfo } from './payment-info'
import { EscrowError, type EscrowState, type TxReceiptStatus, type WriteResult } from './errors'
import type { Escrow, EscrowCall } from './escrow'

/**
 * In-memory escrow for tests and e2e (KIT_FAKE_ESCROW=1, never in production; see getEscrow).
 * State is keyed by salt and follows the v1.1.0 contract rules we rely on, including its expiry and
 * fee receiver checks. "now" is lib/clock now() unless a test injects one with setClock.
 *
 * It models the operator's mempool: every write takes the next nonce. A write made slow (slowNext)
 * stays in the mempool until mine(hash); a replacement (resend) takes the same nonce, and whichever of
 * the two is mined first cancels the other. The confirmed nonce is the lowest nonce not yet used.
 */
type Op = 'authorize' | 'capture' | 'void'
type Failable = Op | 'state'
type Call = { op: Op; salt: string; args: unknown[]; nonce?: number; replaces?: Hex | null }
/** The state change of a write, checked against the state at the moment it is applied. Throws if the contract would revert. */
type Apply = (s: EscrowState) => EscrowState

const store = new Map<string, EscrowState>()
const calls: Call[] = []
const failing = new Map<Failable, { error: Error; times: number }>()
/** Throws the queued failure for `op`, if any. */
function failIfQueued(op: Failable) {
  const f = failing.get(op)
  if (!f) return
  if (--f.times <= 0) failing.delete(op)
  throw f.error
}
const slow = new Set<Op>()
const receipts = new Map<Hex, TxReceiptStatus>()
const mempool = new Map<Hex, { nonce: number; salt: string; apply: Apply }>()
const used = new Set<number>()
let nextNonce = 0
let txCount = 0
let clock: (() => Date) | null = null

function nowS(): number {
  return Math.floor((clock ?? clockNow)().getTime() / 1000)
}
function key(pi: PaymentInfo) {
  return pi.salt.toString()
}
function readKey(k: string): EscrowState {
  return { ...(store.get(k) ?? { collected: false, capturable: 0n, refundable: 0n }) }
}
function read(pi: PaymentInfo): EscrowState {
  return readKey(key(pi))
}
function confirmed(): number {
  let n = 0
  while (used.has(n)) n++
  return n
}
function begin(op: Op, pi: PaymentInfo, args: unknown[]) {
  calls.push({ op, salt: key(pi), args })
  failIfQueued(op)
}
function newHash(): Hex {
  txCount += 1
  return keccak256(toHex(`fake-escrow-tx-${txCount}`))
}

function authorizeApply(pi: PaymentInfo): Apply {
  return (s) => {
    if (s.collected) throw new EscrowError('already_collected', 'payment already collected')
    if (nowS() >= pi.preApprovalExpiry) throw new EscrowError('reverted', 'escrow refused: AfterPreApprovalExpiry')
    return { collected: true, capturable: pi.maxAmount, refundable: 0n }
  }
}
function captureApply(pi: PaymentInfo, amount: bigint, fee: bigint): Apply {
  return (s) => {
    if (amount <= 0n) throw new EscrowError('bad_amount', 'amount must be above zero')
    if (nowS() >= pi.authorizationExpiry) throw new EscrowError('reverted', 'escrow refused: AfterAuthorizationExpiry')
    if (amount > s.capturable) throw new EscrowError('nothing_capturable', 'nothing capturable for that amount')
    const minFee = (amount * BigInt(pi.minFeeBps)) / 10_000n
    const maxFee = (amount * BigInt(pi.maxFeeBps)) / 10_000n
    if (fee < minFee || fee > maxFee) throw new EscrowError('bad_amount', 'fee out of range')
    if (fee > 0n && isAddressEqual(captureFeeReceiver(pi), zeroAddress))
      throw new EscrowError('reverted', 'escrow refused: ZeroFeeReceiver (a fee needs a fee receiver)')
    return { collected: true, capturable: s.capturable - amount, refundable: s.refundable + amount }
  }
}
function voidApply(): Apply {
  return (s) => {
    if (s.capturable === 0n) throw new EscrowError('nothing_capturable', 'nothing to void')
    return { ...s, capturable: 0n }
  }
}
function applyFor(call: EscrowCall): Apply {
  if (call.op === 'authorize') return authorizeApply(call.pi)
  if (call.op === 'capture') return captureApply(call.pi, call.amount, call.fee)
  return voidApply()
}

/**
 * Sends a write with `nonce`. The check runs first, like the real simulation: a refusal sends nothing.
 * Fast writes mine at once. Slow writes (and every replacement) wait in the mempool and throw the
 * timeout the real escrow throws after 60s without a receipt, carrying hash and nonce.
 */
function send(op: Op, pi: PaymentInfo, apply: Apply, nonce: number, forceSlow = false): WriteResult {
  apply(read(pi))
  const hash = newHash()
  const k = key(pi)
  if (forceSlow || slow.delete(op)) {
    mempool.set(hash, { nonce, salt: k, apply })
    receipts.set(hash, 'pending')
    throw new EscrowError('timeout', `${op} sent but no receipt within 60s`, hash, nonce)
  }
  store.set(k, apply(readKey(k)))
  used.add(nonce)
  receipts.set(hash, 'success')
  return { hash, nonce }
}

function write(op: Op, pi: PaymentInfo, args: unknown[], apply: Apply): WriteResult {
  begin(op, pi, args)
  apply(read(pi)) // refused before a nonce is taken
  const nonce = nextNonce++
  calls[calls.length - 1].nonce = nonce
  return send(op, pi, apply, nonce)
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
    return read(pi)
  },
  async authorize(pi, signature) {
    return write('authorize', pi, [signature], authorizeApply(pi))
  },
  async capture(pi, amount, fee) {
    return write('capture', pi, [amount, fee], captureApply(pi, amount, fee))
  },
  async void(pi) {
    return write('void', pi, [], voidApply())
  },
  async receipt(hash) {
    return receipts.get(hash) ?? 'pending'
  },
  async operatorNonce() {
    return { latest: confirmed(), pending: nextNonce }
  },
  async resend(call, nonce, previous) {
    const args = call.op === 'authorize' ? [call.signature] : call.op === 'capture' ? [call.amount, call.fee] : []
    calls.push({ op: call.op, salt: key(call.pi), args, nonce, replaces: previous })
    if (used.has(nonce)) throw new EscrowError('unknown', 'nonce too low: the slot is already used')
    return send(call.op, call.pi, applyFor(call), nonce, true)
  },
}

/** Test-only handle. App code never imports this. */
export const fakeEscrowControl = {
  escrow: fakeEscrow,
  /** The next `times` calls of `op` (or state reads) throw `error` (default: a reverted EscrowError) before anything is sent. */
  failNext(op: Failable, error?: Error, times = 1) {
    failing.set(op, { error: error ?? new EscrowError('reverted', `fake failure: ${op}`), times })
  },
  /** The next `op` is sent but stays in the mempool: it throws a timeout with hash and nonce until mine(hash). */
  slowNext(op: Op) {
    slow.add(op)
  },
  /** Same as slowNext (older name). */
  timeoutNext(op: Op) {
    slow.add(op)
  },
  /**
   * Mines a mempool tx: its change applies (or it reverts if the contract would refuse now), its nonce is
   * used, and any other tx with the same nonce is cancelled (never gets a receipt).
   */
  mine(hash: Hex) {
    const t = mempool.get(hash)
    if (!t) throw new Error(`fake escrow: no pending tx ${hash}`)
    for (const [h, o] of mempool) if (o.nonce === t.nonce) mempool.delete(h)
    used.add(t.nonce)
    try {
      store.set(t.salt, t.apply(readKey(t.salt)))
      receipts.set(hash, 'success')
    } catch {
      receipts.set(hash, 'reverted')
    }
  },
  /** Same as mine (older name). */
  land(hash: Hex) {
    fakeEscrowControl.mine(hash)
  },
  /** A mempool tx is mined but reverts: its nonce is used, nothing changes. */
  revert(hash: Hex) {
    const t = mempool.get(hash)
    if (!t) throw new Error(`fake escrow: no pending tx ${hash}`)
    for (const [h, o] of mempool) if (o.nonce === t.nonce) mempool.delete(h)
    used.add(t.nonce)
    receipts.set(hash, 'reverted')
  },
  /** A mempool tx disappears (evicted): no receipt ever, its nonce stays free. */
  drop(hash: Hex) {
    if (!mempool.delete(hash)) throw new Error(`fake escrow: no pending tx ${hash}`)
  },
  /** Another tx used this nonce (the slot is gone for anything still in the mempool with it). */
  useNonce(nonce: number) {
    for (const [h, o] of mempool) if (o.nonce === nonce) mempool.delete(h)
    used.add(nonce)
  },
  /** Replace the fake's clock (null restores lib/clock now()). */
  setClock(fn: (() => Date) | null) {
    clock = fn
  },
  calls: calls as readonly Call[],
  reset() {
    store.clear()
    calls.length = 0
    failing.clear()
    slow.clear()
    receipts.clear()
    mempool.clear()
    used.clear()
    nextNonce = 0
    clock = null
  },
}

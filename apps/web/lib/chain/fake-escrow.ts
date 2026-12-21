import { isAddressEqual, keccak256, toHex, zeroAddress, type Hex } from 'viem'
import { chainConfig } from './config'
import { now as clockNow } from '../clock'
import { captureFeeReceiver, paymentInfoHash, withZeroPayer, type PaymentInfo } from './payment-info'
import { EscrowError, type EscrowState, type TxReceiptStatus } from './errors'
import type { Escrow } from './escrow'

/**
 * In-memory escrow for tests and e2e (KIT_FAKE_ESCROW=1, never in production; see getEscrow).
 * State is keyed by salt and follows the v1.1.0 contract rules we rely on, including its expiry and
 * fee receiver checks. "now" is lib/clock now() unless a test injects one with setClock.
 */
type Op = 'authorize' | 'capture' | 'void'
type Call = { op: Op; salt: string; args: unknown[] }
type Failable = Op | 'state'

const store = new Map<string, EscrowState>()
const calls: Call[] = []
const failing = new Map<Failable, Error>()
const timingOut = new Set<Op>()
const receipts = new Map<Hex, TxReceiptStatus>()
const deferred = new Map<Hex, () => void>()
let txCount = 0
let clock: (() => Date) | null = null

function nowS(): number {
  return Math.floor((clock ?? clockNow)().getTime() / 1000)
}

function key(pi: PaymentInfo) {
  return pi.salt.toString()
}
function read(pi: PaymentInfo): EscrowState {
  return { ...(store.get(key(pi)) ?? { collected: false, capturable: 0n, refundable: 0n }) }
}
function begin(op: Op, pi: PaymentInfo, args: unknown[]) {
  calls.push({ op, salt: key(pi), args })
  const err = failing.get(op)
  if (err) {
    failing.delete(op)
    throw err
  }
}
function newHash(): Hex {
  txCount += 1
  return keccak256(toHex(`fake-escrow-tx-${txCount}`))
}
/**
 * Sends a checked write. Normally it lands at once. After timeoutNext(op) it is "sent" but unconfirmed:
 * the caller gets a timeout carrying the hash, and the change waits for land(hash) or revert(hash).
 */
function commit(op: Op, pi: PaymentInfo, next: EscrowState): Hex {
  const hash = newHash()
  const write = () => store.set(key(pi), next)
  if (timingOut.delete(op)) {
    receipts.set(hash, 'pending')
    deferred.set(hash, write)
    throw new EscrowError('timeout', `${op} sent but no receipt within 60s`, hash)
  }
  write()
  receipts.set(hash, 'success')
  return hash
}

export const fakeEscrow: Escrow = {
  async nonce(pi) {
    return paymentInfoHash(withZeroPayer(pi), chainConfig().chainId)
  },
  async hash(pi) {
    return paymentInfoHash(pi, chainConfig().chainId)
  },
  async state(pi) {
    const err = failing.get('state')
    if (err) {
      failing.delete('state')
      throw err
    }
    return read(pi)
  },
  async authorize(pi, signature) {
    begin('authorize', pi, [signature])
    const s = read(pi)
    if (s.collected) throw new EscrowError('already_collected', 'payment already collected')
    if (nowS() >= pi.preApprovalExpiry) throw new EscrowError('reverted', 'escrow refused: AfterPreApprovalExpiry')
    return commit('authorize', pi, { collected: true, capturable: pi.maxAmount, refundable: 0n })
  },
  async capture(pi, amount, fee) {
    begin('capture', pi, [amount, fee])
    const s = read(pi)
    if (amount <= 0n) throw new EscrowError('bad_amount', 'amount must be above zero')
    if (nowS() >= pi.authorizationExpiry) throw new EscrowError('reverted', 'escrow refused: AfterAuthorizationExpiry')
    if (amount > s.capturable) throw new EscrowError('nothing_capturable', 'nothing capturable for that amount')
    const minFee = (amount * BigInt(pi.minFeeBps)) / 10_000n
    const maxFee = (amount * BigInt(pi.maxFeeBps)) / 10_000n
    if (fee < minFee || fee > maxFee) throw new EscrowError('bad_amount', 'fee out of range')
    if (fee > 0n && isAddressEqual(captureFeeReceiver(pi), zeroAddress))
      throw new EscrowError('reverted', 'escrow refused: ZeroFeeReceiver (a fee needs a fee receiver)')
    return commit('capture', pi, { collected: true, capturable: s.capturable - amount, refundable: s.refundable + amount })
  },
  async void(pi) {
    begin('void', pi, [])
    const s = read(pi)
    if (s.capturable === 0n) throw new EscrowError('nothing_capturable', 'nothing to void')
    return commit('void', pi, { ...s, capturable: 0n })
  },
  async receipt(hash) {
    return receipts.get(hash) ?? 'pending'
  },
}

/** Test-only handle. App code never imports this. */
export const fakeEscrowControl = {
  escrow: fakeEscrow,
  /** The next call of `op` (or state read) throws `error` (default: a reverted EscrowError) before any change. */
  failNext(op: Failable, error?: Error) {
    failing.set(op, error ?? new EscrowError('reverted', `fake failure: ${op}`))
  },
  /** The next call of `op` is sent but times out (EscrowError timeout with the hash); see land and revert. */
  timeoutNext(op: Op) {
    timingOut.add(op)
  },
  /** A timed-out tx lands: its change applies and its receipt becomes success. */
  land(hash: Hex) {
    const write = deferred.get(hash)
    if (!write) throw new Error(`fake escrow: no pending tx ${hash}`)
    deferred.delete(hash)
    write()
    receipts.set(hash, 'success')
  },
  /** A timed-out tx reverts: nothing changes and its receipt becomes reverted. */
  revert(hash: Hex) {
    if (!deferred.delete(hash)) throw new Error(`fake escrow: no pending tx ${hash}`)
    receipts.set(hash, 'reverted')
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
    timingOut.clear()
    receipts.clear()
    deferred.clear()
    clock = null
  },
}

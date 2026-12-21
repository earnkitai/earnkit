import { isAddressEqual, keccak256, toHex, zeroAddress, type Hex } from 'viem'
import { chainConfig } from './config'
import { now as clockNow } from '../clock'
import { captureFeeReceiver, paymentInfoHash, withZeroPayer, type PaymentInfo } from './payment-info'
import { EscrowError, type EscrowState } from './errors'
import type { Escrow } from './escrow'

/**
 * In-memory escrow for tests and e2e (KIT_FAKE_ESCROW=1, never in production; see getEscrow).
 * State is keyed by salt and follows the v1.1.0 contract rules we rely on, including its expiry and
 * fee receiver checks. "now" is lib/clock now() unless a test injects one with setClock.
 */
type Op = 'authorize' | 'capture' | 'void'
type Call = { op: Op; salt: string; args: unknown[] }

const store = new Map<string, EscrowState>()
const calls: Call[] = []
const failing = new Set<Op>()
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
  if (failing.delete(op)) throw new EscrowError('reverted', `fake failure: ${op}`)
}
function tx(): Hex {
  txCount += 1
  return keccak256(toHex(`fake-escrow-tx-${txCount}`))
}

export const fakeEscrow: Escrow = {
  async nonce(pi) {
    return paymentInfoHash(withZeroPayer(pi), chainConfig().chainId)
  },
  async hash(pi) {
    return paymentInfoHash(pi, chainConfig().chainId)
  },
  async state(pi) {
    return read(pi)
  },
  async authorize(pi, signature) {
    begin('authorize', pi, [signature])
    const s = read(pi)
    if (s.collected) throw new EscrowError('already_collected', 'payment already collected')
    if (nowS() >= pi.preApprovalExpiry) throw new EscrowError('reverted', 'escrow refused: AfterPreApprovalExpiry')
    store.set(key(pi), { collected: true, capturable: pi.maxAmount, refundable: 0n })
    return tx()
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
    store.set(key(pi), { collected: true, capturable: s.capturable - amount, refundable: s.refundable + amount })
    return tx()
  },
  async void(pi) {
    begin('void', pi, [])
    const s = read(pi)
    if (s.capturable === 0n) throw new EscrowError('nothing_capturable', 'nothing to void')
    store.set(key(pi), { ...s, capturable: 0n })
    return tx()
  },
}

/** Test-only handle. App code never imports this. */
export const fakeEscrowControl = {
  escrow: fakeEscrow,
  /** The next call of `op` throws (before any state change), then the fake behaves normally. */
  failNext(op: Op) {
    failing.add(op)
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
    clock = null
  },
}

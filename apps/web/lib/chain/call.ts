import type { Address, Hex } from 'viem'
import { chainConfig } from './config'
import { captureFeeReceiver, type PaymentInfo } from './payment-info'

/** One operator write, as the store asks for it. operatorCall() resolves it to the exact contract call. */
export type EscrowCall =
  | { op: 'authorize'; pi: PaymentInfo; signature: Hex }
  | { op: 'capture'; pi: PaymentInfo; amount: bigint; fee: bigint }
  | { op: 'void'; pi: PaymentInfo }

/** The exact AuthCaptureEscrow function and args. The outbox stores this, so a replacement is the same call. */
export type OperatorCall =
  | { fn: 'authorize'; args: readonly [PaymentInfo, bigint, Address, Hex] }
  | { fn: 'capture'; args: readonly [PaymentInfo, bigint, bigint, Address] }
  | { fn: 'void'; args: readonly [PaymentInfo] }

export function operatorCall(c: EscrowCall): OperatorCall {
  if (c.op === 'authorize') return { fn: 'authorize', args: [c.pi, c.pi.maxAmount, chainConfig().collector, c.signature] }
  // A PaymentInfo with a fee receiver pins it; otherwise the configured one gets the fee.
  if (c.op === 'capture') return { fn: 'capture', args: [c.pi, c.amount, c.fee, captureFeeReceiver(c.pi)] }
  return { fn: 'void', args: [c.pi] }
}

/** JSON with bigints kept exact ({"$n": "123"}), for the stored call and the fake's raw txs. */
export function toJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? { $n: x.toString() } : x))
}
export function fromJson<T>(s: string): T {
  return JSON.parse(s, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === 1 && typeof x.$n === 'string' ? BigInt(x.$n) : x)) as T
}

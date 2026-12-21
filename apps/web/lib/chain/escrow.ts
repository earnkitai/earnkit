import type { Hex } from 'viem'
import { fakeEscrowOn } from './config'
import type { PaymentInfo } from './payment-info'
import { fakeEscrow } from './fake-escrow'
import { realEscrow } from './real-escrow'
import type { EscrowState, TxReceiptStatus } from './errors'

export { EscrowError, type EscrowErrorCode, type EscrowState, type TxReceiptStatus } from './errors'

/** Operator-side calls to Commerce Payments AuthCaptureEscrow. Every write returns the tx hash after a successful receipt. */
export interface Escrow {
  /** getHash(pi with payer = 0x0): the USDC ReceiveWithAuthorization nonce the payer signs. */
  nonce(pi: PaymentInfo): Promise<Hex>
  hash(pi: PaymentInfo): Promise<Hex>
  state(pi: PaymentInfo): Promise<EscrowState>
  /** Pulls maxAmount from the payer into escrow. Refused before sending if already collected. */
  authorize(pi: PaymentInfo, signature: Hex): Promise<Hex>
  /** amount goes out of escrow: receiver gets amount - fee, feeReceiver gets fee. */
  capture(pi: PaymentInfo, amount: bigint, fee: bigint): Promise<Hex>
  /** Returns everything still capturable to the payer. */
  void(pi: PaymentInfo): Promise<Hex>
  /** The outcome of a tx we sent: 'pending' while there is no receipt. Used to resolve a timed-out write. */
  receipt(hash: Hex): Promise<TxReceiptStatus>
}

export function getEscrow(): Escrow {
  return fakeEscrowOn() ? fakeEscrow : realEscrow
}

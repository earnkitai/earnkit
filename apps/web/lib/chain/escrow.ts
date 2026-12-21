import type { Hex } from 'viem'
import { fakeEscrowOn } from './config'
import type { PaymentInfo } from './payment-info'
import { fakeEscrow } from './fake-escrow'
import { realEscrow } from './real-escrow'
import type { EscrowState, TxReceiptStatus, WriteResult } from './errors'

export { EscrowError, type EscrowErrorCode, type EscrowState, type TxReceiptStatus, type WriteResult } from './errors'

/** One operator write, enough to send it again (same nonce, higher fee) if it stalls. */
export type EscrowCall =
  | { op: 'authorize'; pi: PaymentInfo; signature: Hex }
  | { op: 'capture'; pi: PaymentInfo; amount: bigint; fee: bigint }
  | { op: 'void'; pi: PaymentInfo }

/**
 * Operator-side calls to Commerce Payments AuthCaptureEscrow. Every write returns its hash and nonce
 * after a successful receipt; a write sent but unconfirmed throws EscrowError timeout|unknown with both.
 */
export interface Escrow {
  /** getHash(pi with payer = 0x0): the USDC ReceiveWithAuthorization nonce the payer signs. */
  nonce(pi: PaymentInfo): Promise<Hex>
  hash(pi: PaymentInfo): Promise<Hex>
  state(pi: PaymentInfo): Promise<EscrowState>
  /** Pulls maxAmount from the payer into escrow. Refused before sending if already collected. */
  authorize(pi: PaymentInfo, signature: Hex): Promise<WriteResult>
  /** amount goes out of escrow: receiver gets amount - fee, feeReceiver gets fee. */
  capture(pi: PaymentInfo, amount: bigint, fee: bigint): Promise<WriteResult>
  /** Returns everything still capturable to the payer. */
  void(pi: PaymentInfo): Promise<WriteResult>
  /** The outcome of a tx we sent: 'pending' while there is no receipt (also for a dropped or replaced tx). */
  receipt(hash: Hex): Promise<TxReceiptStatus>
  /** The operator's confirmed (latest) and pending transaction counts. */
  operatorNonce(): Promise<{ latest: number; pending: number }>
  /**
   * Sends `call` again with the SAME nonce at a higher fee, replacing a stalled tx: at most one of them
   * can land. Fees are at least 1.25x `previous`'s, or 2x the current estimate if it is unknown.
   */
  resend(call: EscrowCall, nonce: number, previous: Hex | null): Promise<WriteResult>
}

export function getEscrow(): Escrow {
  return fakeEscrowOn() ? fakeEscrow : realEscrow
}

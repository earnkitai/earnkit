import type { Hex } from 'viem'
import { fakeEscrowOn } from './config'
import type { PaymentInfo } from './payment-info'
import type { OperatorCall } from './call'
import { fakeEscrow } from './fake-escrow'
import { realEscrow } from './real-escrow'
import type { EscrowState, TxReceiptStatus } from './errors'

export { EscrowError, type EscrowErrorCode, type EscrowState, type TxReceiptStatus, type WriteResult } from './errors'

export { operatorCall, type EscrowCall, type OperatorCall } from './call'

export type Fees = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }

/**
 * Commerce Payments AuthCaptureEscrow, as the operator sees it: reads, plus the low-level steps of a
 * write. Only lib/chain/outbox.ts may use prepare/sign/broadcast: it owns the operator's nonces and
 * records every signed tx before it is broadcast.
 */
export interface Escrow {
  /** getHash(pi with payer = 0x0): the USDC ReceiveWithAuthorization nonce the payer signs. */
  nonce(pi: PaymentInfo): Promise<Hex>
  hash(pi: PaymentInfo): Promise<Hex>
  state(pi: PaymentInfo): Promise<EscrowState>
  /**
   * True when one block shows both that the operator's `nonce` is spent and that this payment is not collected: the
   * authorize sent with that nonce did not take it and never can. False while the nonce is open, or once it is collected.
   */
  neverLanded(pi: PaymentInfo, nonce: number): Promise<boolean>
  /** The outcome of a tx: 'pending' while there is no receipt (also for a dropped or replaced tx). */
  receipt(hash: Hex): Promise<TxReceiptStatus>
  /** The operator's confirmed (latest) transaction count: the next nonce the chain will mine. */
  confirmedNonce(): Promise<number>
  /** Current network fees. */
  estimateFees(): Promise<Fees>
  /**
   * Simulates the call on the latest block and estimates gas and fees. Sends nothing. A definite
   * refusal throws its EscrowError code (already_collected, nothing_capturable, bad_amount, reverted,
   * wrong_operator); RPC trouble throws `unknown`.
   */
  prepare(call: OperatorCall): Promise<{ gas: bigint; fees: Fees }>
  /** Signs locally (explicit nonce, gas, fees, chain id). Returns the raw tx and its hash, keccak256(raw). */
  sign(call: OperatorCall, tx: { nonce: number; gas: bigint; fees: Fees }): Promise<{ raw: Hex; hash: Hex }>
  /**
   * Broadcasts a signed raw tx. "Already known" and "nonce too low" return normally: the tx (or its
   * slot) is known, and its fate is read by receipt. Anything else throws EscrowError `unknown`.
   */
  broadcast(raw: Hex): Promise<void>
  /** How long a write waits for its receipt after broadcast before it is left pending. */
  receiptWaitMs(): number
}

export function getEscrow(): Escrow {
  return fakeEscrowOn() ? fakeEscrow : realEscrow
}

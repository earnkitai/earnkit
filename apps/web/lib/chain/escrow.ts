import type { Hex } from 'viem'
import { fakeEscrowOn } from './config'
import type { PaymentInfo } from './payment-info'
import { fakeEscrow } from './fake-escrow'
import { realEscrow } from './real-escrow'

export type EscrowState = { collected: boolean; capturable: bigint; refundable: bigint }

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
}

export type EscrowErrorCode =
  | 'already_collected' // authorize on a payment that was already collected
  | 'nothing_capturable' // capture/void with nothing left to move
  | 'bad_amount' // amount or fee outside what the payment allows
  | 'wrong_operator' // pi.operator is not our operator key
  | 'reverted' // the tx (or its simulation) reverted
  | 'timeout' // no receipt within 60s; the tx may still land, so re-read state before retrying

export class EscrowError extends Error {
  constructor(
    readonly code: EscrowErrorCode,
    message: string,
    readonly txHash?: Hex,
  ) {
    super(message)
    this.name = 'EscrowError'
  }
}

export function getEscrow(): Escrow {
  return fakeEscrowOn() ? fakeEscrow : realEscrow
}

import type { Hex } from 'viem'

export type EscrowState = { collected: boolean; capturable: bigint; refundable: bigint }

export type EscrowErrorCode =
  | 'already_collected' // authorize on a payment that was already collected
  | 'nothing_capturable' // capture/void with nothing left to move
  | 'bad_amount' // amount <= 0, or amount or fee outside what the payment allows
  | 'wrong_operator' // pi.operator is not our operator key
  | 'reverted' // the tx (or its simulation) reverted
  | 'timeout' // no receipt within 60s; the tx may still land, so re-read state before retrying
  | 'unknown' // something failed after the tx was sent; txHash is set, so re-read state before retrying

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

import type { Hex } from 'viem'

export type EscrowState = { collected: boolean; capturable: bigint; refundable: bigint }

export type EscrowErrorCode =
  | 'already_collected' // authorize on a payment that was already collected
  | 'nothing_capturable' // capture/void with nothing left to move
  | 'already_captured' // a void found nothing capturable but money already captured: never treat it as a refund
  | 'bad_amount' // amount <= 0, or amount or fee outside what the payment allows
  | 'wrong_operator' // pi.operator is not our operator key
  | 'reverted' // the tx (or its simulation) reverted
  | 'underpriced' // a same-nonce replacement the node refused: its fees are not high enough over the one it replaces
  | 'timeout' // no receipt within 60s; the tx may still land, so re-read state before retrying
  | 'unknown' // something failed after the tx was sent; txHash is set, so re-read state before retrying

export class EscrowError extends Error {
  constructor(
    readonly code: EscrowErrorCode,
    message: string,
    readonly txHash?: Hex,
    /** The operator nonce the sent tx used; set whenever txHash is. */
    readonly nonce?: number,
  ) {
    super(message)
    this.name = 'EscrowError'
  }
}

/** Tx outcome by hash: 'pending' until a receipt exists. */
export type TxReceiptStatus = 'success' | 'reverted' | 'pending'

/**
 * A raw error's first line with every URL replaced by <url>, since KIT_RPC_URL may carry an API key.
 * Use it for any non-EscrowError text that would be logged or stored.
 */
export function redactedMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return (raw.split('\n')[0] ?? '').replace(/https?:\/\/\S+/g, '<url>').slice(0, 300)
}

/** An EscrowError as is; anything else becomes code `unknown` with a redacted message (and the tx hash when sent). */
export function asEscrowError(e: unknown, prefix: string, txHash?: Hex, nonce?: number): EscrowError {
  if (e instanceof EscrowError) return e
  return new EscrowError('unknown', `${prefix}: ${redactedMessage(e)}`, txHash, nonce)
}

/** A sent operator write: its hash and the nonce it holds. */
export type WriteResult = { hash: Hex; nonce: number }


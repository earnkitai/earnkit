import { encodeAbiParameters, keccak256, toHex, zeroAddress, type Address, type Hex } from 'viem'
import { chainConfig, ESCROW_ADDRESS } from './config'
import { PAYMENT_INFO_TYPEHASH_STRING } from './abi'

/** AuthCaptureEscrow.PaymentInfo, field order = the contract typehash. uint48/uint16 are numbers, the rest bigint. */
export type PaymentInfo = {
  operator: Address
  payer: Address
  receiver: Address
  token: Address
  maxAmount: bigint
  preApprovalExpiry: number
  authorizationExpiry: number
  refundExpiry: number
  minFeeBps: number
  maxFeeBps: number
  feeReceiver: Address
  salt: bigint
}

export const PRE_APPROVAL_SECONDS = 30 * 60
export const AUTHORIZATION_SECONDS = 45 * 86400
export const MIN_FEE_BPS = 0
export const MAX_FEE_BPS = 1000

/** Dollars to whole cents, rounded (594 -> 59400). */
export function cents(dollars: number): number {
  if (!Number.isFinite(dollars)) throw new Error('cents: not a finite number')
  return Math.round(dollars * 100)
}

/** Whole cents to USDC base units (6 decimals): cents x 10^4. */
export function usdcUnits(c: number): bigint {
  if (!Number.isSafeInteger(c) || c < 0) throw new Error('usdcUnits: cents must be a whole number >= 0')
  return BigInt(c) * 10_000n
}

export function buildPaymentInfo(p: {
  payer: Address
  receiver: Address
  totalCents: number
  salt: bigint
  now: Date
  /** 0 when the fee is waived (the founder's first booking): the escrow then refuses any fee. */
  maxFeeBps?: number
  /**
   * Lock it on yes (v7.3): the request's reply deadline, in seconds, in place of now + 30 min. The authorization
   * and refund expiries stay now + 45 days.
   */
  preApprovalExpiry?: number
}): PaymentInfo {
  if (!Number.isSafeInteger(p.totalCents) || p.totalCents <= 0) throw new Error('buildPaymentInfo: totalCents must be a whole number > 0')
  if (p.preApprovalExpiry !== undefined && (!Number.isSafeInteger(p.preApprovalExpiry) || p.preApprovalExpiry <= Math.floor(p.now.getTime() / 1000)))
    throw new Error('buildPaymentInfo: preApprovalExpiry must be a whole second after now')
  const cfg = chainConfig()
  const nowS = Math.floor(p.now.getTime() / 1000)
  return {
    operator: cfg.operator,
    payer: p.payer,
    receiver: p.receiver,
    token: cfg.usdc,
    maxAmount: usdcUnits(p.totalCents),
    preApprovalExpiry: p.preApprovalExpiry ?? nowS + PRE_APPROVAL_SECONDS,
    authorizationExpiry: nowS + AUTHORIZATION_SECONDS,
    refundExpiry: nowS + AUTHORIZATION_SECONDS,
    minFeeBps: MIN_FEE_BPS,
    maxFeeBps: p.maxFeeBps ?? MAX_FEE_BPS,
    feeReceiver: cfg.feeReceiver,
    salt: p.salt,
  }
}

/** EIP-712 payload the payer signs (viem signTypedData). nonce = escrow.getHash(pi with payer = 0x0). */
export function receiveAuthTypedData(pi: PaymentInfo, nonce: Hex) {
  const cfg = chainConfig()
  return {
    domain: { name: cfg.usdcDomainName, version: '2', chainId: cfg.chainId, verifyingContract: pi.token },
    types: {
      ReceiveWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'ReceiveWithAuthorization',
    message: {
      from: pi.payer,
      to: cfg.collector,
      value: pi.maxAmount,
      validAfter: 0n,
      validBefore: BigInt(pi.preApprovalExpiry),
      nonce,
    },
  } as const
}

const TYPEHASH = keccak256(toHex(PAYMENT_INFO_TYPEHASH_STRING))

/**
 * Off-chain mirror of AuthCaptureEscrow.getHash. The real escrow reads the hash on chain;
 * this is for the fake and for cross-checking (the anvil test asserts they match).
 */
export function paymentInfoHash(pi: PaymentInfo, chainId: number, escrow: Address = ESCROW_ADDRESS): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [
        { type: 'bytes32' },
        { type: 'address' },
        { type: 'address' },
        { type: 'address' },
        { type: 'address' },
        { type: 'uint120' },
        { type: 'uint48' },
        { type: 'uint48' },
        { type: 'uint48' },
        { type: 'uint16' },
        { type: 'uint16' },
        { type: 'address' },
        { type: 'uint256' },
      ],
      [
        TYPEHASH,
        pi.operator,
        pi.payer,
        pi.receiver,
        pi.token,
        pi.maxAmount,
        pi.preApprovalExpiry,
        pi.authorizationExpiry,
        pi.refundExpiry,
        pi.minFeeBps,
        pi.maxFeeBps,
        pi.feeReceiver,
        pi.salt,
      ],
    ),
  )
  return keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }, { type: 'bytes32' }], [BigInt(chainId), escrow, inner]))
}

/** The feeReceiver passed to capture: the one the PaymentInfo pins, else the configured one (the contract allows either). */
export function captureFeeReceiver(pi: PaymentInfo): Address {
  return pi.feeReceiver.toLowerCase() === zeroAddress ? chainConfig().feeReceiver : pi.feeReceiver
}

export function withZeroPayer(pi: PaymentInfo): PaymentInfo {
  return { ...pi, payer: zeroAddress }
}

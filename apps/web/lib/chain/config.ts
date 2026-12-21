import { getAddress, isAddress, type Address } from 'viem'
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts'

/** Commerce Payments v1.1.0. Same CREATE2 addresses on Base and Base Sepolia. Never the v1.0.0 ones. */
export const ESCROW_ADDRESS: Address = '0xf96815976523E00e65Be8f34cA5e64b4f41EB19c'
export const COLLECTOR_ADDRESS: Address = '0x8612dfdc421f80336cd14E8EF9cb1E765dB5ab88'

export type ChainName = 'base' | 'base-sepolia'

export const USDC_ADDRESS: Record<ChainName, Address> = {
  base: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  'base-sepolia': '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
}

/**
 * USDC EIP-712 domain name, read on chain with name() and checked against DOMAIN_SEPARATOR (2026-12-21).
 * Base mainnet is "USD Coin"; Base Sepolia is "USDC". Version is "2" on both.
 */
export const USDC_DOMAIN_NAME: Record<ChainName, string> = { base: 'USD Coin', 'base-sepolia': 'USDC' }

const CHAIN_ID: Record<ChainName, 8453 | 84532> = { base: 8453, 'base-sepolia': 84532 }
const DEFAULT_RPC: Record<ChainName, string> = {
  base: 'https://mainnet.base.org',
  'base-sepolia': 'https://sepolia.base.org',
}

/** Stand-in operator for the fake escrow when no key is set. Holds nothing, signs nothing. */
export const FAKE_OPERATOR: Address = '0x000000000000000000000000000000000000fa4e' // EIP-55: all lower case is its checksum form

export type ChainConfig = {
  chain: ChainName
  chainId: 8453 | 84532
  usdc: Address
  usdcDomainName: string
  escrow: Address
  collector: Address
  rpcUrl: string
  /** Lazy: reading it without KIT_OPERATOR_PRIVATE_KEY throws, unless the fake escrow is on. */
  readonly operator: Address
  /** KIT_FEE_ADDRESS, else the operator (so it is lazy too). On base, KIT_FEE_ADDRESS is required. */
  readonly feeReceiver: Address
}

export function fakeEscrowOn(): boolean {
  return process.env.KIT_FAKE_ESCROW === '1' && process.env.NODE_ENV !== 'production'
}

function chainName(): ChainName {
  const raw = process.env.KIT_CHAIN?.trim() || 'base-sepolia'
  if (raw !== 'base' && raw !== 'base-sepolia') throw new Error('KIT_CHAIN must be base or base-sepolia')
  return raw
}

/**
 * The operator account. Only the real escrow calls this. The error never includes the key,
 * and the key is never cached in a module variable.
 */
export function operatorAccount(): PrivateKeyAccount {
  const key = process.env.KIT_OPERATOR_PRIVATE_KEY?.trim()
  if (!key) throw new Error('KIT_OPERATOR_PRIVATE_KEY is not set')
  try {
    return privateKeyToAccount((key.startsWith('0x') ? key : `0x${key}`) as `0x${string}`)
  } catch {
    throw new Error('KIT_OPERATOR_PRIVATE_KEY is not a valid private key')
  }
}

function operatorAddress(): Address {
  if (!process.env.KIT_OPERATOR_PRIVATE_KEY?.trim() && fakeEscrowOn()) return FAKE_OPERATOR
  return operatorAccount().address
}

export function chainConfig(): ChainConfig {
  const chain = chainName()
  const feeRaw = process.env.KIT_FEE_ADDRESS?.trim()
  if (feeRaw && !isAddress(feeRaw, { strict: false })) throw new Error('KIT_FEE_ADDRESS is not an address')
  const fee = feeRaw ? getAddress(feeRaw) : null
  // Mainnet never falls back to the operator for fees: the fee address must be named (I1).
  if (chain === 'base' && !fee) throw new Error('KIT_FEE_ADDRESS must be set to a valid address when KIT_CHAIN=base')
  return {
    chain,
    chainId: CHAIN_ID[chain],
    usdc: USDC_ADDRESS[chain],
    usdcDomainName: USDC_DOMAIN_NAME[chain],
    escrow: ESCROW_ADDRESS,
    collector: COLLECTOR_ADDRESS,
    rpcUrl: process.env.KIT_RPC_URL?.trim() || DEFAULT_RPC[chain],
    get operator() {
      return operatorAddress()
    },
    get feeReceiver() {
      return fee ?? operatorAddress()
    },
  }
}

/**
 * The running chain's id. Every kit.bookings and kit.operator_txs query filters by it and every insert
 * stores it, so rows of another chain (Sepolia rows on mainnet) never move a nonce, a sweep or a list.
 */
export function currentChainId(): 8453 | 84532 {
  // Reads only the chain name, never the fee check, so pages that take no payment keep working
  // even if KIT_FEE_ADDRESS is missing on mainnet. Payment paths still go through chainConfig().
  return CHAIN_ID[chainName()]
}

import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  http,
  isAddressEqual,
  TransactionReceiptNotFoundError,
  WaitForTransactionReceiptTimeoutError,
  type Hex,
} from 'viem'
import { base, baseSepolia } from 'viem/chains'
import { chainConfig, operatorAccount } from './config'
import { escrowAbi } from './abi'
import { captureFeeReceiver, withZeroPayer, type PaymentInfo } from './payment-info'
import { asEscrowError, EscrowError, type EscrowState, type TxReceiptStatus } from './errors'
import type { Escrow } from './escrow'

const RECEIPT_TIMEOUT_MS = 60_000

function clients() {
  const cfg = chainConfig()
  const chain = cfg.chainId === 8453 ? base : baseSepolia
  const transport = http(cfg.rpcUrl)
  return { cfg, chain, pub: createPublicClient({ chain, transport }) }
}

// Raw viem errors can quote the RPC URL (which may hold an API key); every read wraps them, redacted.
async function readHash(pi: PaymentInfo): Promise<Hex> {
  const { cfg, pub } = clients()
  try {
    return await pub.readContract({ address: cfg.escrow, abi: escrowAbi, functionName: 'getHash', args: [pi] })
  } catch (e) {
    throw asEscrowError(e, 'getHash failed')
  }
}

async function readState(pi: PaymentInfo): Promise<EscrowState> {
  const { cfg, pub } = clients()
  const h = await readHash(pi)
  try {
    const [collected, capturable, refundable] = await pub.readContract({
      address: cfg.escrow,
      abi: escrowAbi,
      functionName: 'paymentState',
      args: [h],
    })
    return { collected, capturable, refundable }
  } catch (e) {
    throw asEscrowError(e, 'paymentState failed')
  }
}

async function readReceipt(hash: Hex): Promise<TxReceiptStatus> {
  const { pub } = clients()
  try {
    const r = await pub.getTransactionReceipt({ hash })
    return r.status === 'success' ? 'success' : 'reverted'
  } catch (e) {
    if (e instanceof TransactionReceiptNotFoundError) return 'pending'
    throw asEscrowError(e, 'receipt lookup failed')
  }
}

type Write =
  | { functionName: 'authorize'; args: readonly [PaymentInfo, bigint, `0x${string}`, Hex] }
  | { functionName: 'capture'; args: readonly [PaymentInfo, bigint, bigint, `0x${string}`] }
  | { functionName: 'void'; args: readonly [PaymentInfo] }

function revertName(e: unknown): string | undefined {
  if (!(e instanceof BaseError)) return undefined
  const r = e.walk((x) => x instanceof ContractFunctionRevertedError)
  if (!(r instanceof ContractFunctionRevertedError)) return undefined
  // Error(string) reverts (e.g. from USDC) carry their text in `reason`.
  const name = r.data?.errorName
  return name && name !== 'Error' ? name : (r.reason ?? name ?? 'unknown')
}

/** Simulate (so reverts are caught before anything is sent), send, then wait up to 60s for a successful receipt. */
async function send(pi: PaymentInfo, w: Write): Promise<Hex> {
  const { cfg, chain, pub } = clients()
  const account = operatorAccount()
  if (!isAddressEqual(account.address, pi.operator)) {
    throw new EscrowError('wrong_operator', 'payment operator is not the configured operator')
  }
  const wallet = createWalletClient({ account, chain, transport: http(cfg.rpcUrl) })
  let hash: Hex
  try {
    const { request } = await pub.simulateContract({ account, address: cfg.escrow, abi: escrowAbi, ...w } as Parameters<
      typeof pub.simulateContract
    >[0])
    hash = await wallet.writeContract(request as Parameters<typeof wallet.writeContract>[0])
  } catch (e) {
    const name = revertName(e)
    if (name === 'PaymentAlreadyCollected') throw new EscrowError('already_collected', 'payment already collected')
    if (name === 'ZeroAuthorization' || name === 'InsufficientAuthorization')
      throw new EscrowError('nothing_capturable', `escrow refused: ${name}`)
    if (name === 'FeeAmountOutOfRange' || name === 'ExceedsMaxAmount' || name === 'ZeroAmount')
      throw new EscrowError('bad_amount', `escrow refused: ${name}`)
    if (name) throw new EscrowError('reverted', `escrow refused: ${name}`)
    throw asEscrowError(e, `${w.functionName} not sent`)
  }
  // From here on the tx was sent: every error carries its hash so the caller re-reads state before retrying.
  try {
    const receipt = await pub.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS })
    if (receipt.status !== 'success') throw new EscrowError('reverted', `${w.functionName} reverted`, hash)
  } catch (e) {
    if (e instanceof EscrowError) throw e
    if (e instanceof WaitForTransactionReceiptTimeoutError)
      throw new EscrowError('timeout', `${w.functionName} sent but no receipt within 60s`, hash)
    throw asEscrowError(e, `${w.functionName} sent, then failed`, hash)
  }
  return hash
}

export const realEscrow: Escrow = {
  nonce(pi) {
    return readHash(withZeroPayer(pi))
  },
  hash(pi) {
    return readHash(pi)
  },
  state(pi) {
    return readState(pi)
  },
  async authorize(pi, signature) {
    if ((await readState(pi)).collected) throw new EscrowError('already_collected', 'payment already collected')
    return send(pi, { functionName: 'authorize', args: [pi, pi.maxAmount, chainConfig().collector, signature] })
  },
  async capture(pi, amount, fee) {
    const s = await readState(pi)
    if (amount <= 0n) throw new EscrowError('bad_amount', 'amount must be above zero')
    if (amount > s.capturable) throw new EscrowError('nothing_capturable', 'nothing capturable for that amount')
    // A PaymentInfo with a fee receiver pins it; otherwise the configured one gets the fee.
    return send(pi, { functionName: 'capture', args: [pi, amount, fee, captureFeeReceiver(pi)] })
  },
  async void(pi) {
    if ((await readState(pi)).capturable === 0n) throw new EscrowError('nothing_capturable', 'nothing to void')
    return send(pi, { functionName: 'void', args: [pi] })
  },
  receipt(hash) {
    return readReceipt(hash)
  },
}

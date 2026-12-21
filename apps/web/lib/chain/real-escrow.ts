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
import { asEscrowError, EscrowError, type EscrowState, type TxReceiptStatus, type WriteResult } from './errors'
import type { Escrow, EscrowCall } from './escrow'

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

/** 60s; outside production KIT_RECEIPT_TIMEOUT_MS may shorten it (tests hold txs in a non-mining mempool). */
function receiptTimeoutMs(): number {
  if (process.env.NODE_ENV === 'production') return RECEIPT_TIMEOUT_MS
  const n = Number(process.env.KIT_RECEIPT_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : RECEIPT_TIMEOUT_MS
}

type Fees = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }
/** A replacement: same nonce, higher fees, and the original's gas when known (the pending original would make an estimate revert). */
type Replace = { nonce: number; fees: Fees; gas?: bigint }

/**
 * Simulate (so reverts are caught before anything is sent), send with an explicit nonce, then wait for a
 * successful receipt. Once sent, every error carries the hash and nonce.
 */
async function send(pi: PaymentInfo, w: Write, opts: Partial<Replace> = {}): Promise<WriteResult> {
  const { cfg, chain, pub } = clients()
  const account = operatorAccount()
  if (!isAddressEqual(account.address, pi.operator)) {
    throw new EscrowError('wrong_operator', 'payment operator is not the configured operator')
  }
  const wallet = createWalletClient({ account, chain, transport: http(cfg.rpcUrl) })
  let hash: Hex
  let nonce: number
  try {
    nonce = opts.nonce ?? (await pub.getTransactionCount({ address: account.address, blockTag: 'pending' }))
    // Simulate on the latest block: a replacement must not see the pending tx it replaces.
    const { request } = await pub.simulateContract({ account, address: cfg.escrow, abi: escrowAbi, ...w, blockTag: 'latest' } as Parameters<
      typeof pub.simulateContract
    >[0])
    const extra = { nonce, ...(opts.fees ?? {}), ...(opts.gas ? { gas: opts.gas } : {}) }
    hash = await wallet.writeContract({ ...request, ...extra } as Parameters<typeof wallet.writeContract>[0])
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
  const timeout = receiptTimeoutMs()
  try {
    let replacedBy: string | null = null
    const receipt = await pub.waitForTransactionReceipt({
      hash,
      timeout,
      onReplaced: (r) => {
        replacedBy = r.reason
      },
    })
    // A same-call replacement ('repriced') is ours: report its hash. Anything else took our nonce.
    if (replacedBy && replacedBy !== 'repriced') throw new EscrowError('unknown', `${w.functionName} was replaced (${replacedBy})`, hash, nonce)
    if (receipt.status !== 'success') throw new EscrowError('reverted', `${w.functionName} reverted`, receipt.transactionHash, nonce)
    return { hash: receipt.transactionHash, nonce }
  } catch (e) {
    if (e instanceof EscrowError) throw e
    if (e instanceof WaitForTransactionReceiptTimeoutError)
      throw new EscrowError('timeout', `${w.functionName} sent but no receipt within ${Math.round(timeout / 1000)}s`, hash, nonce)
    throw asEscrowError(e, `${w.functionName} sent, then failed`, hash, nonce)
  }
}

function writeFor(call: EscrowCall): Write {
  if (call.op === 'authorize') return { functionName: 'authorize', args: [call.pi, call.pi.maxAmount, chainConfig().collector, call.signature] }
  // A PaymentInfo with a fee receiver pins it; otherwise the configured one gets the fee.
  if (call.op === 'capture') return { functionName: 'capture', args: [call.pi, call.amount, call.fee, captureFeeReceiver(call.pi)] }
  return { functionName: 'void', args: [call.pi] }
}

/** At least 1.25x, rounded up. */
const bump = (x: bigint) => (x * 125n + 99n) / 100n

async function replacement(nonce: number, previous: Hex | null): Promise<Replace> {
  const { pub } = clients()
  if (previous) {
    try {
      const t = (await pub.getTransaction({ hash: previous })) as { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint; gas?: bigint }
      if (t.maxFeePerGas && t.maxPriorityFeePerGas)
        return { nonce, fees: { maxFeePerGas: bump(t.maxFeePerGas), maxPriorityFeePerGas: bump(t.maxPriorityFeePerGas) }, gas: t.gas }
    } catch {
      // unknown to the node (dropped): fall back to the estimate
    }
  }
  try {
    const est = await pub.estimateFeesPerGas()
    return { nonce, fees: { maxFeePerGas: est.maxFeePerGas * 2n, maxPriorityFeePerGas: est.maxPriorityFeePerGas * 2n } }
  } catch (e) {
    throw asEscrowError(e, 'fee estimate failed')
  }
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
    return send(pi, writeFor({ op: 'authorize', pi, signature }))
  },
  async capture(pi, amount, fee) {
    if (amount <= 0n) throw new EscrowError('bad_amount', 'amount must be above zero')
    const s = await readState(pi)
    if (amount > s.capturable) throw new EscrowError('nothing_capturable', 'nothing capturable for that amount')
    return send(pi, writeFor({ op: 'capture', pi, amount, fee }))
  },
  async void(pi) {
    if ((await readState(pi)).capturable === 0n) throw new EscrowError('nothing_capturable', 'nothing to void')
    return send(pi, writeFor({ op: 'void', pi }))
  },
  receipt(hash) {
    return readReceipt(hash)
  },
  async operatorNonce() {
    const { pub } = clients()
    const address = operatorAccount().address
    try {
      const [latest, pending] = await Promise.all([
        pub.getTransactionCount({ address, blockTag: 'latest' }),
        pub.getTransactionCount({ address, blockTag: 'pending' }),
      ])
      return { latest, pending }
    } catch (e) {
      throw asEscrowError(e, 'nonce lookup failed')
    }
  },
  async resend(call, nonce, previous) {
    return send(call.pi, writeFor(call), await replacement(nonce, previous))
  },
}

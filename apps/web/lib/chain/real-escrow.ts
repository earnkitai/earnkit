import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  encodeFunctionData,
  http,
  isAddressEqual,
  keccak256,
  NonceTooLowError,
  TransactionReceiptNotFoundError,
  type Hex,
} from 'viem'
import { base, baseSepolia } from 'viem/chains'
import { chainConfig, operatorAccount } from './config'
import { escrowAbi } from './abi'
import { withZeroPayer, type PaymentInfo } from './payment-info'
import { asEscrowError, EscrowError, type EscrowState, type TxReceiptStatus } from './errors'
import type { Escrow, Fees, OperatorCall } from './escrow'

const RECEIPT_TIMEOUT_MS = 60_000

function clients() {
  const cfg = chainConfig()
  const chain = cfg.chainId === 8453 ? base : baseSepolia
  const transport = http(cfg.rpcUrl)
  return { cfg, chain, pub: createPublicClient({ chain, transport }) }
}

// Raw viem errors can quote the RPC URL (which may hold an API key); every call wraps them, redacted.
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

function checkOperator(call: OperatorCall) {
  if (!isAddressEqual(operatorAccount().address, call.args[0].operator)) {
    throw new EscrowError('wrong_operator', 'payment operator is not the configured operator')
  }
}

function contractCall(call: OperatorCall) {
  return { abi: escrowAbi, functionName: call.fn, args: call.args } as const
}

/** Nodes answer these when the tx (or another for its nonce) is already known: its fate is read by receipt. */
const KNOWN = /already known|already imported|known transaction|already exists|nonce too low/i
/** A same-nonce replacement whose fees are not enough over the one it replaces (final: resending it can't help). */
const UNDERPRICED = /underpriced|replacement fee too low/i

async function fees(): Promise<Fees> {
  const { pub } = clients()
  try {
    const f = await pub.estimateFeesPerGas()
    return { maxFeePerGas: f.maxFeePerGas, maxPriorityFeePerGas: f.maxPriorityFeePerGas }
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
  async neverLanded(pi, nonce) {
    const { cfg, pub } = clients()
    const h = await readHash(pi)
    try {
      // Everything at one block: a node that does not have it fails, it can't answer from an older one.
      const { number: blockNumber } = await pub.getBlock({ blockTag: 'latest' })
      const [[collected], next] = await Promise.all([
        pub.readContract({ address: cfg.escrow, abi: escrowAbi, functionName: 'paymentState', args: [h], blockNumber }),
        pub.getTransactionCount({ address: pi.operator, blockNumber }),
      ])
      return !collected && next > nonce
    } catch (e) {
      throw asEscrowError(e, 'payment check failed')
    }
  },
  async receipt(hash): Promise<TxReceiptStatus> {
    const { pub } = clients()
    try {
      const r = await pub.getTransactionReceipt({ hash })
      return r.status === 'success' ? 'success' : 'reverted'
    } catch (e) {
      if (e instanceof TransactionReceiptNotFoundError) return 'pending'
      throw asEscrowError(e, 'receipt lookup failed')
    }
  },
  async confirmedNonce() {
    const { pub } = clients()
    try {
      return await pub.getTransactionCount({ address: operatorAccount().address, blockTag: 'latest' })
    } catch (e) {
      throw asEscrowError(e, 'nonce lookup failed')
    }
  },
  estimateFees: fees,
  async prepare(call) {
    checkOperator(call)
    const { cfg, pub } = clients()
    const account = operatorAccount()
    let gas: bigint
    try {
      // On the latest block: a pending tx of ours for another payment must not affect this one.
      await pub.simulateContract({ account, address: cfg.escrow, ...contractCall(call), blockTag: 'latest' } as Parameters<typeof pub.simulateContract>[0])
      gas = await pub.estimateContractGas({ account, address: cfg.escrow, ...contractCall(call), blockTag: 'latest' } as Parameters<
        typeof pub.estimateContractGas
      >[0])
    } catch (e) {
      const name = revertName(e)
      if (name === 'PaymentAlreadyCollected') throw new EscrowError('already_collected', 'payment already collected')
      if (name === 'ZeroAuthorization' || name === 'InsufficientAuthorization') throw new EscrowError('nothing_capturable', `escrow refused: ${name}`)
      if (name === 'FeeAmountOutOfRange' || name === 'ExceedsMaxAmount' || name === 'ZeroAmount') throw new EscrowError('bad_amount', `escrow refused: ${name}`)
      if (name) throw new EscrowError('reverted', `escrow refused: ${name}`)
      throw asEscrowError(e, `${call.fn} simulation failed`)
    }
    // 20% headroom: state can shift a little between the estimate and the block.
    return { gas: (gas * 12n) / 10n, fees: await fees() }
  },
  async sign(call, tx) {
    checkOperator(call)
    const { cfg } = clients()
    try {
      const raw = await operatorAccount().signTransaction({
        type: 'eip1559',
        chainId: cfg.chainId,
        to: cfg.escrow,
        data: encodeFunctionData(contractCall(call) as Parameters<typeof encodeFunctionData>[0]),
        value: 0n,
        nonce: tx.nonce,
        gas: tx.gas,
        maxFeePerGas: tx.fees.maxFeePerGas,
        maxPriorityFeePerGas: tx.fees.maxPriorityFeePerGas,
      })
      return { raw, hash: keccak256(raw) }
    } catch (e) {
      throw asEscrowError(e, 'signing failed')
    }
  },
  async broadcast(raw) {
    const { pub } = clients()
    try {
      await pub.sendRawTransaction({ serializedTransaction: raw })
    } catch (e) {
      const text = e instanceof BaseError ? `${e.shortMessage} ${e.details ?? ''}` : e instanceof Error ? e.message : String(e)
      if (KNOWN.test(text) || (e instanceof BaseError && e.walk((x) => x instanceof NonceTooLowError))) return
      if (UNDERPRICED.test(text)) throw new EscrowError('underpriced', 'broadcast refused: replacement transaction underpriced')
      throw asEscrowError(e, 'broadcast failed')
    }
  },
  receiptWaitMs: receiptTimeoutMs,
}

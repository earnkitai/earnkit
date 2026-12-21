/**
 * Real escrow against a Base Sepolia fork. Skipped unless KIT_ANVIL=1 (needs `anvil` on PATH and network).
 *   KIT_ANVIL=1 npx tsx --test --test-concurrency=1 lib/chain/real-escrow.anvil.test.ts
 * KIT_SEPOLIA_RPC overrides the fork source (default https://sepolia.base.org).
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { createPublicClient, domainSeparator, encodeAbiParameters, parseAbi, http, keccak256, pad, toHex, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'
import { chainConfig } from './config'
import { erc20Abi } from './abi'
import { buildPaymentInfo, paymentInfoHash, receiveAuthTypedData, usdcUnits, withZeroPayer } from './payment-info'
import { EscrowError } from './escrow'
import { realEscrow } from './real-escrow'

const ON = process.env.KIT_ANVIL === '1'

// Anvil's default dev accounts (public test keys, hold nothing real).
const KEYS = {
  operator: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  payer: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  receiver: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  fee: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
} as const
const operator = privateKeyToAccount(KEYS.operator)
const payer = privateKeyToAccount(KEYS.payer)
const receiver = privateKeyToAccount(KEYS.receiver).address
const feeReceiver = privateKeyToAccount(KEYS.fee).address

// FiatTokenV2_2 balanceAndBlacklistStates mapping sits at slot 9 (high bit = blacklisted).
// Found with `cast storage <usdc> $(cast index address <usdc> 9)` returning the blacklist bit for the USDC contract itself.
const USDC_BALANCE_SLOT = 9n

let anvil: ChildProcess | undefined
let rpc = ''
const saved: Record<string, string | undefined> = {}

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer()
    s.unref()
    s.on('error', rej)
    s.listen(0, '127.0.0.1', () => {
      const a = s.address()
      s.close(() => (a && typeof a === 'object' ? res(a.port) : rej(new Error('no port'))))
    })
  })
}

async function startAnvil(): Promise<void> {
  const port = await freePort()
  const fork = process.env.KIT_SEPOLIA_RPC || 'https://sepolia.base.org'
  const proc = spawn('anvil', ['--fork-url', fork, '--port', String(port), '--silent'], { stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  proc.stderr?.on('data', (d) => (stderr += String(d)))
  anvil = proc
  rpc = `http://127.0.0.1:${port}`
  const pub = createPublicClient({ transport: http(rpc) })
  for (let i = 0; i < 120; i++) {
    if (proc.exitCode !== null) throw new Error(`anvil exited: ${stderr.slice(0, 500)}`)
    try {
      await pub.getChainId()
      return
    } catch {
      await new Promise((r) => setTimeout(r, 250))
    }
  }
  throw new Error(`anvil did not start: ${stderr.slice(0, 500)}`)
}

async function rpcCall(method: string, params: unknown[]) {
  const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  const j = (await r.json()) as { result?: unknown; error?: { message: string } }
  if (j.error) throw new Error(`${method}: ${j.error.message}`)
  return j.result
}

function pub() {
  return createPublicClient({ chain: baseSepolia, transport: http(rpc) })
}
async function usdc(addr: Address): Promise<bigint> {
  return pub().readContract({ address: chainConfig().usdc, abi: erc20Abi, functionName: 'balanceOf', args: [addr] })
}

async function setUsdc(addr: Address, amount: bigint) {
  const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [addr, USDC_BALANCE_SLOT]))
  await rpcCall('anvil_setStorageAt', [chainConfig().usdc, slot, pad(toHex(amount), { size: 32 })])
}

/** The fork's block time is the clock the contract checks, so build expiries from it. */
async function chainNow(): Promise<Date> {
  const b = await pub().getBlock()
  return new Date(Number(b.timestamp) * 1000)
}

let salt = BigInt(Date.now()) * 1000n
async function signed(totalCents: number) {
  salt += 1n
  await setUsdc(payer.address, usdcUnits(100_000)) // back to 1000 USDC for each payment
  const pi = buildPaymentInfo({ payer: payer.address, receiver, totalCents, salt, now: await chainNow() })
  const nonce = await realEscrow.nonce(pi)
  const signature = await payer.signTypedData(receiveAuthTypedData(pi, nonce))
  return { pi, nonce, signature }
}

before(async () => {
  if (!ON) return
  for (const k of ['KIT_CHAIN', 'KIT_RPC_URL', 'KIT_OPERATOR_PRIVATE_KEY', 'KIT_FEE_ADDRESS', 'KIT_FAKE_ESCROW']) saved[k] = process.env[k]
  try {
    await startAnvil()
  } catch (e) {
    // The public RPC can rate-limit the fork. One retry, then fail loudly (never fake it).
    anvil?.kill('SIGKILL')
    await new Promise((r) => setTimeout(r, 3000))
    await startAnvil().catch((e2) => {
      throw new Error(`anvil fork failed twice: ${String(e)} / ${String(e2)}`)
    })
  }
  process.env.KIT_CHAIN = 'base-sepolia'
  process.env.KIT_RPC_URL = rpc
  process.env.KIT_OPERATOR_PRIVATE_KEY = KEYS.operator
  process.env.KIT_FEE_ADDRESS = feeReceiver
  delete process.env.KIT_FAKE_ESCROW
  await setUsdc(payer.address, usdcUnits(100_000)) // 1000 USDC
})

after(() => {
  anvil?.kill('SIGKILL')
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

const opts = { skip: ON ? false : 'set KIT_ANVIL=1 to run against an anvil fork', timeout: 180_000 }

test('fork setup: payer holds 1000 USDC, operator is anvil account 0', opts, async () => {
  assert.equal(await usdc(payer.address), 1000_000000n)
  assert.equal(chainConfig().operator, operator.address)
  assert.equal(chainConfig().chainId, await pub().getChainId())
})

test('our USDC EIP-712 domain matches the token DOMAIN_SEPARATOR', opts, async () => {
  const { pi, nonce } = await signed(59400)
  const onChain = await pub().readContract({
    address: chainConfig().usdc,
    abi: parseAbi(['function DOMAIN_SEPARATOR() view returns (bytes32)']),
    functionName: 'DOMAIN_SEPARATOR',
  })
  assert.equal(domainSeparator({ domain: receiveAuthTypedData(pi, nonce).domain }), onChain)
})

test('on-chain getHash matches the local mirror (and the nonce zeroes the payer)', opts, async () => {
  const { pi, nonce } = await signed(59400)
  assert.equal(await realEscrow.hash(pi), paymentInfoHash(pi, 84532))
  assert.equal(nonce, paymentInfoHash(withZeroPayer(pi), 84532))
})

test('authorize then capture: creator gets the price, fee receiver gets the fee', opts, async () => {
  const { pi, signature } = await signed(59400) // $540 price + $54 fee
  const payer0 = await usdc(payer.address)
  const recv0 = await usdc(receiver)
  const fee0 = await usdc(feeReceiver)

  const tx = await realEscrow.authorize(pi, signature)
  assert.match(tx.hash, /^0x[0-9a-f]{64}$/)
  assert.equal(typeof tx.nonce, 'number')
  assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 594_000000n, refundable: 0n })
  assert.equal(await usdc(payer.address), payer0 - 594_000000n)

  await realEscrow.capture(pi, usdcUnits(59400), usdcUnits(5400))
  assert.equal(await usdc(receiver), recv0 + 540_000000n)
  assert.equal(await usdc(feeReceiver), fee0 + 54_000000n)
  assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 0n, refundable: 594_000000n })
})

test('receipt: success for a write we sent, pending for an unknown hash', opts, async () => {
  const { pi, signature } = await signed(10000)
  const tx = (await realEscrow.authorize(pi, signature)).hash
  assert.equal(await realEscrow.receipt(tx), 'success')
  assert.equal(await realEscrow.receipt(`0x${'ab'.repeat(32)}`), 'pending')
  await realEscrow.void(pi)
})

test('a stalled write is replaced in the same nonce slot at a higher fee; only the replacement lands', opts, async () => {
  const { pi, signature } = await signed(10000)
  await realEscrow.authorize(pi, signature)
  process.env.KIT_RECEIPT_TIMEOUT_MS = '1500'
  await rpcCall('evm_setAutomine', [false])
  try {
    const before = await realEscrow.operatorNonce()
    const e1 = (await realEscrow.void(pi).catch((x: unknown) => x)) as EscrowError
    assert.ok(e1 instanceof EscrowError && e1.code === 'timeout' && e1.txHash, String(e1))
    assert.equal(e1.nonce, before.pending)
    assert.deepEqual(await realEscrow.operatorNonce(), { latest: before.latest, pending: before.pending + 1 })
    const t1 = (await pub().getTransaction({ hash: e1.txHash! })) as { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }
    const e2 = (await realEscrow.resend({ op: 'void', pi }, e1.nonce!, e1.txHash!).catch((x: unknown) => x)) as EscrowError
    assert.ok(e2 instanceof EscrowError && e2.code === 'timeout' && e2.txHash && e2.txHash !== e1.txHash, String(e2))
    assert.equal(e2.nonce, e1.nonce)
    const t2 = (await pub().getTransaction({ hash: e2.txHash! })) as { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; nonce: number }
    assert.equal(t2.nonce, e1.nonce)
    assert.ok(t2.maxFeePerGas * 100n >= t1.maxFeePerGas * 125n)
    assert.ok(t2.maxPriorityFeePerGas * 100n >= t1.maxPriorityFeePerGas * 125n)
    await rpcCall('evm_mine', [])
    assert.equal(await realEscrow.receipt(e2.txHash!), 'success')
    assert.equal(await realEscrow.receipt(e1.txHash!), 'pending') // replaced: no receipt ever
    assert.equal((await realEscrow.operatorNonce()).latest, before.latest + 1)
    assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 0n, refundable: 0n })
  } finally {
    await rpcCall('evm_setAutomine', [true])
    delete process.env.KIT_RECEIPT_TIMEOUT_MS
  }
})

test('authorize then void: payer gets the full amount back', opts, async () => {
  const { pi, signature } = await signed(59400)
  const payer0 = await usdc(payer.address)
  await realEscrow.authorize(pi, signature)
  assert.equal(await usdc(payer.address), payer0 - 594_000000n)
  await realEscrow.void(pi)
  assert.equal(await usdc(payer.address), payer0)
  assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 0n, refundable: 0n })
  await assert.rejects(realEscrow.void(pi), (e: unknown) => e instanceof EscrowError && e.code === 'nothing_capturable')
})

test('authorize twice with the same pi: second is refused before sending', opts, async () => {
  const { pi, signature } = await signed(10000)
  await realEscrow.authorize(pi, signature)
  const nonceBefore = await pub().getTransactionCount({ address: operator.address })
  await assert.rejects(realEscrow.authorize(pi, signature), (e: unknown) => e instanceof EscrowError && e.code === 'already_collected')
  assert.equal(await pub().getTransactionCount({ address: operator.address }), nonceBefore)
  await realEscrow.void(pi)
})

test('capture with a fee over 10% is refused by simulation, nothing sent', opts, async () => {
  const { pi, signature } = await signed(10000)
  await realEscrow.authorize(pi, signature)
  const nonceBefore = await pub().getTransactionCount({ address: operator.address })
  await assert.rejects(realEscrow.capture(pi, usdcUnits(10000), usdcUnits(1001)), (e: unknown) => e instanceof EscrowError && e.code === 'bad_amount')
  await assert.rejects(realEscrow.capture(pi, 0n, 0n), (e: unknown) => e instanceof EscrowError && e.code === 'bad_amount')
  assert.equal(await pub().getTransactionCount({ address: operator.address }), nonceBefore)
  await realEscrow.void(pi)
})

test('a pi whose operator is not our key is refused', opts, async () => {
  const { pi, signature } = await signed(10000)
  const other = { ...pi, operator: receiver }
  await assert.rejects(realEscrow.authorize(other, signature as Hex), (e: unknown) => e instanceof EscrowError && e.code === 'wrong_operator')
})

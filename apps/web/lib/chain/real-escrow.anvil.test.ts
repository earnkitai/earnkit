/**
 * Real escrow against a Base Sepolia or Base mainnet fork, every write through the outbox (so it needs the test DB).
 * Skipped unless KIT_ANVIL=1 (needs `anvil` on PATH and network):
 *   KIT_ANVIL=1 DATABASE_URL=postgresql://localhost:5432/earnkit_test npx tsx --test --test-concurrency=1 lib/chain/real-escrow.anvil.test.ts
 *   KIT_ANVIL=1 KIT_ANVIL_CHAIN=base DATABASE_URL=... (the same tests on a mainnet fork)
 * KIT_ANVIL_CHAIN: base-sepolia (default) or base. KIT_SEPOLIA_RPC / KIT_BASE_RPC override the fork source
 * (default https://sepolia.base.org / https://mainnet.base.org).
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { createPublicClient, createWalletClient, domainSeparator, encodeAbiParameters, parseAbi, http, keccak256, pad, toHex, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { base, baseSepolia } from 'viem/chains'
import { chainConfig, currentChainId } from './config'
import { erc20Abi, escrowAbi } from './abi'
import { buildPaymentInfo, paymentInfoHash, receiveAuthTypedData, usdcUnits, withZeroPayer, type PaymentInfo } from './payment-info'
import { EscrowError, type EscrowCall } from './escrow'
import { realEscrow } from './real-escrow'
import { getOperatorTx, resolveOperatorTx, sendOperatorTx } from './outbox'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { act, authorizeAndFund, getBooking, settle } from '../booking/store'
import { returnExtras } from '../booking/payments'
import type { Booking } from '../booking/machine'
import { preparePayment, submitSignature } from '../booking/pay'
import { fundFromLock, prepareLock, submitLock } from '../booking/lock'
import { acceptRequest } from '../booking/request'
import { REPLY_MS } from '../booking/machine'
import { seedAccept, seedPayment, seedRequest } from '../booking/test-seed'

const ON = process.env.KIT_ANVIL === '1' && isTestDb()
/** Which fork: Base Sepolia (default) or Base mainnet. */
const FORK = process.env.KIT_ANVIL_CHAIN === 'base' ? 'base' : 'base-sepolia'
const FORK_CHAIN = FORK === 'base' ? base : baseSepolia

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
  const fork = FORK === 'base' ? process.env.KIT_BASE_RPC || 'https://mainnet.base.org' : process.env.KIT_SEPOLIA_RPC || 'https://sepolia.base.org'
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
  return createPublicClient({ chain: FORK_CHAIN, transport: http(rpc) })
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
  for (const k of ['KIT_CHAIN', 'KIT_RPC_URL', 'KIT_OPERATOR_PRIVATE_KEY', 'KIT_FEE_ADDRESS', 'KIT_FAKE_ESCROW', 'KIT_MAX_FEE_GWEI', 'KIT_OWNER_X_IDS'])
    saved[k] = process.env[k]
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
  process.env.KIT_CHAIN = FORK
  process.env.KIT_RPC_URL = rpc
  // Anvil's dev accounts carry EIP-7702 delegate code on Base mainnet and Base Sepolia: USDC would treat the payer as a contract
  // (ERC-1271) and refuse its ECDSA signature. Clear it so the payer is a plain EOA.
  await rpcCall('anvil_setCode', [payer.address, '0x'])
  process.env.KIT_OPERATOR_PRIVATE_KEY = KEYS.operator
  process.env.KIT_FEE_ADDRESS = feeReceiver
  delete process.env.KIT_FAKE_ESCROW
  // Anvil suggests a 1 gwei tip (Base fees are far lower); the cap must leave room for it and a replacement.
  process.env.KIT_MAX_FEE_GWEI = '10'
  await setUsdc(payer.address, usdcUnits(100_000)) // 1000 USDC
  await migrate()
  await resetKitForTests()
})

after(async () => {
  anvil?.kill('SIGKILL')
  if (ON) {
    await resetKitForTests()
    await sql.end()
  }
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

const opts = { skip: ON ? false : 'set KIT_ANVIL=1 (and DATABASE_URL=earnkit_test) to run against an anvil fork', timeout: 180_000 }

/** One write through the outbox (booking 0: no booking row), as the store sends it. */
async function write(call: EscrowCall) {
  const r = await sendOperatorTx(0, call, await chainNow())
  if (r.status !== 'landed') throw new Error(`write ${call.op}: ${r.status}`)
  return r
}
const authorize = (pi: PaymentInfo, signature: Hex) => write({ op: 'authorize', pi, signature })
const capture = (pi: PaymentInfo, amount: bigint, fee: bigint) => write({ op: 'capture', pi, amount, fee })
const voidIt = (pi: PaymentInfo) => write({ op: 'void', pi })

test('fork setup: payer holds 1000 USDC, operator is anvil account 0', opts, async () => {
  // A wrong balance slot would leave the payer's real (zero) balance: fail loudly here.
  assert.equal(await usdc(payer.address), 1000_000000n)
  assert.equal(chainConfig().chainId, FORK === 'base' ? 8453 : 84532)
  assert.equal(await pub().getCode({ address: payer.address }), undefined)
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
  assert.equal(await realEscrow.hash(pi), paymentInfoHash(pi, currentChainId()))
  assert.equal(nonce, paymentInfoHash(withZeroPayer(pi), currentChainId()))
})

test('authorize then capture: creator gets the price, fee receiver gets the fee', opts, async () => {
  const { pi, signature } = await signed(59400) // $540 price + $54 fee
  const payer0 = await usdc(payer.address)
  const recv0 = await usdc(receiver)
  const fee0 = await usdc(feeReceiver)

  const tx = await authorize(pi, signature)
  assert.match(tx.hash, /^0x[0-9a-f]{64}$/)
  assert.equal((await getOperatorTx(tx.nonce))!.status, 'landed')
  assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 594_000000n, refundable: 0n })
  assert.equal(await usdc(payer.address), payer0 - 594_000000n)

  await capture(pi, usdcUnits(59400), usdcUnits(5400))
  assert.equal(await usdc(receiver), recv0 + 540_000000n)
  assert.equal(await usdc(feeReceiver), fee0 + 54_000000n)
  assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 0n, refundable: 594_000000n })
})

test('receipt: success for a write we sent, pending for an unknown hash; the outbox nonce matches the chain', opts, async () => {
  const { pi, signature } = await signed(10000)
  const tx = await authorize(pi, signature)
  assert.equal(await realEscrow.receipt(tx.hash), 'success')
  assert.equal(await realEscrow.receipt(`0x${'ab'.repeat(32)}`), 'pending')
  assert.equal((await pub().getTransaction({ hash: tx.hash })).nonce, tx.nonce)
  assert.equal(await realEscrow.confirmedNonce(), tx.nonce + 1)
  await voidIt(pi)
})

test('a broadcast of a tx the node already has is not an error ("already imported" / "nonce too low")', opts, async () => {
  const { pi, signature } = await signed(10000)
  const tx = await authorize(pi, signature)
  const raw = (await getOperatorTx(tx.nonce))!.rawLast
  await realEscrow.broadcast(raw) // mined: nonce too low
  await rpcCall('evm_setAutomine', [false])
  try {
    const n = await realEscrow.confirmedNonce()
    const { raw: r2, hash } = await realEscrow.sign({ fn: 'void', args: [pi] }, { nonce: n, gas: 200_000n, fees: await realEscrow.estimateFees() })
    await realEscrow.broadcast(r2)
    await realEscrow.broadcast(r2) // already imported
    await rpcCall('anvil_dropTransaction', [hash])
  } finally {
    await rpcCall('evm_setAutomine', [true])
  }
  await voidIt(pi)
})

test('6a: a same-nonce replacement without enough fee bump is refused as underpriced (final, never retried)', opts, async () => {
  const { pi, signature } = await signed(10000)
  await authorize(pi, signature)
  await rpcCall('evm_setAutomine', [false])
  try {
    const n = await realEscrow.confirmedNonce()
    const fees = await realEscrow.estimateFees()
    const first = await realEscrow.sign({ fn: 'void', args: [pi] }, { nonce: n, gas: 200_000n, fees })
    await realEscrow.broadcast(first.raw)
    // Same fees, another gas limit: a different tx for the same slot, with no fee bump at all.
    const second = await realEscrow.sign({ fn: 'void', args: [pi] }, { nonce: n, gas: 199_999n, fees })
    await assert.rejects(realEscrow.broadcast(second.raw), (e: unknown) => e instanceof EscrowError && e.code === 'underpriced')
    await rpcCall('anvil_dropTransaction', [first.hash])
  } finally {
    await rpcCall('evm_setAutomine', [true])
  }
  await voidIt(pi)
})

test('a stalled write is replaced in the same nonce slot at a higher fee; only the replacement lands', opts, async () => {
  const { pi, signature } = await signed(10000)
  await authorize(pi, signature)
  process.env.KIT_RECEIPT_TIMEOUT_MS = '1500'
  await rpcCall('evm_setAutomine', [false])
  try {
    const t0 = await chainNow()
    const latest = await realEscrow.confirmedNonce()
    const r1 = await sendOperatorTx(0, { op: 'void', pi }, t0)
    assert.equal(r1.status, 'pending')
    assert.equal(r1.nonce, latest)
    const row1 = (await getOperatorTx(r1.nonce))!
    assert.equal(row1.status, 'sent')
    const row2 = await resolveOperatorTx(r1.nonce, new Date(t0.getTime() + 31 * 60_000))
    assert.equal(row2.replacements, 1)
    assert.equal(row2.hashes.length, 2)
    const [t1, t2] = await Promise.all(row2.hashes.map((hash) => pub().getTransaction({ hash }).catch(() => null)))
    assert.equal(t1, null) // anvil dropped the original from its pool when the replacement came in
    const tx2 = t2 as { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; nonce: number }
    assert.equal(tx2.nonce, r1.nonce)
    assert.ok(tx2.maxFeePerGas * 100n >= row1.maxFee * 125n)
    assert.ok(tx2.maxPriorityFeePerGas * 100n >= row1.prioFee * 125n)
    await rpcCall('evm_mine', [])
    const done = await resolveOperatorTx(r1.nonce, new Date(t0.getTime() + 32 * 60_000))
    assert.equal(done.status, 'landed')
    assert.equal(done.landedHash, row2.hashes[1])
    assert.equal(await realEscrow.receipt(row2.hashes[0]), 'pending') // replaced: no receipt ever
    assert.equal(await realEscrow.confirmedNonce(), latest + 1)
    assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 0n, refundable: 0n })
  } finally {
    await rpcCall('evm_setAutomine', [true])
    delete process.env.KIT_RECEIPT_TIMEOUT_MS
  }
})

test('authorize then void: payer gets the full amount back', opts, async () => {
  const { pi, signature } = await signed(59400)
  const payer0 = await usdc(payer.address)
  await authorize(pi, signature)
  assert.equal(await usdc(payer.address), payer0 - 594_000000n)
  await voidIt(pi)
  assert.equal(await usdc(payer.address), payer0)
  assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 0n, refundable: 0n })
  await assert.rejects(voidIt(pi), (e: unknown) => e instanceof EscrowError && e.code === 'nothing_capturable')
})

test('authorize twice with the same pi: second is refused before signing', opts, async () => {
  const { pi, signature } = await signed(10000)
  await authorize(pi, signature)
  const nonceBefore = await pub().getTransactionCount({ address: operator.address })
  const [rows] = await sql`select count(*)::int as n from operator_txs`
  await assert.rejects(authorize(pi, signature), (e: unknown) => e instanceof EscrowError && e.code === 'already_collected')
  assert.equal(await pub().getTransactionCount({ address: operator.address }), nonceBefore)
  assert.deepEqual((await sql`select count(*)::int as n from operator_txs`)[0], rows) // nothing recorded
  await voidIt(pi)
})

test('capture with a fee over 10% is refused by simulation, nothing sent', opts, async () => {
  const { pi, signature } = await signed(10000)
  await authorize(pi, signature)
  const nonceBefore = await pub().getTransactionCount({ address: operator.address })
  await assert.rejects(capture(pi, usdcUnits(10000), usdcUnits(1001)), (e: unknown) => e instanceof EscrowError && e.code === 'bad_amount')
  await assert.rejects(capture(pi, 0n, 0n), (e: unknown) => e instanceof EscrowError && e.code === 'bad_amount')
  assert.equal(await pub().getTransactionCount({ address: operator.address }), nonceBefore)
  await voidIt(pi)
})

test('neverLanded: only a spent nonce without the payment proves it; an extra landed payment is returned in full', opts, async () => {
  const never = await signed(10000)
  const next = await pub().getTransactionCount({ address: operator.address })
  assert.equal(await realEscrow.neverLanded(never.pi, next), false) // the nonce is open: it may still land
  const extra = await signed(20000)
  const payer0 = await usdc(payer.address)
  const id = 990001
  const first = await sendOperatorTx(id, { op: 'authorize', pi: extra.pi, signature: extra.signature }, await chainNow())
  assert.deepEqual([first.status, first.nonce], ['landed', next])
  assert.equal(await realEscrow.neverLanded(never.pi, next), true) // spent on something else
  assert.equal(await realEscrow.neverLanded(extra.pi, next), false) // it took the money

  // The booking points at another payment: the landed one goes back, once.
  const b = { id, salt: never.pi.salt.toString(), authTx: null } as unknown as Booking
  assert.equal(await usdc(payer.address), payer0 - 200_000000n)
  await sql`alter table booking_events disable trigger all`
  try {
    assert.deepEqual(await returnExtras(sql, b, await chainNow()), { pending: false, failed: [] })
    assert.equal(await usdc(payer.address), payer0)
    assert.deepEqual(await returnExtras(sql, b, await chainNow()), { pending: false, failed: [] })
    const voids = await sql`select nonce from operator_txs where booking_id = ${id} and op = 'void'`
    assert.equal(voids.length, 1)
  } finally {
    await sql`delete from booking_events where booking_id = ${id}`
    await sql`alter table booking_events enable trigger all`
  }
})

test('a pi whose operator is not our key is refused', opts, async () => {
  const { pi, signature } = await signed(10000)
  const other = { ...pi, operator: receiver }
  await assert.rejects(authorize(other, signature as Hex), (e: unknown) => e instanceof EscrowError && e.code === 'wrong_operator')
})

// ---- the store on the real chain: $594 lowered to $220, a held capture and its replacement ----

let people = 0
for (const which of ['original', 'replacement'] as const) {
  test(`store: $594 lowered to $220, held capture replaced; the ${which} is mined: exactly $220 moves`, opts, async () => {
    people += 1
    process.env.KIT_OWNER_X_IDS = 'anvil-owner'
    const t = await chainNow()
    const H = 3600_000
    const D = 24 * H
    const [c] = await sql`insert into creators (x_user_id, handle, handle_lc, name, payout_address)
      values (${'anvil-c' + people}, ${'ac' + people}, ${'ac' + people}, 'c', ${receiver}) returning id`
    const [f] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values (${'anvil-f' + people}, ${'af' + people}, ${'af' + people}, 'f') returning id`
    const { pi, signature } = await signed(59400)
    // Request, the creator's yes (receiver fixed), then the signed PaymentInfo stored as preparePayment would.
    const b = await seedRequest({ creatorId: Number(c.id), founderId: Number(f.id), now: t })
    await seedAccept(b.code, 'anvil-c' + people, receiver, t)
    const stored = { ...pi, maxAmount: pi.maxAmount.toString(), salt: pi.salt.toString() }
    await sql`update bookings set payment_info = ${sql.json(stored as never)}, salt = ${pi.salt.toString()}, payer = ${payer.address}, payment_built_at = ${t} where id = ${b.id}`
    const payer0 = await usdc(payer.address)
    const recv0 = await usdc(receiver)
    const fee0 = await usdc(feeReceiver)
    const funded = await authorizeAndFund(b.code, 'anvil-f' + people, signature, payer.address, t)
    assert.ok(!('error' in funded) && funded.state === 'funded', 'error' in funded ? funded.error : '')
    const creator = { xUserId: 'anvil-c' + people }
    await act(b.code, creator, 'live', { liveUrl: `https://x.com/a/status/${people}`, postId: String(people) }, new Date(t.getTime() + 2 * D))
    // v7.2 never lowers a held price; a $220 total is seeded on the live row so the remainder void is exercised.
    await sql`update bookings set price_cents = 20000, fee_cents = 2000, total_cents = 22000 where id = ${b.id}`
    const due = new Date(t.getTime() + 3 * D + H)
    const PRESENT = { seen: { post: 'present' as const } }

    process.env.KIT_RECEIPT_TIMEOUT_MS = '1500'
    await rpcCall('evm_setAutomine', [false])
    try {
      assert.equal((await settle(b.code, due, PRESENT)).state, 'live') // the capture is held in the mempool
      const held = (await sql`select pending_nonce from bookings where id = ${b.id}`)[0].pending_nonce
      const row1 = (await getOperatorTx(Number(held)))!
      assert.equal(row1.op, 'capture')
      const originalRaw = row1.rawLast
      assert.equal((await settle(b.code, new Date(due.getTime() + 29 * 60_000))).state, 'live') // waits
      assert.equal((await settle(b.code, new Date(due.getTime() + 31 * 60_000))).state, 'live') // replaced
      const row2 = (await getOperatorTx(row1.nonce))!
      assert.equal(row2.replacements, 1)
      assert.equal(row2.hashes[0], row1.hashes[0])
      if (which === 'original') {
        // Anvil keeps only the replacement; put the original back in its place.
        await rpcCall('anvil_dropTransaction', [row2.hashes[1]])
        await rpcCall('eth_sendRawTransaction', [originalRaw])
      }
      await rpcCall('evm_mine', [])
      const mined = which === 'original' ? row2.hashes[0] : row2.hashes[1]
      assert.equal(await realEscrow.receipt(mined), 'success')
    } finally {
      await rpcCall('evm_setAutomine', [true])
      delete process.env.KIT_RECEIPT_TIMEOUT_MS
    }
    const s = await settle(b.code, new Date(due.getTime() + 32 * 60_000)) // the landed capture completes; the rest is voided
    assert.equal(s.state, 'released')
    const [st] = [await realEscrow.state(pi)]
    assert.equal(st.refundable, 220000000n)
    assert.equal(st.capturable, 0n)
    assert.equal(await usdc(receiver), recv0 + 200_000000n)
    assert.equal(await usdc(feeReceiver), fee0 + 20_000000n)
    assert.equal(await usdc(payer.address), payer0 - 220_000000n)
    const caps = await sql`select nonce, status, hashes from operator_txs where booking_id = ${b.id} and op = 'capture'`
    assert.equal(caps.length, 1) // one nonce for the capture, ever
    assert.equal(caps[0].status, 'landed')
    console.log(`[anvil] ${which} mined: refundable ${st.refundable} capturable ${st.capturable}; creator +${(await usdc(receiver)) - recv0}, fee +${(await usdc(feeReceiver)) - fee0}, payer ${(await usdc(payer.address)) - payer0}`)
  })
}

test('pay after yes: an accepted request is prepared, signed as Base Account would (from = wallet) and funded; capture pays receiver and fee', opts, async () => {
  await setUsdc(payer.address, usdcUnits(100_000))
  const [maya] = await sql`insert into creators (x_user_id, handle, handle_lc, name, live, payout_address, price_video) values ('fx-maya', 'maya_builds', 'maya_builds', 'Maya Chen', true, ${receiver}, 540) returning id`
  const [tom] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values ('fx-tom', 'devtom', 'devtom', 'Tom') returning id`
  // Tom's free first booking is used, so this one carries the $54 fee.
  await sql`
    insert into bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, fee_waived, state, salt, funded_at, released_at, closed_at)
    values (${currentChainId()}, 'spentfree2', ${maya.id}, ${tom.id}, 'post', 'Earlier', 9500, 0, 9500, true, 'released', '1', now(), now(), now())`
  const now = await chainNow()
  const req = await seedRequest({ creatorId: Number(maya.id), founderId: Number(tom.id), now })
  await seedAccept(req.code, 'fx-maya', receiver, now)
  const p = await preparePayment(req.code, 'fx-tom', now)
  assert.ok(!('error' in p), 'error' in p ? p.error : '')
  assert.equal(p.totalCents, 59400)
  assert.equal(p.feeCents, 5400)
  assert.equal(p.paymentInfo.receiver, receiver)
  assert.equal(p.paymentInfo.payer, '0x0000000000000000000000000000000000000000')
  // What the browser signs: the server's typed data with `from` = the wallet (bigints back from strings).
  const td = p.typedData
  const message = { ...td.message, from: payer.address, value: BigInt(td.message.value), validAfter: BigInt(td.message.validAfter), validBefore: BigInt(td.message.validBefore) }
  const signature = await payer.signTypedData({ ...td, message } as never)
  const payer0 = await usdc(payer.address)
  const recv0 = await usdc(receiver)
  const fee0 = await usdc(feeReceiver)
  assert.deepEqual(await submitSignature(req.code, 'fx-tom', payer.address, signature), { ok: true })
  assert.equal(await usdc(payer.address), payer0 - 594_000000n)
  const funded = (await getBooking(req.code))!
  assert.equal(funded.state, 'funded')
  assert.equal(funded.payer, payer.address)
  assert.match(funded.authTx ?? '', /^0x[0-9a-f]{64}$/)
  assert.deepEqual(await realEscrow.state(funded.paymentInfo!), { collected: true, capturable: 594_000000n, refundable: 0n })

  // The creator posts; after the flag window the capture sends the price to the receiver fixed at the yes and the fee to the fee receiver.
  const D = 24 * 3600_000
  const live = await act(req.code, { xUserId: 'fx-maya' }, 'live', { liveUrl: 'https://x.com/maya_builds/status/77', postId: '77' }, new Date(now.getTime() + 2 * D))
  assert.ok(!('error' in live) && live.state === 'live', 'error' in live ? live.error : '')
  const s = await settle(req.code, new Date(now.getTime() + 3 * D + 3600_000), { seen: { post: 'present' } })
  assert.equal(s.state, 'released')
  assert.equal(await usdc(receiver), recv0 + 540_000000n)
  assert.equal(await usdc(feeReceiver), fee0 + 54_000000n)
  assert.deepEqual(await realEscrow.state(funded.paymentInfo!), { collected: true, capturable: 0n, refundable: 594_000000n })
})

// ---- a call (v8.0): 25% on top, exactly the 2000 bps cap ----

for (const end of ['capture', 'void'] as const) {
  test(`call: $200 is paid as $250 with a 2000 bps cap, then ${end}`, opts, async () => {
    await setUsdc(payer.address, usdcUnits(100_000))
    const [c] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values (${'call-c-' + end}, ${'cc' + end}, ${'cc' + end}, 'Person') returning id`
    const [f] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values (${'call-f-' + end}, ${'cf' + end}, ${'cf' + end}, 'Founder') returning id`
    const now = await chainNow()
    const req = await seedRequest({ creatorId: Number(c.id), founderId: Number(f.id), format: 'call', priceCents: 20000, now })
    const yes = await act(req.code, { xUserId: 'call-c-' + end }, 'accept', { receiver }, now)
    assert.ok(!('error' in yes), 'error' in yes ? yes.error : '')
    const p = await preparePayment(req.code, 'call-f-' + end, now)
    assert.ok(!('error' in p), 'error' in p ? p.error : '')
    assert.deepEqual([p.totalCents, p.feeCents, p.paymentInfo.maxFeeBps], [25000, 5000, 2000])
    const td = p.typedData
    const message = { ...td.message, from: payer.address, value: BigInt(td.message.value), validAfter: BigInt(td.message.validAfter), validBefore: BigInt(td.message.validBefore) }
    const signature = await payer.signTypedData({ ...td, message } as never)
    const payer0 = await usdc(payer.address)
    const recv0 = await usdc(receiver)
    const fee0 = await usdc(feeReceiver)
    assert.deepEqual(await submitSignature(req.code, 'call-f-' + end, payer.address, signature), { ok: true })
    const pi = (await getBooking(req.code))!.paymentInfo!
    assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 250_000000n, refundable: 0n })
    assert.equal(await usdc(payer.address), payer0 - 250_000000n)
    const D = 24 * 3600_000
    if (end === 'void') {
      const s = await act(req.code, { xUserId: 'call-c-' + end }, 'call_off', {}, now)
      assert.ok(!('error' in s) && s.state === 'refunded', 'error' in s ? s.error : s.state)
      assert.deepEqual([await usdc(payer.address), await usdc(receiver), await usdc(feeReceiver)], [payer0, recv0, fee0])
      assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 0n, refundable: 0n })
      return
    }
    // One unit over 20% of the total is over the cap: the contract itself refuses it, nothing is sent.
    await assert.rejects(capture(pi, 250_000000n, 50_000001n), (e: unknown) => e instanceof EscrowError && e.code === 'bad_amount')
    const callAt = new Date(now.getTime() + 2 * D)
    const live = await act(req.code, { xUserId: 'call-f-' + end }, 'set_time', { callAt }, now)
    assert.ok(!('error' in live), 'error' in live ? live.error : '')
    const s = await settle(req.code, new Date(callAt.getTime() + 15 * 60_000 + D))
    assert.equal(s.state, 'released')
    assert.deepEqual([await usdc(payer.address), await usdc(receiver), await usdc(feeReceiver)], [payer0 - 250_000000n, recv0 + 200_000000n, fee0 + 50_000000n])
    assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 0n, refundable: 250_000000n })
  })
}

// ---- lock it on yes (v7.3 Task 6) ----

const ymd = (d: Date) => d.toISOString().slice(0, 10)

/** A live creator with `receiver` saved and a founder whose free first booking is used. */
async function lockPeople(tag: string) {
  const [c] = await sql`insert into creators (x_user_id, handle, handle_lc, name, live, payout_address, price_video)
    values (${'lk-c-' + tag}, ${'lkc' + tag}, ${'lkc' + tag}, 'Creator', true, ${receiver}, 540) returning id`
  const [f] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values (${'lk-f-' + tag}, ${'lkf' + tag}, ${'lkf' + tag}, 'Founder') returning id`
  await sql`
    insert into bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, fee_waived, state, salt, funded_at, released_at, closed_at)
    values (${currentChainId()}, ${('lkfree' + tag + 'aaaa').slice(0, 10)}, ${c.id}, ${f.id}, 'post', 'Earlier', 9500, 0, 9500, true, 'released', '1', now(), now(), now())`
  return { creatorId: Number(c.id), founderId: Number(f.id), creatorX: 'lk-c-' + tag, founderX: 'lk-f-' + tag }
}

/** prepareLock, then the signature Base Account would make (from = the wallet), then submitLock (checked on chain). */
async function signLock(code: string, founderX: string, at: Date) {
  const p = await prepareLock(code, founderX, at)
  assert.ok(!('error' in p), 'error' in p ? p.error : '')
  const td = p.typedData
  const message = { ...td.message, from: payer.address, value: BigInt(td.message.value), validAfter: BigInt(td.message.validAfter), validBefore: BigInt(td.message.validBefore) }
  const signature = await payer.signTypedData({ ...td, message } as never)
  assert.deepEqual(await submitLock(code, founderX, payer.address, signature, at), { ok: true })
  return p
}

test('lock on yes: request, lock signed as Base Account would, accept funds on the fork; capture pays receiver and fee', opts, async () => {
  await setUsdc(payer.address, usdcUnits(100_000))
  const who = await lockPeople('a')
  const now = await chainNow()
  const req = await seedRequest({ creatorId: who.creatorId, founderId: who.founderId, now, priceCents: 54000 })
  const p = await signLock(req.code, who.founderX, now)
  assert.equal(p.totalCents, 59400)
  assert.equal(p.paymentInfo.receiver, receiver)
  assert.equal(p.paymentInfo.preApprovalExpiry, Math.floor((now.getTime() + REPLY_MS) / 1000))
  // A signature from another wallet is refused (the chain check), and nothing is on chain before the yes.
  const other = privateKeyToAccount(KEYS.fee)
  const r2 = await seedRequest({ creatorId: who.creatorId, founderId: who.founderId, now, priceCents: 54000 })
  const p2 = await prepareLock(r2.code, who.founderX, now)
  assert.ok(!('error' in p2))
  const bad = await other.signTypedData({ ...p2.typedData, message: { ...p2.typedData.message, from: other.address, value: BigInt(p2.typedData.message.value), validAfter: 0n, validBefore: BigInt(p2.typedData.message.validBefore) } } as never)
  assert.ok('error' in (await submitLock(r2.code, who.founderX, payer.address, bad, now)))
  const locked = (await getBooking(req.code))!.lock!
  assert.deepEqual(await realEscrow.state({ ...locked.paymentInfo, payer: payer.address }), { collected: false, capturable: 0n, refundable: 0n })

  const payer0 = await usdc(payer.address)
  const recv0 = await usdc(receiver)
  const fee0 = await usdc(feeReceiver)
  const D = 24 * 3600_000
  const yes = await acceptRequest(req.code, who.creatorX, { dueAt: ymd(new Date(now.getTime() + 10 * D)) }, now)
  assert.ok(!('error' in yes), 'error' in yes ? yes.error : '')
  const funded = (await getBooking(req.code))!
  assert.equal(funded.state, 'funded')
  assert.equal(funded.salt, locked.salt)
  assert.equal(await usdc(payer.address), payer0 - 594_000000n)
  assert.deepEqual(await realEscrow.state(funded.paymentInfo!), { collected: true, capturable: 594_000000n, refundable: 0n })
  const auths = await sql`select count(*)::int as n from operator_txs where booking_id = ${funded.id} and op = 'authorize'`
  assert.equal(auths[0].n, 1)
  // A second fund from the same lock sends nothing.
  assert.deepEqual(await fundFromLock(req.code, now), { funded: true })
  assert.equal((await sql`select count(*)::int as n from operator_txs where booking_id = ${funded.id} and op = 'authorize'`)[0].n, 1)

  const live = await act(req.code, { xUserId: who.creatorX }, 'live', { liveUrl: 'https://x.com/lkc/status/91', postId: '91' }, new Date(now.getTime() + 2 * D))
  assert.ok(!('error' in live) && live.state === 'live', 'error' in live ? live.error : '')
  const s = await settle(req.code, new Date(now.getTime() + 3 * D + 3600_000), { seen: { post: 'present' } })
  assert.equal(s.state, 'released')
  assert.equal(await usdc(receiver), recv0 + 540_000000n)
  assert.equal(await usdc(feeReceiver), fee0 + 54_000000n)
})

test('lock on yes: accept after the window falls back and the chain shows nothing collected', opts, async () => {
  await setUsdc(payer.address, usdcUnits(100_000))
  const who = await lockPeople('b')
  const now = await chainNow()
  // Sent 72h - 90s ago: at the yes, the signed pre-approval has 90 seconds left (inside the 2-minute margin).
  const sentAt = new Date(now.getTime() - REPLY_MS + 90_000)
  const req = await seedRequest({ creatorId: who.creatorId, founderId: who.founderId, now: sentAt, priceCents: 54000 })
  await signLock(req.code, who.founderX, sentAt)
  const payer0 = await usdc(payer.address)
  const yes = await acceptRequest(req.code, who.creatorX, { dueAt: ymd(new Date(now.getTime() + 10 * 24 * 3600_000)) }, now)
  assert.ok(!('error' in yes), 'error' in yes ? yes.error : '')
  const b = (await getBooking(req.code))!
  assert.equal(b.state, 'accepted')
  assert.equal(b.paymentInfo, null)
  assert.deepEqual(await realEscrow.state({ ...b.lock!.paymentInfo, payer: payer.address }), { collected: false, capturable: 0n, refundable: 0n })
  assert.equal(await usdc(payer.address), payer0)
  assert.equal((await sql`select count(*)::int as n from operator_txs where booking_id = ${b.id}`)[0].n, 0)
})

// Last: it moves the fork's clock 45 days on.
test('after a capture, a void or the payer\'s own reclaim the escrow still says collected; only a payment it never saw does not', opts, async () => {
  const captured = await signed(10000)
  assert.deepEqual(await realEscrow.state(captured.pi), { collected: false, capturable: 0n, refundable: 0n })
  await authorize(captured.pi, captured.signature)
  await capture(captured.pi, usdcUnits(10000), 0n)
  assert.equal((await realEscrow.state(captured.pi)).collected, true)
  const voided = await signed(10000)
  await authorize(voided.pi, voided.signature)
  await voidIt(voided.pi)
  assert.deepEqual(await realEscrow.state(voided.pi), { collected: true, capturable: 0n, refundable: 0n })

  const { pi, signature } = await signed(10000)
  const payer0 = await usdc(payer.address)
  await authorize(pi, signature)
  assert.equal(await usdc(payer.address), payer0 - 100_000000n)
  await rpcCall('evm_setNextBlockTimestamp', [pi.authorizationExpiry + 1])
  await rpcCall('evm_mine', [])
  const wallet = createWalletClient({ account: payer, chain: FORK_CHAIN, transport: http(rpc) })
  const reclaim = [{ ...escrowAbi.find((x) => x.type === 'function' && x.name === 'void')!, name: 'reclaim' }] as unknown as typeof escrowAbi
  const hash = await wallet.writeContract({ address: chainConfig().escrow, abi: reclaim, functionName: 'reclaim' as 'void', args: [pi] })
  assert.equal((await pub().waitForTransactionReceipt({ hash })).status, 'success')
  assert.equal(await usdc(payer.address), payer0)
  assert.deepEqual(await realEscrow.state(pi), { collected: true, capturable: 0n, refundable: 0n })
})

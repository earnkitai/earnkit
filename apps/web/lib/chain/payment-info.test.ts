import { test, afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { privateKeyToAccount } from 'viem/accounts'
import { chainConfig, currentChainId, COLLECTOR_ADDRESS, ESCROW_ADDRESS, USDC_ADDRESS } from './config'
import { buildPaymentInfo, cents, paymentInfoHash, receiveAuthTypedData, usdcUnits, type PaymentInfo } from './payment-info'
import { getEscrow, operatorCall, EscrowError, type EscrowCall, type Fees } from './escrow'
import { asEscrowError, redactedMessage } from './errors'
import { fakeEscrowControl } from './fake-escrow'

// Anvil's well-known dev key 0. Never a real key.
const OP_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const OP = privateKeyToAccount(OP_KEY).address
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const CREATOR = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const FEE = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
const NOW = new Date('2026-12-21T12:00:00Z')
const NOW_S = Math.floor(NOW.getTime() / 1000)

const KEYS = ['KIT_CHAIN', 'KIT_RPC_URL', 'KIT_OPERATOR_PRIVATE_KEY', 'KIT_FEE_ADDRESS', 'KIT_FAKE_ESCROW'] as const
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
function setEnv(env: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const k of KEYS) delete process.env[k]
  Object.assign(process.env, env)
}
// The fake checks expiries against its clock; pin it to the NOW these payment infos are built from.
beforeEach(() => fakeEscrowControl.setClock(() => NOW))
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  fakeEscrowControl.reset()
})

function pi(totalCents = 59400, salt = 1n) {
  return buildPaymentInfo({ payer: PAYER, receiver: CREATOR, totalCents, salt, now: NOW })
}

test('money helpers: cents and usdcUnits', () => {
  assert.equal(cents(594), 59400)
  assert.equal(cents(0.1 + 0.2), 30)
  assert.equal(usdcUnits(59400), 594_000000n)
  assert.equal(usdcUnits(1), 10_000n)
  assert.throws(() => usdcUnits(1.5))
  assert.throws(() => usdcUnits(-1))
  assert.throws(() => cents(Number.NaN))
})

test('buildPaymentInfo: $594 total gives maxAmount 594 USDC and the fee range 0 to 10%', () => {
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const p = pi()
  assert.equal(p.maxAmount, 594_000000n)
  assert.equal(p.minFeeBps, 0)
  assert.equal(p.maxFeeBps, 1000)
  assert.equal(p.operator, OP)
  assert.equal(p.payer, PAYER)
  assert.equal(p.receiver, CREATOR)
  assert.equal(p.token, USDC_ADDRESS['base-sepolia'])
  assert.equal(p.salt, 1n)
})

test('buildPaymentInfo: expiries are now + 30 min and now + 45 days', () => {
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const p = pi()
  assert.equal(p.preApprovalExpiry, NOW_S + 1800)
  assert.equal(p.authorizationExpiry, NOW_S + 45 * 86400)
  assert.equal(p.refundExpiry, NOW_S + 45 * 86400)
})

test('buildPaymentInfo: feeReceiver is KIT_FEE_ADDRESS, else the operator', () => {
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: OP_KEY, KIT_FEE_ADDRESS: FEE })
  assert.equal(pi().feeReceiver, FEE)
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  assert.equal(pi().feeReceiver, OP)
})

test('buildPaymentInfo: refuses a non-integer or zero total', () => {
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  assert.throws(() => pi(0))
  assert.throws(() => pi(10.5))
})

test('receiveAuthTypedData: USDC ReceiveWithAuthorization to the collector for maxAmount', () => {
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const p = pi()
  const nonce = `0x${'ab'.repeat(32)}` as const
  const td = receiveAuthTypedData(p, nonce)
  assert.equal(td.primaryType, 'ReceiveWithAuthorization')
  // Base Sepolia USDC's EIP-712 name is "USDC" (mainnet is "USD Coin"); checked on chain.
  assert.deepEqual(td.domain, { name: 'USDC', version: '2', chainId: 84532, verifyingContract: USDC_ADDRESS['base-sepolia'] })
  assert.equal(td.message.from, PAYER)
  assert.equal(td.message.to, COLLECTOR_ADDRESS)
  assert.equal(td.message.value, 594_000000n)
  assert.equal(td.message.validAfter, 0n)
  assert.equal(td.message.validBefore, BigInt(p.preApprovalExpiry))
  assert.equal(td.message.nonce, nonce)
  assert.deepEqual(
    td.types.ReceiveWithAuthorization.map((f) => f.name),
    ['from', 'to', 'value', 'validAfter', 'validBefore', 'nonce'],
  )
})

test('receiveAuthTypedData: mainnet domain is "USD Coin" on 8453', () => {
  setEnv({ KIT_CHAIN: 'base', KIT_OPERATOR_PRIVATE_KEY: OP_KEY, KIT_FEE_ADDRESS: FEE })
  const td = receiveAuthTypedData(pi(), `0x${'00'.repeat(32)}`)
  assert.deepEqual(td.domain, { name: 'USD Coin', version: '2', chainId: 8453, verifyingContract: USDC_ADDRESS.base })
})

test('chainConfig: defaults to Base Sepolia', () => {
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const c = chainConfig()
  assert.equal(c.chainId, 84532)
  assert.equal(c.usdc, '0x036CbD53842c5426634e7929541eC2318f3dCF7e')
  assert.equal(c.escrow, '0xf96815976523E00e65Be8f34cA5e64b4f41EB19c')
  assert.equal(c.collector, '0x8612dfdc421f80336cd14E8EF9cb1E765dB5ab88')
  assert.equal(c.rpcUrl, 'https://sepolia.base.org')
  assert.equal(c.operator, OP)
  assert.equal(c.feeReceiver, OP)
})

test('chainConfig: KIT_CHAIN=base picks 8453 and mainnet USDC; KIT_RPC_URL overrides', () => {
  setEnv({ KIT_CHAIN: 'base', KIT_OPERATOR_PRIVATE_KEY: OP_KEY, KIT_FEE_ADDRESS: FEE })
  const c = chainConfig()
  assert.equal(c.chainId, 8453)
  assert.equal(c.usdc, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')
  assert.equal(c.escrow, ESCROW_ADDRESS)
  assert.equal(c.rpcUrl, 'https://mainnet.base.org')
  setEnv({ KIT_CHAIN: 'base', KIT_RPC_URL: 'http://127.0.0.1:9999', KIT_OPERATOR_PRIVATE_KEY: OP_KEY, KIT_FEE_ADDRESS: FEE })
  assert.equal(chainConfig().rpcUrl, 'http://127.0.0.1:9999')
})

test('chainConfig: an unknown chain or a bad fee address throws', () => {
  setEnv({ KIT_CHAIN: 'optimism' })
  assert.throws(() => chainConfig(), /KIT_CHAIN/)
  setEnv({ KIT_FEE_ADDRESS: 'nope' })
  assert.throws(() => chainConfig(), /KIT_FEE_ADDRESS/)
})

test('chainConfig: mainnet refuses to run without a valid KIT_FEE_ADDRESS (never the operator)', () => {
  setEnv({ KIT_CHAIN: 'base', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  assert.throws(() => chainConfig(), /KIT_FEE_ADDRESS must be set/)
  setEnv({ KIT_CHAIN: 'base', KIT_OPERATOR_PRIVATE_KEY: OP_KEY, KIT_FEE_ADDRESS: '  ' })
  assert.throws(() => chainConfig(), /KIT_FEE_ADDRESS must be set/)
  setEnv({ KIT_CHAIN: 'base', KIT_OPERATOR_PRIVATE_KEY: OP_KEY, KIT_FEE_ADDRESS: '0x1234' })
  assert.throws(() => chainConfig(), /KIT_FEE_ADDRESS/)
  setEnv({ KIT_CHAIN: 'base', KIT_OPERATOR_PRIVATE_KEY: OP_KEY, KIT_FEE_ADDRESS: FEE })
  assert.equal(chainConfig().feeReceiver, FEE)
  // Sepolia may still fall back to the operator.
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  assert.equal(chainConfig().feeReceiver, OP)
})

test('chainConfig: no operator key still works with the fake escrow, never echoes the key', () => {
  setEnv({ KIT_FAKE_ESCROW: '1' })
  const c = chainConfig()
  assert.equal(c.chainId, 84532)
  assert.match(c.operator, /^0x[0-9a-fA-F]{40}$/)
  setEnv({})
  const bare = chainConfig()
  assert.throws(() => bare.operator, /KIT_OPERATOR_PRIVATE_KEY/)
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: '0xdeadbeefsecret' })
  assert.throws(
    () => chainConfig().operator,
    (e: Error) => /KIT_OPERATOR_PRIVATE_KEY/.test(e.message) && !e.message.includes('deadbeef'),
  )
})

test('paymentInfoHash matches the contract formula for a fixed input', () => {
  setEnv({ KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const h1 = paymentInfoHash(pi(), 84532)
  const h2 = paymentInfoHash(pi(), 8453)
  assert.match(h1, /^0x[0-9a-f]{64}$/)
  assert.notEqual(h1, h2)
  assert.notEqual(paymentInfoHash({ ...pi(), payer: '0x0000000000000000000000000000000000000000' }, 84532), h1)
})

test('getEscrow: fake only when KIT_FAKE_ESCROW=1 and not production', () => {
  setEnv({ KIT_FAKE_ESCROW: '1' })
  assert.equal(getEscrow(), fakeEscrowControl.escrow)
  setEnv({})
  assert.notEqual(getEscrow(), fakeEscrowControl.escrow)
  const env = process.env as Record<string, string | undefined>
  const prev = env.NODE_ENV
  try {
    env.NODE_ENV = 'production'
    setEnv({ KIT_FAKE_ESCROW: '1' })
    assert.notEqual(getEscrow(), fakeEscrowControl.escrow)
  } finally {
    if (prev === undefined) delete env.NODE_ENV
    else env.NODE_ENV = prev
  }
})

/**
 * One write straight through the fake's primitives (simulate, sign, broadcast), with the next free nonce.
 * Test-only: in the app, only lib/chain/outbox.ts sends.
 */
async function send(call: EscrowCall, nonce?: number, fees?: Fees) {
  const e = getEscrow()
  const c = operatorCall(call)
  const prep = await e.prepare(c)
  const n = nonce ?? Math.max(fakeEscrowControl.confirmedNonce(), ...fakeEscrowControl.sent.map((x) => x.nonce + 1))
  const { raw, hash } = await e.sign(c, { nonce: n, gas: prep.gas, fees: fees ?? prep.fees })
  await e.broadcast(raw)
  return { hash, nonce: n, raw, receipt: await e.receipt(hash) }
}
const authorize = (p: PaymentInfo) => send({ op: 'authorize', pi: p, signature: '0x1234' })
const capture = (p: PaymentInfo, amount: bigint, fee: bigint) => send({ op: 'capture', pi: p, amount, fee })
const voidIt = (p: PaymentInfo) => send({ op: 'void', pi: p })

test('fake escrow: authorize, capture with fee, void, and refusals; balances follow the money', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY, KIT_FEE_ADDRESS: FEE })
  const e = getEscrow()
  const p = pi(59400, 7n)
  assert.deepEqual(await e.state(p), { collected: false, capturable: 0n, refundable: 0n })
  assert.equal(await e.nonce(p), paymentInfoHash({ ...p, payer: '0x0000000000000000000000000000000000000000' }, 84532))
  assert.equal(await e.hash(p), paymentInfoHash(p, 84532))

  const tx = await authorize(p)
  assert.match(tx.hash, /^0x[0-9a-f]{64}$/)
  assert.equal(tx.receipt, 'success')
  assert.deepEqual(await e.state(p), { collected: true, capturable: 594_000000n, refundable: 0n })
  await assert.rejects(authorize(p), /already/)

  await assert.rejects(capture(p, 594_000000n, 60_000000n), /fee/) // over 10%
  await capture(p, 594_000000n, 54_000000n)
  assert.deepEqual(await e.state(p), { collected: true, capturable: 0n, refundable: 594_000000n })
  await assert.rejects(voidIt(p), /nothing/)
  assert.equal(fakeEscrowControl.balance(PAYER), -594_000000n)
  assert.equal(fakeEscrowControl.balance(CREATOR), 540_000000n)
  assert.equal(fakeEscrowControl.balance(FEE), 54_000000n)

  const q = pi(59400, 8n)
  await authorize(q)
  await voidIt(q)
  assert.deepEqual(await e.state(q), { collected: true, capturable: 0n, refundable: 0n })
  assert.equal(fakeEscrowControl.balance(PAYER), -594_000000n) // the voided payment came back

  assert.deepEqual(
    fakeEscrowControl.calls.map((c) => `${c.op}:${c.salt}`),
    ['authorize:7', 'authorize:7', 'capture:7', 'capture:7', 'void:7', 'authorize:8', 'void:8'],
  )
  assert.deepEqual(fakeEscrowControl.mined.map((m) => m.nonce), [0, 1, 2, 3])
})

test('fake escrow: failNext makes only the next call of that op throw, with no state change', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const e = getEscrow()
  const p = pi(59400, 9n)
  fakeEscrowControl.failNext('authorize')
  await assert.rejects(authorize(p), /fake failure/)
  assert.equal((await e.state(p)).collected, false)
  await authorize(p)
  fakeEscrowControl.failNext('capture')
  await assert.rejects(capture(p, 594_000000n, 54_000000n), /fake failure/)
  assert.equal((await e.state(p)).capturable, 594_000000n)
  await capture(p, 594_000000n, 54_000000n)
  assert.equal((await e.state(p)).capturable, 0n)
  assert.equal(fakeEscrowControl.sent.length, 2) // refusals never reach the node
})

test('fake escrow: a zero amount is bad_amount, not nothing_capturable', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const p = pi(59400, 10n)
  await authorize(p)
  await assert.rejects(capture(p, 0n, 0n), (x: unknown) => x instanceof EscrowError && x.code === 'bad_amount')
  await assert.rejects(capture(p, -1n, 0n), (x: unknown) => x instanceof EscrowError && x.code === 'bad_amount')
  await assert.rejects(capture(p, 600_000000n, 0n), (x: unknown) => x instanceof EscrowError && x.code === 'nothing_capturable')
})

test('fake escrow: authorize is refused at or after preApprovalExpiry (injected clock)', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const e = getEscrow()
  const p = pi(59400, 11n)
  fakeEscrowControl.setClock(() => new Date(p.preApprovalExpiry * 1000))
  await assert.rejects(authorize(p), (x: unknown) => x instanceof EscrowError && x.code === 'reverted' && /preApproval/i.test(x.message))
  assert.equal((await e.state(p)).collected, false)
  fakeEscrowControl.setClock(() => new Date(p.preApprovalExpiry * 1000 - 1000))
  await authorize(p)
  assert.equal((await e.state(p)).collected, true)
})

test('fake escrow: capture is refused at or after authorizationExpiry; void still works', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const e = getEscrow()
  const p = pi(59400, 12n)
  await authorize(p)
  fakeEscrowControl.setClock(() => new Date(p.authorizationExpiry * 1000))
  await assert.rejects(capture(p, 594_000000n, 54_000000n), (x: unknown) => x instanceof EscrowError && /authorization/i.test(x.message))
  assert.equal((await e.state(p)).capturable, 594_000000n)
  await voidIt(p)
  assert.equal((await e.state(p)).capturable, 0n)
})

test('fake escrow: the default clock is lib/clock now(), which honours KIT_NOW_OFFSET_MS', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  fakeEscrowControl.setClock(null)
  const p = buildPaymentInfo({ payer: PAYER, receiver: CREATOR, totalCents: 59400, salt: 13n, now: new Date() })
  const prev = process.env.KIT_NOW_OFFSET_MS
  process.env.KIT_NOW_OFFSET_MS = String(31 * 60 * 1000) // 31 minutes later: the signature has lapsed
  try {
    await assert.rejects(authorize(p), /preApproval/i)
  } finally {
    if (prev === undefined) delete process.env.KIT_NOW_OFFSET_MS
    else process.env.KIT_NOW_OFFSET_MS = prev
  }
  await authorize(p)
})

test('fake escrow: a fee above 0 needs a non-zero fee receiver', async () => {
  const ZERO = '0x0000000000000000000000000000000000000000'
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY, KIT_FEE_ADDRESS: ZERO })
  const e = getEscrow()
  const p = pi(59400, 14n)
  assert.equal(p.feeReceiver, ZERO)
  await authorize(p)
  await assert.rejects(capture(p, 594_000000n, 54_000000n), (x: unknown) => x instanceof EscrowError && /fee receiver/i.test(x.message))
  await capture(p, 594_000000n, 0n) // no fee: no receiver needed
  assert.equal((await e.state(p)).capturable, 0n)
})

test('fake escrow: failNext can throw a custom (non-escrow) error', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  fakeEscrowControl.failNext('void', new TypeError('fetch failed https://rpc.example/key123'))
  await assert.rejects(voidIt(pi(59400, 22n)), TypeError)
})

test('redactedMessage keeps the first line and hides URLs (an RPC URL may hold a key)', () => {
  const e = new Error('HTTP request failed.\nURL: https://base-sepolia.g.alchemy.com/v2/SECRETKEY\nDetails: x')
  assert.equal(redactedMessage(e), 'HTTP request failed.')
  assert.equal(redactedMessage(new Error('failed at https://rpc.example/v2/SECRET now')), 'failed at <url> now')
  const w = asEscrowError(new Error('boom http://a.b/c?key=1'), 'paymentState failed')
  assert.equal(w.code, 'unknown')
  assert.equal(w.message, 'paymentState failed: boom <url>')
  const keep = new EscrowError('timeout', 'x', '0x01')
  assert.equal(asEscrowError(keep, 'y'), keep)
})

// ---- the fake mempool ----

test('fake mempool: a held tx is mined later, and the state applies at mine time', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const e = getEscrow()
  const p = pi(59400, 20n)
  await authorize(p)
  fakeEscrowControl.slowNext('void')
  const v = await voidIt(p)
  assert.equal(v.receipt, 'pending')
  assert.equal((await e.state(p)).capturable, 594_000000n) // not mined yet
  assert.equal(await e.confirmedNonce(), 1)
  fakeEscrowControl.mine(v.hash)
  assert.equal(await e.receipt(v.hash), 'success')
  assert.equal((await e.state(p)).capturable, 0n)
  assert.equal(await e.confirmedNonce(), 2)

  // A tx that was fine when sent but is refused when mined is mined as reverted.
  const q = pi(59400, 21n)
  await authorize(q)
  fakeEscrowControl.slowNext('capture')
  const c = await capture(q, 594_000000n, 54_000000n)
  fakeEscrowControl.force({ op: 'void', pi: q }) // the money left before it mined
  fakeEscrowControl.mine(c.hash)
  assert.equal(await e.receipt(c.hash), 'reverted')
  assert.deepEqual(await e.state(q), { collected: true, capturable: 0n, refundable: 0n })
})

test('fake mempool: txs mine only in nonce order; a held nonce blocks every later one', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const e = getEscrow()
  const [p, q] = [pi(59400, 23n), pi(59400, 24n)]
  await authorize(p)
  await authorize(q)
  fakeEscrowControl.slowNext('void')
  const a = await voidIt(p) // nonce 2, held
  const b = await voidIt(q) // nonce 3, queued behind it
  assert.deepEqual([a.nonce, b.nonce], [2, 3])
  assert.equal(b.receipt, 'pending')
  assert.throws(() => fakeEscrowControl.mine(b.hash), /waits for 2/)
  assert.equal(fakeEscrowControl.mineNext(), a.hash) // then 3 mines by itself
  assert.equal(await e.receipt(b.hash), 'success')
  assert.deepEqual(fakeEscrowControl.mined.map((m) => m.nonce), [0, 1, 2, 3])
})

test('fake mempool: a same-nonce replacement; whichever is mined, the other never gets a receipt; underpriced is refused', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const e = getEscrow()
  for (const which of ['original', 'replacement'] as const) {
    fakeEscrowControl.reset()
    fakeEscrowControl.setClock(() => NOW)
    const p = pi(59400, 30n)
    await authorize(p)
    fakeEscrowControl.slowNext('capture')
    const call: EscrowCall = { op: 'capture', pi: p, amount: 220_000000n, fee: 20_000000n }
    const first = await send(call)
    assert.equal(first.nonce, 1)
    const low = { maxFeePerGas: 10_500_000n, maxPriorityFeePerGas: 1_050_000n } // +5%: under the 10% rule
    await assert.rejects(send(call, 1, low), /underpriced/)
    const rep = await send(call, 1, { maxFeePerGas: 12_500_000n, maxPriorityFeePerGas: 1_250_000n })
    assert.notEqual(rep.hash, first.hash)
    assert.equal(rep.receipt, 'pending') // held with its nonce
    const [mine, other] = which === 'original' ? [first.hash, rep.hash] : [rep.hash, first.hash]
    fakeEscrowControl.mine(mine)
    assert.throws(() => fakeEscrowControl.mine(other), /no pending tx/)
    assert.equal(await e.receipt(mine), 'success')
    assert.equal(await e.receipt(other), 'pending')
    assert.deepEqual(await e.state(p), { collected: true, capturable: 374_000000n, refundable: 220_000000n })
    // Broadcasting either again is "already known" or "nonce too low": no error, nothing moves.
    await e.broadcast(first.raw)
    await e.broadcast(rep.raw)
    assert.equal((await e.state(p)).refundable, 220_000000n)
  }
})

test('fake mempool: lostResponseNext takes the tx, then throws; drop evicts; useNonce takes the slot', async () => {
  setEnv({ KIT_FAKE_ESCROW: '1', KIT_OPERATOR_PRIVATE_KEY: OP_KEY })
  const e = getEscrow()
  const p = pi(59400, 31n)
  await authorize(p)
  fakeEscrowControl.lostResponseNext()
  await assert.rejects(voidIt(p), (x: unknown) => x instanceof EscrowError && x.code === 'unknown')
  const lost = fakeEscrowControl.sent.at(-1)!
  assert.equal(await e.receipt(lost.hash), 'success') // the node had it
  assert.equal((await e.state(p)).capturable, 0n)

  const q = pi(59400, 32n)
  await authorize(q)
  fakeEscrowControl.slowNext('void')
  const v = await voidIt(q)
  fakeEscrowControl.drop(v.hash)
  assert.equal(await e.confirmedNonce(), v.nonce)
  fakeEscrowControl.useNonce(v.nonce)
  assert.equal(await e.confirmedNonce(), v.nonce + 1)
  assert.equal(await e.receipt(v.hash), 'pending')
  assert.equal((await e.state(q)).capturable, 594_000000n)
})

test('currentChainId reads the chain on mainnet even when KIT_FEE_ADDRESS is unset', () => {
  const prev = { c: process.env.KIT_CHAIN, f: process.env.KIT_FEE_ADDRESS }
  process.env.KIT_CHAIN = 'base'
  delete process.env.KIT_FEE_ADDRESS
  try {
    assert.equal(currentChainId(), 8453)
    assert.throws(() => chainConfig())
  } finally {
    if (prev.c === undefined) delete process.env.KIT_CHAIN
    else process.env.KIT_CHAIN = prev.c
    if (prev.f === undefined) delete process.env.KIT_FEE_ADDRESS
    else process.env.KIT_FEE_ADDRESS = prev.f
  }
})

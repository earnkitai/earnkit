/**
 * Base Sepolia smoke test for the real escrow path. Run by the operator at deploy:
 *
 *   KIT_CHAIN=base-sepolia KIT_OPERATOR_PRIVATE_KEY=... pnpm --filter web exec tsx scripts/sepolia-smoke.mts
 *
 * Without KIT_OPERATOR_PRIVATE_KEY (or with --dry-run) it only prints the plan and builds and signs nothing.
 * With the key it uses a throwaway payer funded with 1 test USDC by the operator, then:
 *   1. authorize $0.55 (price $0.50 + fee $0.05), capture $0.55 with a $0.05 fee: receiver +$0.50, fee receiver +$0.05
 *   2. authorize $0.40 and void: the payer is whole again
 * (the second leg is $0.40, not $0.55, because the payer only holds $1.00 and $0.55 is spent in leg 1).
 * Prints tx hashes (never a key) and exits non-zero on any mismatch. It refuses to run on any chain but Base Sepolia.
 *
 * Run it ONLY while no Base Sepolia booking has a write in flight. It sends operator transactions directly,
 * bypassing the outbox (kit.operator_txs), so its nonces can take a slot an outbox write is waiting in (that
 * write would then need the owner). When DATABASE_URL is set it checks this itself and refuses while any
 * chain 84532 outbox row is unresolved (signed, sent or needs_owner) or any 84532 booking has a pending write;
 * without DATABASE_URL (or if the DB can't be read) it warns and the operator must check by hand.
 */
import { createPublicClient, createWalletClient, http, isAddressEqual, parseAbi, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'
import { chainConfig, fakeEscrowOn, operatorAccount } from '../lib/chain/config'
import { getEscrow, operatorCall, type EscrowCall } from '../lib/chain/escrow'
import { buildPaymentInfo, receiveAuthTypedData } from '../lib/chain/payment-info'
import postgres from 'postgres'

const FUND = 1_000_000n // 1 USDC
const LEG1_TOTAL = 550_000n // $0.55
const LEG1_FEE = 50_000n // $0.05
const LEG2_TOTAL = 400_000n // $0.40
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)'])

const dry = process.argv.includes('--dry-run') || !process.env.KIT_OPERATOR_PRIVATE_KEY?.trim()
if (fakeEscrowOn() || process.env.KIT_FAKE_ESCROW === '1') {
  console.error('refusing to run: the fake escrow is on (KIT_FAKE_ESCROW=1), this script needs the real chain')
  process.exit(2)
}
const cfg = chainConfig()
if (cfg.chain !== 'base-sepolia') {
  console.error(`refusing to run: KIT_CHAIN is ${cfg.chain}, this script only runs on base-sepolia`)
  process.exit(2)
}

console.log(`chain ${cfg.chain} (${cfg.chainId}), escrow ${cfg.escrow}, collector ${cfg.collector}, usdc ${cfg.usdc}`)
if (dry) {
  console.log('DRY RUN: no operator key (or --dry-run). Nothing built, signed or sent.')
  console.log('plan: operator sends 1.00 USDC to a throwaway payer;')
  console.log('  leg 1: authorize 0.55 -> capture 0.55 with fee 0.05 (receiver +0.50, fee receiver +0.05)')
  console.log('  leg 2: authorize 0.40 -> void (payer back to its balance before leg 2)')
  process.exit(0)
}

// No write of the outbox may be in flight on Base Sepolia: this script bypasses it (see the header).
if (process.env.DATABASE_URL?.trim()) {
  const db = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} })
  let open: number | null = null
  try {
    const [r] = await db`
      select (select count(*)::int from kit.operator_txs where chain_id = 84532 and status in ('signed', 'sent', 'needs_owner'))
           + (select count(*)::int from kit.bookings where chain_id = 84532 and pending_tx is not null) as n`
    open = Number(r.n)
  } catch {
    console.warn('WARNING: could not read kit.operator_txs; make sure no Base Sepolia booking has a write in flight')
  } finally {
    await db.end({ timeout: 5 })
  }
  if (open !== null && open > 0) {
    console.error(`refusing to run: ${open} Base Sepolia outbox write(s) are unresolved; run it once they land`)
    process.exit(2)
  }
} else {
  console.warn('WARNING: no DATABASE_URL; make sure no Base Sepolia booking has a write in flight (this script bypasses the outbox)')
}

const fail = (msg: string): never => {
  console.error(`MISMATCH: ${msg}`)
  process.exit(1)
}
const check = (label: string, got: bigint, want: bigint) => {
  if (got !== want) fail(`${label}: got ${got}, want ${want}`)
  console.log(`ok ${label} = ${got}`)
}

const operator = operatorAccount()
const pub = createPublicClient({ chain: baseSepolia, transport: http(cfg.rpcUrl) })
const wallet = createWalletClient({ account: operator, chain: baseSepolia, transport: http(cfg.rpcUrl) })
if ((await pub.getChainId()) !== 84532) {
  console.error('refusing to run: the RPC is not Base Sepolia (chain id 84532)')
  process.exit(2)
}
const escrow = getEscrow()
const bal = (a: Address) => pub.readContract({ address: cfg.usdc, abi: erc20, functionName: 'balanceOf', args: [a] })

async function waitFor(hash: Hex, label: string) {
  for (let i = 0; i < 60; i++) {
    const s = await escrow.receipt(hash)
    if (s === 'success') return console.log(`tx ${label}: ${hash}`)
    if (s === 'reverted') fail(`${label} reverted (${hash})`)
    await new Promise((r) => setTimeout(r, 2000))
  }
  fail(`${label} not mined in 2 minutes (${hash})`)
}

/** Operator sends one escrow call with the next confirmed nonce. */
async function send(call: EscrowCall, label: string) {
  const oc = operatorCall(call)
  const { gas, fees } = await escrow.prepare(oc)
  const { raw, hash } = await escrow.sign(oc, { nonce: await escrow.confirmedNonce(), gas, fees })
  await escrow.broadcast(raw)
  await waitFor(hash, label)
}

async function authorize(payer: ReturnType<typeof privateKeyToAccount>, receiver: Address, total: bigint, salt: bigint) {
  const pi = buildPaymentInfo({ payer: payer.address, receiver, totalCents: Number(total / 10_000n), salt, now: new Date() })
  const sig = await payer.signTypedData(receiveAuthTypedData(pi, await escrow.nonce(pi)))
  await send({ op: 'authorize', pi, signature: sig }, `authorize ${total}`)
  return pi
}

const payer = privateKeyToAccount(generatePrivateKey())
const receiver = privateKeyToAccount(generatePrivateKey()).address
console.log(`operator ${operator.address}, throwaway payer ${payer.address}, receiver ${receiver}`)

const gasBal = await pub.getBalance({ address: operator.address })
if (gasBal === 0n) fail('operator has no Base Sepolia ETH for gas')
if ((await bal(operator.address)) < FUND) fail('operator holds less than 1.00 test USDC')
await waitFor(await wallet.writeContract({ address: cfg.usdc, abi: erc20, functionName: 'transfer', args: [payer.address, FUND] }), 'fund payer')
check('payer funded', await bal(payer.address), FUND)

// Leg 1: authorize and capture. The fee comes out of the amount, so the receiver gets total minus fee.
const feeBefore = await bal(cfg.feeReceiver)
const recvBefore = await bal(receiver)
const pi1 = await authorize(payer, receiver, LEG1_TOTAL, BigInt(Date.now()))
check('leg 1 escrow holds', (await escrow.state(pi1)).capturable, LEG1_TOTAL)
await send({ op: 'capture', pi: pi1, amount: LEG1_TOTAL, fee: LEG1_FEE }, 'capture')
check('leg 1 payer', await bal(payer.address), FUND - LEG1_TOTAL)
check('leg 1 receiver gets price', (await bal(receiver)) - recvBefore, LEG1_TOTAL - LEG1_FEE)
check('leg 1 fee receiver gets fee', (await bal(cfg.feeReceiver)) - feeBefore, LEG1_FEE)
check('leg 1 nothing left in escrow', (await escrow.state(pi1)).capturable, 0n)

// Leg 2: authorize and void. The payer ends where it started leg 2.
const before2 = await bal(payer.address)
const pi2 = await authorize(payer, receiver, LEG2_TOTAL, BigInt(Date.now()) + 1n)
check('leg 2 payer after authorize', await bal(payer.address), before2 - LEG2_TOTAL)
await send({ op: 'void', pi: pi2 }, 'void')
check('leg 2 payer after void', await bal(payer.address), before2)
check('leg 2 nothing left in escrow', (await escrow.state(pi2)).capturable, 0n)

if (!isAddressEqual(pi1.operator, operator.address)) fail('payment operator is not the configured operator')
console.log('SEPOLIA SMOKE PASSED')

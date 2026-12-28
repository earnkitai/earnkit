/**
 * Whole calls on Base Sepolia, with real test money and the app's own code (request, yes, pay, time, sweep clocks):
 *
 *   createdb earnkit_test_sepolia
 *   KIT_CHAIN=base-sepolia KIT_OPERATOR_PRIVATE_KEY=... KIT_FIXTURE_X=1 \
 *   DATABASE_URL=postgresql://localhost:5432/earnkit_test_sepolia npx tsx scripts/sepolia-calls.mts
 *
 * One throwaway payer with $1.25 (a $1 call, the least the code allows, and the 25% fee) goes three times round:
 *   1. the person calls it off: refunded at once
 *   2. the founder calls it off: refunded a day later
 *   3. the call happens: the person gets $1, the fee wallet $0.25, a day after it
 * Only the clock is made up; every payment is a real transaction. Refuses any chain but Base Sepolia, and any
 * database but a local test one with no bookings in it. Run it while no Base Sepolia booking has a write in flight.
 */
import { createPublicClient, createWalletClient, http, parseAbi, type Address } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'

const payee = privateKeyToAccount(generatePrivateKey()).address
const feeTo = privateKeyToAccount(generatePrivateKey()).address
process.env.KIT_FEE_ADDRESS = feeTo // a throwaway, so the fee is easy to see
process.env.RESEND_API_KEY = '' // nobody is written to

const { chainConfig, operatorAccount } = await import('../lib/chain/config')
const { erc20Abi } = await import('../lib/chain/abi')
const { getEscrow } = await import('../lib/chain/escrow')
const { migrate, sql } = await import('../lib/db')
const { assertTestDb } = await import('../lib/test-db')
const { act, getBooking, settle } = await import('../lib/booking/store')
const { preparePayment, submitSignature } = await import('../lib/booking/pay')
const { seedRequest } = await import('../lib/booking/test-seed')

assertTestDb()
if (process.env.KIT_FAKE_ESCROW === '1') throw new Error('refusing: the fake escrow is on')
const cfg = chainConfig()
if (cfg.chain !== 'base-sepolia') throw new Error(`refusing: KIT_CHAIN is ${cfg.chain}`)

const H = 3600_000
const PRICE = 100 // cents
const TOTAL = 1_250_000n // $1.25 in USDC units
const operator = operatorAccount()
const payer = privateKeyToAccount(generatePrivateKey())
const pub = createPublicClient({ chain: baseSepolia, transport: http(cfg.rpcUrl) })
if ((await pub.getChainId()) !== 84532) throw new Error('refusing: the RPC is not Base Sepolia')
const usdc = (a: Address) => pub.readContract({ address: cfg.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [a] })

let bad = 0
/** The public RPC can lag a block or two behind a receipt, so a balance gets 30 seconds to arrive. */
async function holds(label: string, a: Address, want: bigint) {
  let got = await usdc(a)
  for (let i = 0; i < 15 && got !== want; i++) {
    await new Promise((r) => setTimeout(r, 2000))
    got = await usdc(a)
  }
  if (got !== want) bad++
  console.log(`${got === want ? 'ok ' : 'BAD'} ${label}: $${Number(got) / 1e6}${got === want ? '' : ` (wanted $${Number(want) / 1e6})`}`)
}
function is(label: string, got: string, want: string) {
  if (got !== want) bad++
  console.log(`${got === want ? 'ok ' : 'BAD'} ${label}: ${got}${got === want ? '' : ` (wanted ${want})`}`)
}
function fine<T extends object>(r: T | { error: string }): T {
  if ('error' in r) throw new Error(String(r.error))
  return r as T
}
/** Settles until the write has landed: a slow block leaves it pending for the next sweep, as in the app. */
async function until(code: string, now: Date, state: string) {
  let b = await settle(code, now)
  for (let i = 0; i < 20 && b.state !== state; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    b = await settle(code, new Date(now.getTime() + (i + 1) * 60_000))
  }
  return b
}

await migrate()
const [{ n }] = await sql`select count(*)::int as n from bookings`
if (Number(n) > 0) throw new Error('refusing: this database already holds bookings, make a fresh one')
const [p] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values ('sep-p', 'sep_person', 'sep_person', 'Person') returning id`
const [f] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values ('sep-f', 'sep_founder', 'sep_founder', 'Founder') returning id`
const person = { xUserId: 'sep-p' }
const founder = { xUserId: 'sep-f' }

console.log(`operator ${operator.address}\npayer ${payer.address}\nperson ${payee}\nfee ${feeTo}`)
if ((await usdc(operator.address)) < TOTAL) throw new Error('the operator holds less than $1.25 of test USDC')
const w = createWalletClient({ account: operator, chain: baseSepolia, transport: http(cfg.rpcUrl) })
const funding = await w.writeContract({ address: cfg.usdc, abi: parseAbi(['function transfer(address,uint256) returns (bool)']), functionName: 'transfer', args: [payer.address, TOTAL] })
await pub.waitForTransactionReceipt({ hash: funding, confirmations: 2 })
await holds('payer starts with', payer.address, TOTAL)

async function paidCall() {
  const now = new Date()
  const b = await seedRequest({ creatorId: Number(p.id), founderId: Number(f.id), format: 'call', priceCents: PRICE, now })
  fine(await act(b.code, person, 'accept', { receiver: payee }, now))
  const pay = fine(await preparePayment(b.code, founder.xUserId, now))
  is('the founder pays', `${pay.totalCents} cents, ${pay.feeCents} of them the fee`, '125 cents, 25 of them the fee')
  const m = pay.typedData.message
  const message = { ...m, from: payer.address, value: BigInt(m.value), validAfter: BigInt(m.validAfter), validBefore: BigInt(m.validBefore) }
  const signature = await payer.signTypedData({ ...pay.typedData, message } as never)
  const sent = await submitSignature(b.code, founder.xUserId, payer.address, signature)
  if ('error' in sent) console.log(`first answer: ${sent.error}`)
  let row = (await getBooking(b.code))!
  for (let i = 0; i < 20 && !row.fundedAt; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    row = await settle(b.code, new Date())
  }
  if (!row.fundedAt) throw new Error(`the payment did not land (state ${row.state})`)
  await holds('payer after paying', payer.address, 0n)
  return { code: b.code, now: new Date() }
}

console.log('\n1. The person calls it off')
{
  const { code, now } = await paidCall()
  fine(await act(code, person, 'call_off', {}, now))
  is('state', (await until(code, now, 'refunded')).state, 'refunded')
  await holds('payer is whole', payer.address, TOTAL)
}

console.log('\n2. The founder calls it off')
{
  const { code, now } = await paidCall()
  fine(await act(code, founder, 'call_off', {}, now))
  is('refunded 23 hours later', String((await settle(code, new Date(now.getTime() + 23 * H))).state === 'refunded'), 'false')
  is('state a day later', (await until(code, new Date(now.getTime() + 24 * H + 60_000), 'refunded')).state, 'refunded')
  await holds('payer is whole', payer.address, TOTAL)
}

console.log('\n3. The call happens')
{
  const { code, now } = await paidCall()
  const callAt = new Date(Math.ceil((now.getTime() + 48 * H) / 60_000) * 60_000)
  fine(await act(code, founder, 'set_time', { callAt }, now))
  const end = callAt.getTime() + 15 * 60_000
  is('paid out before the day is over', String((await settle(code, new Date(end + 23 * H))).state === 'released'), 'false')
  is('state a day after the call', (await until(code, new Date(end + 24 * H + 60_000), 'released')).state, 'released')
  await holds('person got', payee, 1_000_000n)
  await holds('fee wallet got', feeTo, 250_000n)
  await holds('payer has left', payer.address, 0n)
  const left = await getEscrow().state((await getBooking(code))!.paymentInfo!)
  is('left in escrow', String(left.capturable), '0')
}

console.log(bad ? `\n${bad} WRONG` : '\nSEPOLIA CALLS PASSED')
await sql.end()
process.exit(bad ? 1 : 0)

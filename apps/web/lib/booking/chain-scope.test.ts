import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { buildPaymentInfo } from '../chain/payment-info'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { sendOperatorTx, txsToResolve } from '../chain/outbox'
import { authorizeAndFund, freeFirstUsed, getBooking } from './store'
import { sweep } from './sweep'
import { bookingsNeedingOwner } from './admin'
import { newSalt } from './code'
import { seedAccept, seedPayment, seedRequest } from './test-seed'
import { createRequest } from './request'

/**
 * C1 (final review): kit.bookings and kit.operator_txs are scoped to the running chain. Rows written on Base
 * Sepolia (84532) never move a Base (8453) nonce, a mainnet sweep, list or admin row, or the mainnet free
 * first booking.
 */

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const CREATOR_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const FEE = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
const ENV = ['KIT_CHAIN', 'KIT_FEE_ADDRESS', 'KIT_OWNER_X_IDS'] as const
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))

function restoreEnv() {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
}

beforeEach(async () => {
  restoreEnv()
  delete process.env.KIT_CHAIN
  process.env.KIT_OWNER_X_IDS = 'fx-owner'
  fakeEscrowControl.reset()
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  restoreEnv()
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

async function person(xId: string, handle: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, payout_address) values (${xId}, ${handle}, ${handle}, ${handle}, ${payout}) returning id`
  return Number(r.id)
}

test('rows on Base Sepolia never touch Base: nonces, settling, sweeps, admin and the free first booking', db, async () => {
  const t = clockNow()
  const creatorId = await person('fx-maya', 'maya', CREATOR_WALLET)
  const founderId = await person('fx-tom', 'tom')

  // On Base Sepolia: the founder's free first booking is funded (outbox nonce 0), then four more writes of
  // it sit unresolved at nonces 1 to 4, one waiting on the owner.
  const sep0 = await seedRequest({ creatorId, founderId, brief: 'x', now: t })
  await seedAccept(sep0.code, 'fx-maya', CREATOR_WALLET, t)
  const sep = await seedPayment(sep0.code, t, { payer: PAYER, feeWaived: true })
  const salt = sep.salt!
  const funded = await authorizeAndFund(sep.code, 'fx-tom', '0x1234', PAYER, t)
  assert.ok(!('error' in funded), 'error' in funded ? funded.error : '')
  const [row0] = await sql`select chain_id, nonce from operator_txs`
  assert.deepEqual({ chain: row0.chain_id, nonce: Number(row0.nonce) }, { chain: 84532, nonce: 0 })
  for (const n of [1, 2, 3, 4]) {
    await sql`
      insert into operator_txs (chain_id, nonce, booking_id, op, call, hashes, raw_last, max_fee, prio_fee, gas, status, sent_at)
      values (84532, ${n}, ${sep.id}, 'void', ${sql.json({ fn: 'void', args: [{ salt: { $n: salt } }] })}, ${sql.array([`0x${String(n).repeat(64)}`])},
        '0x00', 1, 1, 1, ${n === 4 ? 'needs_owner' : 'signed'}, ${t})`
  }
  assert.equal(await freeFirstUsed(sql, founderId), true, 'used on Sepolia')

  // Now the same process runs on Base mainnet, on a fresh chain (confirmed nonce 0).
  process.env.KIT_CHAIN = 'base'
  process.env.KIT_FEE_ADDRESS = FEE
  fakeEscrowControl.reset()

  // The Sepolia booking is invisible: no read, no outbox rows, no free booking used.
  assert.equal(await getBooking(sep.code), null)
  assert.deepEqual(await txsToResolve(sep.id, 1), [])
  assert.equal(await freeFirstUsed(sql, founderId), false)

  // Its due date is long past, but a mainnet sweep never settles it, and /admin never lists it.
  const later = new Date(t.getTime() + 11 * D)
  const counts = await sweep(later)
  assert.equal(counts.settled, 0)
  assert.equal(counts.errors, 0)
  assert.deepEqual(await bookingsNeedingOwner(later), [])
  const [still] = await sql`select state, pending_tx from bookings where id = ${sep.id}`
  assert.equal(still.state, 'funded')
  const sepRows = await sql`select nonce, status from operator_txs where chain_id = 84532 order by nonce`
  assert.deepEqual(sepRows.map((r) => [Number(r.nonce), r.status]), [[0, 'landed'], [1, 'signed'], [2, 'signed'], [3, 'signed'], [4, 'needs_owner']])

  // A mainnet booking takes nonce 0 on 8453 (not 5), next to the Sepolia row at nonce 0.
  const main0 = await seedRequest({ creatorId, founderId, brief: 'y', now: t })
  await seedAccept(main0.code, 'fx-maya', CREATOR_WALLET, t)
  const main = await seedPayment(main0.code, t, { payer: PAYER, feeWaived: true })
  const [m] = await sql`select chain_id from bookings where id = ${main.id}`
  assert.equal(m.chain_id, 8453)
  const mf = await authorizeAndFund(main.code, 'fx-tom', '0x1234', PAYER, t)
  assert.ok(!('error' in mf), 'error' in mf ? mf.error : '')
  assert.equal(mf.state, 'funded')
  assert.equal(mf.feeCents, 0, 'the free first booking is still free on mainnet')
  const mainRows = await sql`select nonce, status from operator_txs where chain_id = 8453`
  assert.deepEqual(mainRows.map((r) => [Number(r.nonce), r.status]), [[0, 'landed']])

  // A second write on 8453 takes nonce 1, whatever Sepolia holds.
  const other = buildPaymentInfo({ payer: PAYER, receiver: CREATOR_WALLET, totalCents: 100, salt: newSalt(), now: t })
  fakeEscrowControl.force({ op: 'authorize', pi: other, signature: '0x1234' })
  assert.equal((await sendOperatorTx(main.id, { op: 'void', pi: other }, t)).nonce, 1)

  // Back on Sepolia, its own rows are all still there and its booking is visible again.
  delete process.env.KIT_CHAIN
  assert.equal((await getBooking(sep.code))?.state, 'funded')
  assert.equal(await getBooking(main.code), null)
})

test('unclaimed open offers on Base Sepolia never count toward the 5-offer cap on Base', db, async () => {
  process.env.KIT_X_MONTHLY_CAP_USD = '1000'
  try {
    const t = clockNow()
    const founderId = await person('fx-tom', 'tom')
    for (let i = 0; i < 5; i++) {
      const creatorId = await person(`fx-other${i}`, `other${i}`)
      await seedRequest({ creatorId, founderId, format: 'post', now: t, unclaimed: true })
    }
    const day = new Date(t.getTime() + 10 * D).toISOString().slice(0, 10)
    const input = { handle: 'new_voice', format: 'post', brief: 'Show it', offerCents: 15000, preferredAt: day }
    assert.deepEqual(await createRequest('fx-tom', input, t), { error: 'You have 5 open offers to people not on EarnKit yet. Wait for an answer.' })
    process.env.KIT_CHAIN = 'base'
    process.env.KIT_FEE_ADDRESS = FEE
    const r = await createRequest('fx-tom', input, t)
    assert.ok('code' in r, 'error' in r ? r.error : '')
  } finally {
    delete process.env.KIT_X_MONTHLY_CAP_USD
  }
})

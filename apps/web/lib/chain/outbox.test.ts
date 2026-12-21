import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { buildPaymentInfo, type PaymentInfo } from './payment-info'
import { fakeEscrowControl } from './fake-escrow'
import { getOperatorTx, maxFeeCap, resolveOperatorTx, sendOperatorTx } from './outbox'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const CREATOR = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const NOW = new Date('2026-12-21T12:00:00Z')
const M = 60_000

function authorized(salt: bigint): PaymentInfo {
  const pi = buildPaymentInfo({ payer: PAYER, receiver: CREATOR, totalCents: 59400, salt, now: NOW })
  fakeEscrowControl.force({ op: 'authorize', pi, signature: '0x1234' })
  return pi
}

beforeEach(async () => {
  fakeEscrowControl.reset()
  fakeEscrowControl.setClock(() => NOW)
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

test('maxFeeCap: KIT_MAX_FEE_GWEI, default 1 gwei; junk falls back to the default', () => {
  const prev = process.env.KIT_MAX_FEE_GWEI
  try {
    delete process.env.KIT_MAX_FEE_GWEI
    assert.equal(maxFeeCap(), 1_000_000_000n)
    process.env.KIT_MAX_FEE_GWEI = '0.25'
    assert.equal(maxFeeCap(), 250_000_000n)
    for (const bad of ['-1', 'abc', '0', '1e3']) {
      process.env.KIT_MAX_FEE_GWEI = bad
      assert.equal(maxFeeCap(), 1_000_000_000n, bad)
    }
  } finally {
    if (prev === undefined) delete process.env.KIT_MAX_FEE_GWEI
    else process.env.KIT_MAX_FEE_GWEI = prev
  }
})

test('concurrent sends get distinct nonces, in order, and each lands once', db, async () => {
  const pis = Array.from({ length: 6 }, (_, i) => authorized(BigInt(100 + i)))
  const out = await Promise.all(pis.map((pi, i) => sendOperatorTx(i + 1, { op: 'void', pi }, NOW)))
  assert.deepEqual(out.map((o) => o.nonce).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5])
  assert.ok(out.every((o) => o.status === 'landed'))
  assert.equal(fakeEscrowControl.mined.length, 6)
})

test('a row is recorded (hash and raw) before its broadcast, and the nonce follows the chain when it is ahead', db, async () => {
  const pi = authorized(200n)
  fakeEscrowControl.failNext('broadcast', new Error('node down'))
  const r = await sendOperatorTx(7, { op: 'void', pi }, NOW)
  assert.equal(r.status, 'pending')
  const row = (await getOperatorTx(r.nonce))!
  assert.equal(row.status, 'signed')
  assert.deepEqual(row.hashes, [r.hash])
  assert.match(row.rawLast, /^0x[0-9a-f]+$/)
  assert.equal(row.bookingId, 7)
  // Re-broadcast on the next resolution: the same raw, so the same hash; it lands.
  const after = await resolveOperatorTx(r.nonce, new Date(NOW.getTime() + M))
  assert.equal(after.status, 'landed')
  assert.equal(after.landedHash, r.hash)
  // Something outside the outbox used nonces 1 and 2: the next allocation starts at the chain's.
  fakeEscrowControl.useNonce(1)
  fakeEscrowControl.useNonce(2)
  const q = authorized(201n)
  assert.equal((await sendOperatorTx(8, { op: 'void', pi: q }, NOW)).nonce, 3)
})

test('a lower nonce of ours holds the queue: the later row waits and is never replaced; the head is replaced', db, async () => {
  const [p, q] = [authorized(300n), authorized(301n)]
  fakeEscrowControl.slowNext('void')
  const a = await sendOperatorTx(1, { op: 'void', pi: p }, NOW)
  const b = await sendOperatorTx(2, { op: 'void', pi: q }, NOW)
  assert.deepEqual([a.status, b.status], ['pending', 'pending'])
  const later = new Date(NOW.getTime() + 31 * M)
  const rb = await resolveOperatorTx(b.nonce, later)
  assert.equal(rb.replacements, 0) // replacing it cannot help while nonce 0 waits
  const ra = (await getOperatorTx(a.nonce))!
  assert.equal(ra.replacements, 1) // the head was moved instead
  fakeEscrowControl.mineNext() // the head's replacement, then the queued one mines by itself
  assert.equal((await resolveOperatorTx(a.nonce, later)).status, 'landed')
  assert.equal((await resolveOperatorTx(b.nonce, later)).status, 'landed')
})

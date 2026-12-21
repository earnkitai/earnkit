import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { buildPaymentInfo, type PaymentInfo } from './payment-info'
import { fakeEscrow, fakeEscrowControl } from './fake-escrow'
import { EscrowError } from './errors'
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

// ---- Task 6a ----

const at = (m: number) => new Date(NOW.getTime() + m * M)
const voidSends = () => fakeEscrowControl.sent.filter((s) => s.op === 'void').length

test('6a(a): a replacement broadcast that fails for a transient reason is retried on the next 3 reads, then needs_owner', db, async () => {
  const pi = authorized(400n)
  fakeEscrowControl.slowNext('void')
  const a = await sendOperatorTx(1, { op: 'void', pi }, NOW)
  fakeEscrowControl.failNext('broadcast', new Error('socket hang up'))
  let r = await resolveOperatorTx(a.nonce, at(31))
  assert.equal(r.status, 'signed') // recorded, not given up
  assert.equal(r.replacements, 1)
  const errors = [new EscrowError('timeout', 'no answer'), new EscrowError('unknown', 'broadcast failed: 502'), new Error('ECONNRESET')]
  for (const [i, e] of errors.entries()) {
    fakeEscrowControl.failNext('broadcast', e)
    r = await resolveOperatorTx(a.nonce, at(32 + i))
    assert.equal(r.status, i < 2 ? 'signed' : 'needs_owner', `retry ${i + 1}`)
  }
  assert.equal(r.note, 'replace_failed')
  assert.equal(r.replacements, 1) // retries resend the same replacement, never a new one
  assert.equal(voidSends(), 1)
})

test('6a(a): a retried replacement that reaches the node lands', db, async () => {
  const pi = authorized(401n)
  fakeEscrowControl.slowNext('void')
  const a = await sendOperatorTx(1, { op: 'void', pi }, NOW)
  fakeEscrowControl.failNext('broadcast', new Error('socket hang up'))
  await resolveOperatorTx(a.nonce, at(31))
  const r = await resolveOperatorTx(a.nonce, at(32))
  assert.equal(r.status, 'sent')
  assert.equal(voidSends(), 2)
  fakeEscrowControl.mineNext()
  const done = await resolveOperatorTx(a.nonce, at(33))
  assert.equal(done.status, 'landed')
  assert.equal(done.landedHash, done.hashes[1])
})

test('6a(a): an underpriced replacement, first try or retry, and a failed signature are final', db, async () => {
  const [p, q, s] = [authorized(402n), authorized(403n), authorized(404n)]
  fakeEscrowControl.slowNext('void')
  const a = await sendOperatorTx(1, { op: 'void', pi: p }, NOW)
  fakeEscrowControl.failNext('broadcast', new EscrowError('underpriced', 'broadcast refused: replacement transaction underpriced'))
  let r = await resolveOperatorTx(a.nonce, at(31))
  assert.deepEqual([r.status, r.note], ['needs_owner', 'replace_failed'])
  await sql`delete from operator_txs`
  fakeEscrowControl.reset()
  fakeEscrowControl.setClock(() => NOW)
  for (const x of [p, q, s]) fakeEscrowControl.force({ op: 'authorize', pi: x, signature: '0x1234' })

  fakeEscrowControl.slowNext('void')
  const b = await sendOperatorTx(2, { op: 'void', pi: q }, NOW)
  fakeEscrowControl.failNext('broadcast', new Error('socket hang up'))
  await resolveOperatorTx(b.nonce, at(31))
  fakeEscrowControl.failNext('broadcast', new EscrowError('unknown', 'broadcast failed: replacement transaction underpriced'))
  r = await resolveOperatorTx(b.nonce, at(32))
  assert.deepEqual([r.status, r.note], ['needs_owner', 'replace_failed'])
  await sql`delete from operator_txs`
  fakeEscrowControl.reset()
  fakeEscrowControl.setClock(() => NOW)
  fakeEscrowControl.force({ op: 'authorize', pi: s, signature: '0x1234' })

  fakeEscrowControl.slowNext('void')
  const c = await sendOperatorTx(3, { op: 'void', pi: s }, NOW)
  fakeEscrowControl.failNext('sign', new EscrowError('unknown', 'signing failed'))
  r = await resolveOperatorTx(c.nonce, at(31))
  assert.deepEqual([r.status, r.note], ['needs_owner', 'replace_failed'])
})

test('6a(b): the chain nonce is read before the advisory lock is taken', db, async () => {
  const pi = authorized(500n)
  const hold = await sql.reserve()
  const orig = fakeEscrow.confirmedNonce
  let reads = 0
  fakeEscrow.confirmedNonce = async () => {
    reads++
    return orig.call(fakeEscrow)
  }
  let pending: Promise<unknown> | null = null
  try {
    await hold`select pg_advisory_lock(hashtext('kit.operator_txs'))`
    pending = sendOperatorTx(1, { op: 'void', pi }, NOW)
    pending.catch(() => {})
    const until = Date.now() + 2000
    while (reads === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 25))
    assert.equal(reads, 1, 'read while another holds the lock')
  } finally {
    await hold`select pg_advisory_unlock_all()`
    hold.release()
    fakeEscrow.confirmedNonce = orig
  }
  const r = (await pending) as { status: string; nonce: number }
  assert.equal(r.status, 'landed')
  assert.equal(r.nonce, 0)
})

test('6a(c): outbox queries wait at most 5s for a lock (55P03), and nothing is recorded', db, async () => {
  const pi = authorized(600n)
  const hold = await sql.reserve()
  try {
    await hold`select pg_advisory_lock(hashtext('kit.operator_txs'))`
    const t0 = Date.now()
    await assert.rejects(sendOperatorTx(1, { op: 'void', pi }, NOW), (e: { code?: string }) => e?.code === '55P03')
    assert.ok(Date.now() - t0 < 8000)
  } finally {
    await hold`select pg_advisory_unlock_all()`
    hold.release()
  }
  assert.equal((await sql`select count(*)::int as n from operator_txs`)[0].n, 0)
  assert.equal(voidSends(), 0)
})

import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { buildPaymentInfo } from '../chain/payment-info'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getEscrow, EscrowError } from '../chain/escrow'
import { getOperatorTx, resolveOperatorTx, type OperatorTx } from '../chain/outbox'
import { act, authorizeAndFund, getBooking, insertBooking, settle } from './store'
import { newCode, newSalt } from './code'
import type { Booking } from './machine'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const CREATOR_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const CREATOR = { xUserId: 'fx-maya' }
const FOUNDER = { xUserId: 'fx-tom' }
const OWNER = { xUserId: 'fx-owner' }
const OTHER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
const savedOwners = process.env.KIT_OWNER_X_IDS

async function person(xId: string, handle: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, payout_address) values (${xId}, ${handle}, ${handle}, ${handle}, ${payout}) returning id`
  return Number(r.id)
}

/** A pending Video booking ($540 + $54) with the PaymentInfo the founder signs stored, as Task 3 creates it. */
async function pendingBooking(t: Date = clockNow(), over: { receiver?: `0x${string}` } = {}): Promise<Booking> {
  const [creatorId, founderId] = [await person('fx-maya', 'maya', CREATOR_WALLET), await person('fx-tom', 'tom')]
  const salt = newSalt()
  const pi = buildPaymentInfo({ payer: PAYER, receiver: over.receiver ?? CREATOR_WALLET, totalCents: 59400, salt, now: clockNow() })
  const b = await insertBooking({ code: newCode(), creatorId, founderId, format: 'video', brief: 'Show the app', link: null, goCode: null, priceCents: 54000, salt: salt.toString(), paymentInfo: pi, payer: PAYER, now: t })
  assert.equal(b.state, 'pending')
  return b
}

/** Funded through the only path: authorizeAndFund. */
async function fundedBooking(t: Date = clockNow()): Promise<Booking> {
  const b = await pendingBooking(t)
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  assert.equal(r.state, 'funded')
  return r
}

/** Write attempts (simulated), refused or not. */
const ops = (op: string) => fakeEscrowControl.calls.filter((c) => c.op === op).length
/** Writes mined successfully on the fake chain. */
const minedOk = (op: string) => fakeEscrowControl.mined.filter((m) => m.op === op && m.status === 'success')
/** The outbox row the booking waits on. */
async function waiting(code: string): Promise<OperatorTx> {
  const b = (await getBooking(code))!
  assert.notEqual(b.pendingNonce, null, 'the booking waits on no tx')
  return (await getOperatorTx(b.pendingNonce!))!
}
const CONFIRMING = { error: 'A payment is still confirming. Try again in a moment.' }
const NEEDS_CHECK = { error: 'This payment is waiting on a manual check. Nothing can change until then.' }
const M = 60_000
const events = async (id: number) => (await sql`select kind, data from booking_events where booking_id = ${id} order by id`).map((e) => ({ kind: e.kind as string, data: e.data as Record<string, unknown> }))

beforeEach(async () => {
  fakeEscrowControl.reset()
  process.env.KIT_OWNER_X_IDS = 'fx-owner'
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  if (savedOwners === undefined) delete process.env.KIT_OWNER_X_IDS
  else process.env.KIT_OWNER_X_IDS = savedOwners
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

test('newCode is 10 base32 characters; newSalt is 256 bits', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 200; i++) {
    const c = newCode()
    assert.match(c, /^[a-z2-7]{10}$/)
    seen.add(c)
  }
  assert.equal(seen.size, 200)
  const s = newSalt()
  assert.ok(s >= 0n && s < 2n ** 256n)
  assert.notEqual(newSalt(), s)
})

test('insert and authorize: money, salt and payment info round-trip; events are written', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  assert.equal(b.priceCents, 54000)
  assert.equal(b.feeCents, 5400)
  assert.equal(b.totalCents, 59400)
  assert.equal(b.paymentInfo?.maxAmount, 594_000000n)
  assert.equal(b.paymentInfo?.salt.toString(), b.salt)
  assert.equal(b.dueAt?.getTime(), t.getTime() + 10 * D)
  const [raw] = await sql`select payment_info from bookings where id = ${b.id}`
  assert.equal(typeof raw.payment_info.maxAmount, 'string')
  assert.deepEqual((await events(b.id)).map((e) => e.kind), ['created', 'authorized'])
})

test('settle on a lapsed funded booking voids once and persists expired', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  assert.equal((await settle(b.code, new Date(t.getTime() + 47 * H))).state, 'funded')
  assert.equal(ops('void'), 0)
  const s = await settle(b.code, new Date(t.getTime() + 48 * H + 1000))
  assert.equal(s.state, 'expired')
  assert.ok(s.voidTx)
  assert.ok(s.closedAt)
  assert.equal(ops('void'), 1)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
  assert.equal((await settle(b.code, new Date(t.getTime() + 60 * H))).state, 'expired')
  assert.equal(ops('void'), 1)
  const ev = (await events(b.id)).at(-1)!
  assert.equal(ev.kind, 'clock')
  assert.equal(ev.data.from, 'funded')
  assert.equal(ev.data.to, 'expired')
})

test('a failed void leaves the booking funded, records effect_failed, and the next settle retries', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  fakeEscrowControl.failNext('void')
  const late = new Date(t.getTime() + 49 * H)
  const s1 = await settle(b.code, late)
  assert.equal(s1.state, 'funded')
  assert.equal(s1.voidTx, null)
  const failed = (await events(b.id)).filter((e) => e.kind === 'effect_failed')
  assert.equal(failed.length, 1)
  assert.equal(failed[0].data.code, 'reverted')
  assert.equal(failed[0].data.effect, 'void')
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 594_000000n)
  const s2 = await settle(b.code, late)
  assert.equal(s2.state, 'expired')
  assert.equal(ops('void'), 2) // the failed try and the retry
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
})

test('release skips the capture when an earlier capture already landed (no double capture)', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  assert.ok(!('error' in (await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H)))))
  const l = await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/1', postId: '1' }, new Date(t.getTime() + 2 * D))
  assert.ok(!('error' in l) && l.state === 'live')
  // An earlier capture landed on chain but the booking never recorded it.
  fakeEscrowControl.force({ op: 'capture', pi: b.paymentInfo!, amount: 594_000000n, fee: 54_000000n })
  const s = await settle(b.code, new Date(t.getTime() + 4 * D + H))
  assert.equal(s.state, 'released')
  assert.ok(s.releasedAt)
  assert.equal(ops('capture'), 0)
  const ev = (await events(b.id)).at(-1)!
  assert.equal(ev.data.to, 'released')
  assert.equal(ev.data.captureSkipped, true)
})

/** A lagging RPC node: the state reads as before the capture (nothing refundable, everything capturable). */
const staleBeforeCapture = () => fakeEscrowControl.staleReads((s) => ({ ...s, capturable: s.capturable + s.refundable, refundable: 0n }))

/** Live and past its flag window, with the release capture sent but not mined yet (the booking waits on it). */
async function captureInFlight(t: Date) {
  const b = await fundedBooking(t)
  assert.ok(!('error' in (await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H)))))
  const l = await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/1', postId: '1' }, new Date(t.getTime() + 2 * D))
  assert.ok(!('error' in l) && l.state === 'live')
  fakeEscrowControl.slowNext('capture')
  const s = await settle(b.code, new Date(t.getTime() + 4 * D + H))
  assert.equal(s.state, 'live')
  assert.notEqual(s.pendingNonce, null)
  return s
}

test('I3: a capture the booking recorded is never sent again, even when the RPC still reads refundable 0', db, async () => {
  const t = clockNow()
  const b = await captureInFlight(t)
  fakeEscrowControl.mineNext()
  staleBeforeCapture()
  const s = await settle(b.code, new Date(t.getTime() + 4 * D + 2 * H))
  assert.equal(s.state, 'released')
  assert.ok(s.captureTx)
  assert.equal(ops('capture'), 1, 'one capture attempt, never a second')
  assert.equal(minedOk('capture').length, 1)
  fakeEscrowControl.staleReads(null)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 594_000000n })
})

test('I3: a landed capture in the outbox (the booking lost it) is never sent again on a stale read', db, async () => {
  const t = clockNow()
  const b = await captureInFlight(t)
  fakeEscrowControl.mineNext()
  // The outbox sees it land, but the booking lost track of it (no pending tx, no capture hash).
  assert.equal((await resolveOperatorTx(b.pendingNonce!, new Date(t.getTime() + 4 * D + 2 * H))).status, 'landed')
  await sql`update bookings set pending_tx = null, pending_nonce = null, capture_tx = null where id = ${b.id}`
  staleBeforeCapture()
  const s = await settle(b.code, new Date(t.getTime() + 4 * D + 3 * H))
  assert.equal(s.state, 'released')
  assert.equal(ops('capture'), 1, 'one capture attempt, never a second')
  assert.equal(minedOk('capture').length, 1)
  const ev = (await events(b.id)).find((e) => e.kind === 'clock' && e.data.to === 'released')!
  assert.equal(ev.data.captureSkipped, true)
})

test('release captures total with the fee; a lower approved price voids the rest', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const ch = await act(b.code, CREATOR, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: 45000, note: 'Shorter cut' }, new Date(t.getTime() + H))
  assert.ok(!('error' in ch) && ch.state === 'change_requested')
  const ap = await act(b.code, FOUNDER, 'approve_change', {}, new Date(t.getTime() + 2 * H))
  assert.ok(!('error' in ap) && ap.state === 'funded' && ap.totalCents === 49500)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + 3 * H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/2', postId: '2' }, new Date(t.getTime() + 2 * D))
  const s = await settle(b.code, new Date(t.getTime() + 4 * D + H))
  assert.equal(s.state, 'released')
  const cap = fakeEscrowControl.calls.find((c) => c.op === 'capture')!
  assert.deepEqual(cap.args, [495_000000n, 45_000000n])
  assert.equal(ops('void'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 495_000000n })
})

test('two concurrent settles run the void once (the second skips the locked row)', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const late = new Date(t.getTime() + 49 * H)
  const [a, c] = await Promise.all([settle(b.code, late), settle(b.code, late)])
  assert.ok([a.state, c.state].includes('expired'))
  assert.equal((await getBooking(b.code))?.state, 'expired')
  assert.equal(ops('void'), 1)
  assert.equal((await events(b.id)).filter((e) => e.kind === 'clock').length, 1)
})

test('act: only the right party may act; decline voids; strangers and unknown codes are refused', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  assert.ok('error' in (await act(b.code, { xUserId: 'fx-stranger' }, 'decline', { reason: 'Busy' }, soon)))
  assert.ok('error' in (await act(b.code, FOUNDER, 'accept', {}, soon)))
  assert.ok('error' in (await act(b.code, CREATOR, 'release', {}, soon)))
  assert.ok('error' in (await act('zzzzzzzzzz', CREATOR, 'accept', {}, soon)))
  assert.ok('error' in (await act(b.code, CREATOR, 'change', { dueAt: new Date(t.getTime() + 30 * D) }, soon)))
  const d = await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon)
  assert.ok(!('error' in d))
  assert.equal(d.state, 'declined')
  assert.equal(d.declineReason, 'Busy')
  assert.equal(ops('void'), 1)
  const last = (await events(b.id)).at(-1)!
  assert.equal(last.kind, 'decline')
  assert.equal(last.data.by, CREATOR.xUserId)
  await assert.rejects(settle('zzzzzzzzzz'), /not found/)
  assert.equal(await getBooking('zzzzzzzzzz'), null)
})

test('act: a failed void on decline returns an error and leaves the booking funded', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  fakeEscrowControl.failNext('void')
  const r = await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, new Date(t.getTime() + H))
  assert.ok('error' in r)
  assert.equal((await getBooking(b.code))?.state, 'funded')
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed').length, 1)
})

test('flag holds the booking; the owner releases or refunds', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/3', postId: '3' }, new Date(t.getTime() + 2 * D))
  const f = await act(b.code, FOUNDER, 'flag', { note: 'No label' }, new Date(t.getTime() + 3 * D))
  assert.ok(!('error' in f) && f.state === 'flagged')
  assert.equal((await settle(b.code, new Date(t.getTime() + 30 * D))).state, 'flagged')
  assert.ok('error' in (await act(b.code, FOUNDER, 'refund', {}, new Date(t.getTime() + 4 * D))))
  const r = await act(b.code, OWNER, 'refund', {}, new Date(t.getTime() + 4 * D))
  assert.ok(!('error' in r) && r.state === 'refunded')
  assert.equal(ops('void'), 1)
  assert.equal(ops('capture'), 0)
})

test('a release due past the authorization expiry never captures: escrow_expired once, left for the owner', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/4', postId: '4' }, new Date(t.getTime() + 2 * D))
  const late = new Date(b.paymentInfo!.authorizationExpiry * 1000 + H)
  assert.equal((await settle(b.code, late)).state, 'live')
  assert.equal((await settle(b.code, late)).state, 'live')
  assert.equal(ops('capture'), 0)
  assert.equal((await events(b.id)).filter((e) => e.kind === 'escrow_expired').length, 1)
})

test('a pending booking older than 30 minutes is abandoned with no escrow call', db, async () => {
  const [creatorId, founderId] = [await person('fx-maya', 'maya'), await person('fx-tom', 'tom')]
  const t = clockNow()
  const b = await insertBooking({ code: newCode(), creatorId, founderId, format: 'post', brief: 'Hi', link: null, goCode: null, priceCents: 18000, salt: newSalt().toString(), now: t })
  assert.equal((await settle(b.code, new Date(t.getTime() + 29 * 60_000))).state, 'pending')
  const s = await settle(b.code, new Date(t.getTime() + 30 * 60_000))
  assert.equal(s.state, 'abandoned')
  assert.equal(fakeEscrowControl.calls.length, 0)
})

test('capture lands but the remainder void fails: released at once (money is out), the remainder void is retried', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: 45000 }, new Date(t.getTime() + H))
  await act(b.code, FOUNDER, 'approve_change', {}, new Date(t.getTime() + 2 * H))
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + 3 * H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/5', postId: '5' }, new Date(t.getTime() + 2 * D))
  const due = new Date(t.getTime() + 4 * D + H)
  fakeEscrowControl.failNext('void')
  const s1 = await settle(b.code, due)
  assert.equal(s1.state, 'released')
  assert.match(String(s1.captureTx), /^0x[0-9a-f]{64}$/)
  assert.equal(s1.pendingTx?.effect, 'void_rest')
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed').length, 1)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 99_000000n)
  const s2 = await settle(b.code, due)
  assert.equal(s2.state, 'released')
  assert.equal(s2.pendingTx, null)
  assert.ok(s2.voidTx)
  assert.equal(ops('capture'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 495_000000n })
})

// ---- fix round 1 ----

test('authorizeAndFund: authorizes once, checks the chain, stores our own hash; a double submit returns the funded booking', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r))
  assert.equal(r.state, 'funded')
  assert.equal(ops('authorize'), 1)
  assert.equal(await getEscrow().receipt(r.authTx!), 'success')
  assert.deepEqual(await getEscrow().state(r.paymentInfo!), { collected: true, capturable: 594_000000n, refundable: 0n })
  const again = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in again) && again.state === 'funded')
  assert.equal(ops('authorize'), 1)
  assert.deepEqual((await events(b.id)).map((e) => e.kind), ['created', 'authorized'])
})

test('authorizeAndFund refuses a payment that differs from the server rebuild, the wrong founder or payer; act cannot fund', db, async () => {
  const t = clockNow()
  const wrongReceiver = await pendingBooking(t, { receiver: OTHER })
  assert.deepEqual(await authorizeAndFund(wrongReceiver.code, FOUNDER.xUserId, '0x1234', PAYER, t), { error: "The payment doesn't match this booking." })
  await resetKitForTests()
  const b = await pendingBooking(t)
  assert.ok('error' in (await authorizeAndFund(b.code, CREATOR.xUserId, '0x1234', PAYER, t)))
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', OTHER, t), { error: "The payment doesn't match this booking." })
  assert.ok('error' in (await act(b.code, FOUNDER, 'authorized', {}, t)))
  // A stored payment tampered with (fee bps above 10%) is refused too.
  await sql`update bookings set payment_info = jsonb_set(payment_info, '{maxFeeBps}', '2000') where id = ${b.id}`
  assert.ok('error' in (await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)))
  assert.equal(ops('authorize'), 0)
  assert.equal((await getBooking(b.code))?.state, 'pending')
})

test('authorizeAndFund retry: already collected on chain goes straight to verify and fund', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  fakeEscrowControl.force({ op: 'authorize', pi: b.paymentInfo!, signature: '0x1234' }) // already collected on chain
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r) && r.state === 'funded')
  assert.equal(r.authTx, null) // never a hash we did not get from our own call
  assert.equal(ops('authorize'), 0)
})

test('authorizeAndFund: a timed-out authorize waits for its receipt, then funds with that hash', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), CONFIRMING)
  const hash = (await waiting(b.code)).hashes[0]
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), CONFIRMING)
  fakeEscrowControl.mine(hash)
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r) && r.state === 'funded')
  assert.equal(r.authTx, hash)
  assert.equal(r.pendingTx, null)
  assert.equal(ops('authorize'), 1)
})

test('M1: an authorize that lands after the wait funds the booking on the next settle (no founder retry needed)', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), CONFIRMING)
  const hash = (await waiting(b.code)).hashes[0]
  fakeEscrowControl.mine(hash)
  const later = new Date(t.getTime() + 5 * M)
  const s = await settle(b.code, later)
  assert.equal(s.state, 'funded')
  assert.equal(s.authTx, hash)
  assert.equal(s.pendingTx, null)
  assert.equal(s.fundedAt?.getTime(), later.getTime())
  assert.equal(ops('authorize'), 1)
  assert.equal(ops('void'), 0)
  assert.ok((await events(b.id)).some((e) => e.kind === 'authorized' && e.data.by === 'landed'))
})

test('M1: a landed authorize the booking lost track of still funds it (reconciled from the outbox)', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), CONFIRMING)
  const row = await waiting(b.code)
  fakeEscrowControl.mine(row.hashes[0])
  assert.equal((await resolveOperatorTx(row.nonce, t)).status, 'landed')
  await sql`update bookings set pending_tx = null, pending_nonce = null where id = ${b.id}`
  const s = await settle(b.code, new Date(t.getTime() + 5 * M))
  assert.equal(s.state, 'funded')
  assert.equal(s.authTx, row.hashes[0])
  assert.equal(ops('void'), 0)
})

test('M1: a landed authorize the chain does not show held in full is not funded', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), CONFIRMING)
  fakeEscrowControl.mine((await waiting(b.code)).hashes[0])
  fakeEscrowControl.staleReads((s) => ({ ...s, capturable: s.capturable - 1n }))
  const s = await settle(b.code, new Date(t.getTime() + 5 * M))
  assert.equal(s.state, 'pending')
})

test('abandoned voids an authorization that was collected but never funded (no stranded money)', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  fakeEscrowControl.force({ op: 'authorize', pi: b.paymentInfo!, signature: '0x1234' })
  const deadline = Math.max(t.getTime() + 30 * 60_000, b.paymentInfo!.preApprovalExpiry * 1000 + 2 * 60_000)
  assert.equal((await settle(b.code, new Date(deadline - 1000))).state, 'pending')
  const s = await settle(b.code, new Date(deadline))
  assert.equal(s.state, 'abandoned')
  assert.equal(ops('void'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 0n })
})

test('a void that finds the money already captured is already_captured: the booking does not move', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  fakeEscrowControl.force({ op: 'capture', pi: b.paymentInfo!, amount: 594_000000n, fee: 54_000000n })
  const s = await settle(b.code, new Date(t.getTime() + 11 * D)) // past due: missed + void
  assert.equal(s.state, 'accepted')
  const f = (await events(b.id)).filter((e) => e.kind === 'effect_failed')
  assert.equal(f.length, 1)
  assert.equal(f[0].data.code, 'already_captured')
  assert.equal(ops('void'), 0)
})

test('release times out, the capture lands, then a refund never persists refunded: the release completes', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/6', postId: '6' }, new Date(t.getTime() + 2 * D))
  await act(b.code, FOUNDER, 'flag', { note: 'No label' }, new Date(t.getTime() + 3 * D))
  fakeEscrowControl.slowNext('capture')
  const at4 = new Date(t.getTime() + 4 * D)
  assert.deepEqual(await act(b.code, OWNER, 'release', {}, at4), CONFIRMING)
  const mid = (await getBooking(b.code))!
  assert.equal(mid.state, 'flagged')
  assert.equal(mid.pendingTx?.op, 'capture')
  const h = (await waiting(b.code)).hashes[0]
  assert.deepEqual(await act(b.code, OWNER, 'refund', {}, at4), CONFIRMING) // nothing moves
  assert.equal(ops('void'), 0)
  fakeEscrowControl.mine(h)
  const r = await act(b.code, OWNER, 'refund', {}, at4)
  assert.ok('error' in r)
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'released')
  assert.equal(end.captureTx, h)
  assert.equal(end.pendingTx, null)
  assert.equal(ops('capture'), 1)
  assert.equal(ops('void'), 0)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 594_000000n })
})

test('a decline void times out, the creator tries to accept, and the booking ends declined once the receipt lands', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  fakeEscrowControl.slowNext('void')
  assert.deepEqual(await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon), CONFIRMING)
  assert.deepEqual(await act(b.code, CREATOR, 'accept', {}, soon), CONFIRMING)
  const mid = (await getBooking(b.code))!
  assert.equal(mid.state, 'funded')
  const h = (await waiting(b.code)).hashes[0]
  fakeEscrowControl.mine(h)
  assert.ok('error' in (await act(b.code, CREATOR, 'accept', {}, soon))) // resolves to declined first
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'declined')
  assert.equal(end.declineReason, 'Busy')
  assert.equal(end.voidTx, h)
  assert.equal(end.acceptedAt, null)
  assert.equal(ops('void'), 1)
})

test('a pending write that reverts is re-run from chain state: the decline completes, the accept is refused', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  fakeEscrowControl.slowNext('void')
  await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon)
  fakeEscrowControl.revert((await waiting(b.code)).hashes[0])
  const r = await act(b.code, CREATOR, 'accept', {}, soon)
  assert.ok('error' in r)
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'declined')
  assert.equal(end.pendingTx, null)
  assert.ok((await events(b.id)).some((e) => e.kind === 'tx_reverted'))
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
  assert.equal(minedOk('void').length, 1)
})

test('settle never waits for a locked row; act gives up after 5s with Busy', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  let release!: () => void
  const hold = new Promise<void>((r) => (release = r))
  let locked!: () => void
  const isLocked = new Promise<void>((r) => (locked = r))
  const holder = sql.begin(async (tx) => {
    await tx`select 1 from bookings where code = ${b.code} for update`
    locked()
    await hold
  })
  await isLocked
  try {
    const t0 = Date.now()
    const s = await settle(b.code, new Date(t.getTime() + 49 * H))
    assert.equal(s.state, 'funded') // unchanged, not blocked
    assert.ok(Date.now() - t0 < 1000)
    const a = await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
    assert.deepEqual(a, { error: 'Busy. Try again in a moment.' })
    assert.ok(Date.now() - t0 >= 4900)
  } finally {
    release()
    await holder
  }
  assert.equal(ops('void'), 0)
})

test('effect_failed is deduped: same effect and code within an hour writes once', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const late = new Date(t.getTime() + 49 * H)
  fakeEscrowControl.failNext('void')
  await settle(b.code, late)
  fakeEscrowControl.failNext('void')
  await settle(b.code, new Date(late.getTime() + 30 * 60_000))
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed').length, 1)
  fakeEscrowControl.failNext('void')
  await settle(b.code, new Date(late.getTime() + 2 * H))
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed').length, 2)
  fakeEscrowControl.failNext('void', new TypeError('x'))
  await settle(b.code, new Date(late.getTime() + 2 * H))
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed').length, 3) // a different code
})

test('a non-escrow error stores only its class name and code, never its message', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  fakeEscrowControl.failNext('void', new TypeError('fetch failed https://base-sepolia.example/v2/SECRETKEY'))
  assert.equal((await settle(b.code, new Date(t.getTime() + 49 * H))).state, 'funded')
  const f = (await events(b.id)).find((e) => e.kind === 'effect_failed')!
  assert.equal(f.data.code, 'unknown')
  assert.equal(f.data.errorClass, 'TypeError')
  assert.equal('message' in f.data, false)
  assert.ok(!JSON.stringify(f.data).includes('SECRETKEY'))
})

test('a creator cannot book themselves (db check)', db, async () => {
  const id = await person('fx-solo', 'solo')
  await assert.rejects(
    insertBooking({ code: newCode(), creatorId: id, founderId: id, format: 'post', brief: 'x', link: null, goCode: null, priceCents: 2000, salt: '1' }),
    /check/,
  )
})

// ---- fix round 2 ----

test('reviewer case: lower price, flagged, release with a failed void, then refund: stays released, refund refused', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: 45000 }, new Date(t.getTime() + H))
  await act(b.code, FOUNDER, 'approve_change', {}, new Date(t.getTime() + 2 * H))
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + 3 * H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/7', postId: '7' }, new Date(t.getTime() + 2 * D))
  await act(b.code, FOUNDER, 'flag', { note: 'No label' }, new Date(t.getTime() + 3 * D))
  const at4 = new Date(t.getTime() + 4 * D)
  fakeEscrowControl.failNext('void')
  const rel = await act(b.code, OWNER, 'release', {}, at4)
  assert.ok(!('error' in rel) && rel.state === 'released')
  const ref = await act(b.code, OWNER, 'refund', {}, at4)
  assert.deepEqual(ref, { error: 'This booking was already paid out.' })
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'released')
  assert.equal(end.pendingTx, null) // the remainder void was retried and done
  assert.equal(ops('capture'), 1)
  assert.equal(ops('void'), 2) // the failed one and the retry, which voided only the remainder
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 495_000000n })
  assert.ok(!(await events(b.id)).some((e) => e.data.to === 'refunded'))
})

test('a void with money captured is already_captured even while something is still capturable', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  fakeEscrowControl.force({ op: 'capture', pi: b.paymentInfo!, amount: 100_000000n, fee: 10_000000n }) // partial capture behind our back
  const r = await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, new Date(t.getTime() + H))
  assert.deepEqual(r, { error: 'This booking was already paid out.' })
  assert.equal((await getBooking(b.code))?.state, 'funded')
  assert.equal(ops('void'), 0)
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed')[0].data.code, 'already_captured')
})

test('a landed write whose re-run fails keeps its hash on the row and its intent for the next read', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/8', postId: '8' }, new Date(t.getTime() + 2 * D))
  const due = new Date(t.getTime() + 4 * D + H)
  fakeEscrowControl.slowNext('capture')
  assert.equal((await settle(b.code, due)).state, 'live')
  const hash = (await waiting(b.code)).hashes[0]
  fakeEscrowControl.mine(hash)
  fakeEscrowControl.failNext('state', new TypeError('rpc down'))
  const s1 = await settle(b.code, due)
  assert.equal(s1.state, 'live')
  assert.equal(s1.captureTx, hash) // kept even though the re-run failed
  assert.equal(s1.pendingNonce, null) // a hash-less retry now
  assert.equal(s1.pendingTx?.to, 'released')
  const s2 = await settle(b.code, due)
  assert.equal(s2.state, 'released')
  assert.equal(s2.captureTx, hash)
  assert.equal(s2.pendingTx, null)
  assert.equal(ops('capture'), 1)
  assert.equal(minedOk('capture').length, 1)
})

test('authorizeAndFund rejects expiries outside policy', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  const pi = b.paymentInfo!
  const tamper = async (patch: Record<string, number>) => {
    for (const [k, v] of Object.entries(patch)) await sql`update bookings set payment_info = jsonb_set(payment_info, ${'{' + k + '}'}, ${String(v)}::jsonb) where id = ${b.id}`
  }
  const fund = () => authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  const MISMATCH = { error: "The payment doesn't match this booking." }
  await tamper({ refundExpiry: pi.refundExpiry + 60 })
  assert.deepEqual(await fund(), MISMATCH)
  await tamper({ refundExpiry: pi.authorizationExpiry + 86400, authorizationExpiry: pi.authorizationExpiry + 86400 }) // longer than policy
  assert.deepEqual(await fund(), MISMATCH)
  await tamper({ refundExpiry: pi.preApprovalExpiry + 30 * 86400, authorizationExpiry: pi.preApprovalExpiry + 30 * 86400 }) // shorter than the longest path
  assert.deepEqual(await fund(), MISMATCH)
  await tamper({ refundExpiry: pi.refundExpiry, authorizationExpiry: pi.authorizationExpiry })
  const ok = await fund()
  assert.ok(!('error' in ok) && ok.state === 'funded')
  assert.equal(ops('authorize'), 1)
})

// ---- fix round 3, on the outbox ----

/** A $594 booking lowered to $200 + $20 = $220, accepted and live; returns it and the release time. */
async function lowered220(t: Date) {
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: 20000 }, new Date(t.getTime() + H))
  const ap = await act(b.code, FOUNDER, 'approve_change', {}, new Date(t.getTime() + 2 * H))
  assert.ok(!('error' in ap) && ap.totalCents === 22000)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + 3 * H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/9', postId: '9' }, new Date(t.getTime() + 2 * D))
  return { b, due: new Date(t.getTime() + 4 * D + H) }
}

/** Exactly $220 captured on chain: creator $200, fee $20, $374 back to the payer, nothing left. */
async function assertExactly220(b: Booking) {
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 220_000000n })
  assert.equal(fakeEscrowControl.balance(CREATOR_WALLET), 200_000000n)
  assert.equal(fakeEscrowControl.balance(b.paymentInfo!.feeReceiver), 20_000000n)
  assert.equal(fakeEscrowControl.balance(PAYER), -220_000000n)
  assert.equal(minedOk('capture').length, 1)
}

test('a capture never runs when something was already captured, even less than the total', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  fakeEscrowControl.force({ op: 'capture', pi: b.paymentInfo!, amount: 100_000000n, fee: 10_000000n }) // partial, behind our back
  const s = await settle(b.code, due)
  assert.equal(s.state, 'released')
  assert.equal(ops('capture'), 0)
  assert.equal((await getEscrow().state(b.paymentInfo!)).refundable, 100_000000n)
  assert.equal((await events(b.id)).at(-1)!.data.capturedOnChain, '100000000')
})

test('a reverted capture re-run past the capture limit fails for good: intent cleared, clocks run (escrow_expired)', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/10', postId: '10' }, new Date(t.getTime() + 2 * D))
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, new Date(t.getTime() + 4 * D + H))
  fakeEscrowControl.revert((await waiting(b.code)).hashes[0])
  const late = new Date(b.paymentInfo!.authorizationExpiry * 1000 + H) // the re-run is past the capture limit
  const s = await settle(b.code, late)
  assert.equal(s.state, 'live')
  assert.equal(s.pendingTx, null)
  const ev = await events(b.id)
  assert.ok(ev.some((e) => e.kind === 'effect_failed' && e.data.code === 'reverted'))
  assert.ok(ev.some((e) => e.kind === 'escrow_expired'))
  const f = await act(b.code, FOUNDER, 'flag', {}, late)
  assert.ok('error' in f && !/confirming/.test(f.error))
})

test('a definite failure lets the owner act: a reverted release capture refused on re-run, then the refund goes through', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/11', postId: '11' }, new Date(t.getTime() + 2 * D))
  await act(b.code, FOUNDER, 'flag', { note: 'No label' }, new Date(t.getTime() + 3 * D))
  const at4 = new Date(t.getTime() + 4 * D)
  fakeEscrowControl.slowNext('capture')
  assert.deepEqual(await act(b.code, OWNER, 'release', {}, at4), CONFIRMING)
  fakeEscrowControl.revert((await waiting(b.code)).hashes[0])
  fakeEscrowControl.failNext('capture') // the re-run is refused (definite: reverted)
  const r = await act(b.code, OWNER, 'refund', {}, new Date(at4.getTime() + 31 * M))
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  assert.equal(r.state, 'refunded')
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 0n })
})

test('hash-less retries stop after 5: needs_owner, and act never says confirming for them', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: 45000 }, new Date(t.getTime() + H))
  await act(b.code, FOUNDER, 'approve_change', {}, new Date(t.getTime() + 2 * H))
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + 3 * H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/12', postId: '12' }, new Date(t.getTime() + 2 * D))
  const due = new Date(t.getTime() + 4 * D + H)
  fakeEscrowControl.failNext('void', new TypeError('rpc down'), 6)
  assert.equal((await settle(b.code, due)).pendingTx?.attempts, 1) // released, remainder void queued
  for (let i = 2; i <= 5; i++) assert.equal((await settle(b.code, due)).pendingTx?.attempts, i)
  const r = await act(b.code, OWNER, 'refund', {}, due)
  assert.deepEqual(r, { error: 'This booking was already paid out.' }) // not "confirming"
  const end = (await getBooking(b.code))!
  assert.equal(end.pendingTx, null)
  assert.equal(end.state, 'released')
  assert.ok((await events(b.id)).some((e) => e.kind === 'needs_owner'))
  assert.equal(ops('void'), 6)
  await settle(b.code, due)
  assert.equal(ops('void'), 6) // no more tries
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'void').length, 0) // nothing was ever signed and sent
})

test('a transient failure before signing (nonce lookup down) signs and records nothing; the next try goes through', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  fakeEscrowControl.failNext('nonce', new TypeError('rpc down'))
  const r = await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon)
  assert.deepEqual(r, { error: "The payment didn't go through. Try again in a minute." })
  const mid = (await getBooking(b.code))!
  assert.equal(mid.state, 'funded')
  assert.equal(mid.pendingNonce, null) // nothing was signed, so nothing is recorded or waited on
  assert.equal((await sql`select count(*)::int as n from operator_txs where op = 'void'`)[0].n, 0)
  const d = await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon)
  assert.ok(!('error' in d) && d.state === 'declined')
  assert.deepEqual(fakeEscrowControl.sent.map((x) => x.nonce), [0, 1]) // the authorize and one void: no nonce wasted
})

// ---- round 4: the write-ahead operator tx outbox ----

for (const which of ['original', 'replacement'] as const) {
  test(`$594 lowered to $220: a slow capture is replaced in its own slot after 30 min; the ${which} is mined: exactly $220 moves`, db, async () => {
    const t = clockNow()
    const { b, due } = await lowered220(t)
    fakeEscrowControl.slowNext('capture')
    assert.equal((await settle(b.code, due)).state, 'live')
    const first = await waiting(b.code)
    assert.equal(first.status, 'sent')
    assert.equal(fakeEscrowControl.confirmedNonce(), first.nonce) // held: the slot is still open
    assert.deepEqual(await act(b.code, OWNER, 'refund', {}, due), CONFIRMING)
    assert.equal((await settle(b.code, new Date(due.getTime() + 29 * M))).state, 'live') // under 30 min: wait
    assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'capture').length, 1)

    const later = new Date(due.getTime() + 31 * M)
    assert.equal((await settle(b.code, later)).state, 'live')
    const second = await waiting(b.code)
    assert.equal(second.nonce, first.nonce)
    assert.equal(second.replacements, 1)
    assert.equal(second.hashes.length, 2)
    assert.equal(second.hashes[0], first.hashes[0])
    assert.ok(second.maxFee * 100n >= first.maxFee * 125n)
    const captures = fakeEscrowControl.sent.filter((x) => x.op === 'capture')
    assert.deepEqual(captures.map((c) => c.nonce), [first.nonce, first.nonce]) // never a second nonce
    assert.deepEqual(captures[1].args, [220_000000n, 20_000000n])

    const mined = which === 'original' ? second.hashes[0] : second.hashes[1]
    fakeEscrowControl.mine(mined)
    const s = await settle(b.code, new Date(later.getTime() + M))
    assert.equal(s.state, 'released')
    assert.equal(s.captureTx, mined)
    assert.equal(s.pendingTx, null)
    assert.equal((await getOperatorTx(first.nonce))!.status, 'landed')
    await assertExactly220(b)
    await settle(b.code, new Date(later.getTime() + 2 * H))
    assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'capture').length, 2) // no third capture, ever
    await assertExactly220(b)
  })
}

test('the broadcast throws after the node took the capture: same hash and nonce kept, it lands once', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  fakeEscrowControl.slowNext('capture')
  fakeEscrowControl.lostResponseNext()
  assert.equal((await settle(b.code, due)).state, 'live')
  const row = await waiting(b.code)
  assert.equal(row.status, 'signed') // recorded before broadcast; the broadcast "failed"
  assert.deepEqual(await act(b.code, OWNER, 'refund', {}, due), CONFIRMING)
  for (let i = 1; i <= 3; i++) assert.equal((await settle(b.code, new Date(due.getTime() + i * M))).state, 'live') // re-broadcast: already known
  fakeEscrowControl.mineNext()
  const s = await settle(b.code, new Date(due.getTime() + 5 * M))
  assert.equal(s.state, 'released')
  assert.equal(s.captureTx, row.hashes[0])
  const captures = fakeEscrowControl.sent.filter((x) => x.op === 'capture')
  assert.deepEqual(captures.map((c) => c.nonce), [row.nonce]) // one nonce, one tx
  await assertExactly220(b)

  // The same failure on a tx that mines at once: resolved on the spot by its receipt.
  const b2 = await secondBooking(t)
  fakeEscrowControl.lostResponseNext()
  const d = await act(b2.code, CREATOR2, 'decline', { reason: 'Busy' }, new Date(t.getTime() + H))
  assert.ok(!('error' in d) && d.state === 'declined')
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'void').length, 2) // the remainder void above, and this one
})

/** Another funded $594 booking between two new people. */
async function secondBooking(t: Date): Promise<Booking> {
  const [creatorId, founderId] = [await person(CREATOR2.xUserId, 'ana', OTHER), await person(FOUNDER2.xUserId, 'ben')]
  const salt = newSalt()
  const pi = buildPaymentInfo({ payer: PAYER, receiver: OTHER, totalCents: 59400, salt, now: clockNow() })
  const b = await insertBooking({ code: newCode(), creatorId, founderId, format: 'video', brief: 'Two', link: null, goCode: null, priceCents: 54000, salt: salt.toString(), paymentInfo: pi, payer: PAYER, now: t })
  const r = await authorizeAndFund(b.code, FOUNDER2.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r) && r.state === 'funded')
  return r
}
const CREATOR2 = { xUserId: 'fx-ana' }
const FOUNDER2 = { xUserId: 'fx-ben' }

test('two bookings release at the same moment: distinct nonces, each captured once', db, async () => {
  const t = clockNow()
  const a = await fundedBooking(t)
  const c = await secondBooking(t)
  // One post pays out one booking (unique post_id), so each has its own.
  for (const [b, who, post] of [[a, CREATOR, '13'], [c, CREATOR2, '14']] as const) {
    await act(b.code, who, 'accept', {}, new Date(t.getTime() + H))
    await act(b.code, who, 'live', { liveUrl: `https://x.com/x/status/${post}`, postId: post }, new Date(t.getTime() + 2 * D))
  }
  const due = new Date(t.getTime() + 4 * D + H)
  const [sa, sc] = await Promise.all([settle(a.code, due), settle(c.code, due)])
  assert.equal(sa.state, 'released')
  assert.equal(sc.state, 'released')
  const caps = minedOk('capture')
  assert.equal(caps.length, 2)
  assert.notEqual(caps[0].nonce, caps[1].nonce)
  assert.equal(new Set(fakeEscrowControl.sent.map((x) => x.nonce)).size, fakeEscrowControl.sent.length) // no nonce sent twice
  for (const b of [a, c]) assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 594_000000n })
  const [rows] = await sql`select count(*)::int as n, count(distinct nonce)::int as d from operator_txs where op = 'capture'`
  assert.deepEqual(rows, { n: 2, d: 2 })
})

test('3 replacements without a receipt: needs_owner, nothing more is sent, and a late landing still completes', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, due)
  for (let i = 1; i <= 4; i++) await settle(b.code, new Date(due.getTime() + i * 31 * M))
  const row = await waiting(b.code)
  assert.equal(row.status, 'needs_owner')
  assert.equal(row.note, 'max_replacements')
  assert.equal(row.replacements, 3)
  assert.equal(row.hashes.length, 4)
  const sends = () => fakeEscrowControl.sent.filter((x) => x.op === 'capture').length
  assert.equal(sends(), 4)
  for (let i = 5; i <= 8; i++) await settle(b.code, new Date(due.getTime() + i * 31 * M))
  assert.equal(sends(), 4) // stopped
  assert.deepEqual(await act(b.code, OWNER, 'refund', {}, new Date(due.getTime() + 9 * 31 * M)), NEEDS_CHECK)
  assert.equal((await events(b.id)).filter((e) => e.kind === 'needs_owner').length, 1)
  assert.equal((await getBooking(b.code))!.state, 'live')

  fakeEscrowControl.mine(row.hashes[3]) // it lands after all
  const s = await settle(b.code, new Date(due.getTime() + 10 * 31 * M))
  assert.equal(s.state, 'released')
  await assertExactly220(b)
})

test('the fee cap stops replacements: needs_owner, no further sends', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  const b2 = await secondBooking(t) // funded now: a held nonce would queue its authorize behind it
  fakeEscrowControl.setFees({ maxFeePerGas: 900_000_000n, maxPriorityFeePerGas: 1_000_000n }) // 0.9 gwei; 1.25x is over 1 gwei
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, due)
  await settle(b.code, new Date(due.getTime() + 31 * M))
  const row = await waiting(b.code)
  assert.equal(row.status, 'needs_owner')
  assert.equal(row.note, 'fee_cap')
  assert.equal(row.replacements, 0)
  await settle(b.code, new Date(due.getTime() + 3 * H))
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'capture').length, 1)
  assert.ok(fakeEscrowControl.sent.every((x) => x.maxFeePerGas <= 1_000_000_000n))

  // A network fee above the cap is never signed at all.
  fakeEscrowControl.setFees({ maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000n })
  assert.deepEqual(await act(b2.code, CREATOR2, 'decline', { reason: 'Busy' }, new Date(t.getTime() + H)), { error: "The payment didn't go through. Try again in a minute." })
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'void').length, 0)
})

test('an underpriced replacement goes to needs_owner at once, never retried forever', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, due)
  fakeEscrowControl.failNext('broadcast', new EscrowError('unknown', 'broadcast failed: replacement transaction underpriced'))
  await settle(b.code, new Date(due.getTime() + 31 * M))
  const row = await waiting(b.code)
  assert.equal(row.status, 'needs_owner')
  assert.equal(row.note, 'replace_failed')
  assert.equal(row.hashes.length, 2) // recorded before the broadcast was tried
  for (let i = 2; i <= 6; i++) await settle(b.code, new Date(due.getTime() + i * 31 * M))
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'capture').length, 1) // only the original ever reached the node
  assert.equal((await waiting(b.code)).replacements, 1)
  fakeEscrowControl.mineNext() // the original lands
  assert.equal((await settle(b.code, new Date(due.getTime() + 7 * 31 * M))).state, 'released')
  await assertExactly220(b)
})

test('a used slot with no receipt for any of our hashes is needs_owner; the owner rules it dropped and it re-runs once', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, due)
  const row = await waiting(b.code)
  fakeEscrowControl.drop(row.hashes[0])
  fakeEscrowControl.useNonce(row.nonce) // "impossible": something else used our nonce
  assert.equal((await settle(b.code, new Date(due.getTime() + M))).state, 'live')
  const r2 = (await getOperatorTx(row.nonce))!
  assert.equal(r2.status, 'needs_owner')
  assert.equal(r2.note, 'dropped')
  await settle(b.code, new Date(due.getTime() + 2 * H))
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'capture').length, 1) // never guessed
  await sql`update operator_txs set status = 'dropped' where nonce = ${row.nonce}` // the owner checked: nothing landed
  const s = await settle(b.code, new Date(due.getTime() + 3 * H))
  assert.equal(s.state, 'released')
  assert.ok((await events(b.id)).some((e) => e.kind === 'tx_dropped'))
  const caps = fakeEscrowControl.sent.filter((x) => x.op === 'capture')
  assert.equal(caps.length, 2)
  assert.ok(caps[1].nonce > row.nonce) // a fresh nonce only after the owner's ruling
  await assertExactly220(b)
})

test('a recorded tx the booking lost track of still blocks it: no second write until it resolves', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, due)
  const row = await waiting(b.code)
  await sql`update bookings set pending_tx = null, pending_nonce = null where id = ${b.id}` // as if the booking commit was lost
  assert.equal((await settle(b.code, new Date(due.getTime() + M))).state, 'live')
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'capture').length, 1)
  fakeEscrowControl.mine(row.hashes[0])
  const s = await settle(b.code, new Date(due.getTime() + 2 * M))
  assert.equal(s.state, 'released') // the clock re-runs, finds the capture landed, voids the rest
  assert.equal(s.captureTx, row.hashes[0])
  await assertExactly220(b)
})

// ---- Task 6a ----

/** Funded, accepted, live and flagged: the owner decides. */
async function flaggedBooking(t: Date): Promise<Booking> {
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/61', postId: '61' }, new Date(t.getTime() + 2 * D))
  const f = await act(b.code, FOUNDER, 'flag', { note: 'No label' }, new Date(t.getTime() + 3 * D))
  assert.ok(!('error' in f) && f.state === 'flagged')
  return f
}

test('6a(c): an outbox lock held past 5s answers Busy; nothing is signed or kept, and the next try goes through', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  const hold = await sql.reserve()
  try {
    await hold`select pg_advisory_lock(hashtext('kit.operator_txs'))`
    assert.deepEqual(await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon), { error: 'Busy. Try again in a moment.' })
  } finally {
    await hold`select pg_advisory_unlock_all()`
    hold.release()
  }
  const mid = (await getBooking(b.code))!
  assert.equal(mid.state, 'funded')
  assert.equal(mid.pendingTx, null)
  assert.equal(fakeEscrowControl.sent.filter((s) => s.op === 'void').length, 0)
  const r = await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon)
  assert.ok(!('error' in r) && r.state === 'declined')
})

test('6a(d): a capture lands and the booking loses its intent; the owner refund is refused and the booking ends released', db, async () => {
  const t = clockNow()
  const b = await flaggedBooking(t)
  const at4 = new Date(t.getTime() + 4 * D)
  fakeEscrowControl.slowNext('capture')
  assert.deepEqual(await act(b.code, OWNER, 'release', {}, at4), CONFIRMING)
  const row = await waiting(b.code)
  assert.equal(row.intent?.to, 'released')
  fakeEscrowControl.mine(row.hashes[0])
  assert.equal((await resolveOperatorTx(row.nonce, at4)).status, 'landed') // the outbox alone saw it land
  await sql`update bookings set pending_tx = null, pending_nonce = null where id = ${b.id}` // the booking's intent is lost

  // The chain can't be read: nothing moves, the refund waits.
  fakeEscrowControl.failNext('state', new EscrowError('unknown', 'state read failed'), 2)
  assert.deepEqual(await act(b.code, OWNER, 'refund', {}, at4), CONFIRMING)
  assert.equal((await getBooking(b.code))!.state, 'flagged')

  const r = await act(b.code, OWNER, 'refund', {}, at4)
  assert.deepEqual(r, { error: 'This booking was already paid out.' })
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'released')
  assert.equal(end.captureTx, row.hashes[0])
  assert.ok(end.releasedAt)
  assert.equal(ops('void'), 0)
  assert.equal(ops('capture'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 594_000000n })
  assert.ok((await events(b.id)).some((e) => e.kind === 'release' && e.data.reconciledNonce === row.nonce))
})

test('6a(d): a void that landed for a decline whose intent was lost completes the decline before an accept', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  fakeEscrowControl.slowNext('void')
  assert.deepEqual(await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon), CONFIRMING)
  const row = await waiting(b.code)
  fakeEscrowControl.mine(row.hashes[0])
  await resolveOperatorTx(row.nonce, soon)
  await sql`update bookings set pending_tx = null, pending_nonce = null where id = ${b.id}`
  assert.ok('error' in (await act(b.code, CREATOR, 'accept', {}, soon)))
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'declined')
  assert.equal(end.declineReason, 'Busy')
  assert.equal(end.voidTx, row.hashes[0])
  assert.equal(end.acceptedAt, null)
})

// ---- Task 6a fix round 1 ----

test('6a r1: a busy outbox lock during a clock or a retry re-run is not a failure: no attempt counted, no effect_failed', db, async () => {
  const t = clockNow()
  const hold = await sql.reserve()
  const busy = async (f: () => Promise<unknown>) => {
    await hold`select pg_advisory_lock(hashtext('kit.operator_txs'))`
    try {
      await f()
    } finally {
      await hold`select pg_advisory_unlock_all()`
    }
  }
  try {
    // A clock: the expiry void can't get the outbox lock.
    const b = await fundedBooking(t)
    const lapsed = new Date(t.getTime() + 48 * H + 1000)
    await busy(() => settle(b.code, lapsed))
    let s = (await getBooking(b.code))!
    assert.equal(s.state, 'funded')
    assert.equal(s.pendingTx, null)
    assert.ok(!(await events(b.id)).some((e) => e.kind === 'effect_failed'))
    assert.equal((await settle(b.code, lapsed)).state, 'expired') // the next read goes through

    // A retry re-run: a queued remainder void keeps its count.
    const b2 = await secondBooking(t)
    await act(b2.code, CREATOR2, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: 45000 }, new Date(t.getTime() + H))
    await act(b2.code, FOUNDER2, 'approve_change', {}, new Date(t.getTime() + 2 * H))
    await act(b2.code, CREATOR2, 'accept', {}, new Date(t.getTime() + 3 * H))
    await act(b2.code, CREATOR2, 'live', { liveUrl: 'https://x.com/ana/status/77', postId: '77' }, new Date(t.getTime() + 2 * D))
    const due = new Date(t.getTime() + 4 * D + H)
    fakeEscrowControl.failNext('void', new TypeError('rpc down'), 1)
    assert.equal((await settle(b2.code, due)).pendingTx?.attempts, 1)
    const failed = (await events(b2.id)).filter((e) => e.kind === 'effect_failed').length
    await busy(() => settle(b2.code, due))
    s = (await getBooking(b2.code))!
    assert.equal(s.pendingTx?.attempts, 1)
    assert.equal((await events(b2.id)).filter((e) => e.kind === 'effect_failed').length, failed)
    assert.equal((await settle(b2.code, due)).pendingTx, null) // the next read voids the rest
  } finally {
    hold.release()
  }
})

import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { buildPaymentInfo } from '../chain/payment-info'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getEscrow } from '../chain/escrow'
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

const ops = (op: string) => fakeEscrowControl.calls.filter((c) => c.op === op).length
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
  // An earlier attempt landed on chain but its commit was lost.
  await getEscrow().capture(b.paymentInfo!, 594_000000n, 54_000000n)
  assert.equal(ops('capture'), 1)
  const s = await settle(b.code, new Date(t.getTime() + 4 * D + H))
  assert.equal(s.state, 'released')
  assert.ok(s.releasedAt)
  assert.equal(ops('capture'), 1)
  const ev = (await events(b.id)).at(-1)!
  assert.equal(ev.data.to, 'released')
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
  await getEscrow().authorize(b.paymentInfo!, '0x1234') // an earlier attempt landed, our call never heard back
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r) && r.state === 'funded')
  assert.equal(r.authTx, null) // never a hash we did not get from our own call
  assert.equal(ops('authorize'), 1)
})

test('authorizeAndFund: a timed-out authorize waits for its receipt, then funds with that hash', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  fakeEscrowControl.timeoutNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), { error: 'A payment is still confirming. Try again in a moment.' })
  const hash = (await getBooking(b.code))!.pendingTx!.hash!
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), { error: 'A payment is still confirming. Try again in a moment.' })
  fakeEscrowControl.land(hash)
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r) && r.state === 'funded')
  assert.equal(r.authTx, hash)
  assert.equal(r.pendingTx, null)
  assert.equal(ops('authorize'), 1)
})

test('abandoned voids an authorization that was collected but never funded (no stranded money)', db, async () => {
  const t = clockNow()
  const b = await pendingBooking(t)
  await getEscrow().authorize(b.paymentInfo!, '0x1234')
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
  await getEscrow().capture(b.paymentInfo!, 594_000000n, 54_000000n)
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
  fakeEscrowControl.timeoutNext('capture')
  const at4 = new Date(t.getTime() + 4 * D)
  assert.deepEqual(await act(b.code, OWNER, 'release', {}, at4), { error: 'A payment is still confirming. Try again in a moment.' })
  const mid = (await getBooking(b.code))!
  assert.equal(mid.state, 'flagged')
  assert.equal(mid.pendingTx?.op, 'capture')
  assert.ok('error' in (await act(b.code, OWNER, 'refund', {}, at4))) // still confirming: nothing moves
  assert.equal(ops('void'), 0)
  fakeEscrowControl.land(mid.pendingTx!.hash!)
  const r = await act(b.code, OWNER, 'refund', {}, at4)
  assert.ok('error' in r)
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'released')
  assert.equal(end.captureTx, mid.pendingTx!.hash!)
  assert.equal(end.pendingTx, null)
  assert.equal(ops('capture'), 1)
  assert.equal(ops('void'), 0)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 594_000000n })
})

test('a decline void times out, the creator tries to accept, and the booking ends declined once the receipt lands', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  fakeEscrowControl.timeoutNext('void')
  assert.deepEqual(await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon), { error: 'A payment is still confirming. Try again in a moment.' })
  assert.ok('error' in (await act(b.code, CREATOR, 'accept', {}, soon)))
  const mid = (await getBooking(b.code))!
  assert.equal(mid.state, 'funded')
  fakeEscrowControl.land(mid.pendingTx!.hash!)
  assert.ok('error' in (await act(b.code, CREATOR, 'accept', {}, soon))) // resolves to declined first
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'declined')
  assert.equal(end.declineReason, 'Busy')
  assert.equal(end.voidTx, mid.pendingTx!.hash!)
  assert.equal(end.acceptedAt, null)
  assert.equal(ops('void'), 1)
})

test('a timed-out write that reverts is cleared and the booking may move again', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  fakeEscrowControl.timeoutNext('void')
  await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon)
  fakeEscrowControl.revert((await getBooking(b.code))!.pendingTx!.hash!)
  const r = await act(b.code, CREATOR, 'accept', {}, soon)
  assert.ok(!('error' in r) && r.state === 'accepted')
  assert.equal(r.pendingTx, null)
  assert.ok((await events(b.id)).some((e) => e.kind === 'tx_reverted'))
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 594_000000n)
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
  await getEscrow().capture(b.paymentInfo!, 100_000000n, 10_000000n) // partial capture behind our back
  const r = await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, new Date(t.getTime() + H))
  assert.deepEqual(r, { error: 'This booking was already paid out.' })
  assert.equal((await getBooking(b.code))?.state, 'funded')
  assert.equal(ops('void'), 0)
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed')[0].data.code, 'already_captured')
})

test('a void with no receipt for 30 minutes is replaced in the same nonce slot, never re-sent with a new one', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  fakeEscrowControl.timeoutNext('void')
  await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon)
  const mid = (await getBooking(b.code))!
  assert.equal(mid.pendingTxAt?.getTime(), soon.getTime())
  assert.equal(typeof mid.pendingNonce, 'number')
  assert.equal((await settle(b.code, new Date(soon.getTime() + 29 * 60_000))).state, 'funded') // still waiting
  const s = await settle(b.code, new Date(soon.getTime() + 31 * 60_000))
  assert.equal(s.state, 'funded') // replaced, not moved
  assert.equal(s.pendingNonce, mid.pendingNonce)
  assert.deepEqual(s.pendingTx?.replaced, [mid.pendingTx!.hash])
  const voids = fakeEscrowControl.calls.filter((c) => c.op === 'void')
  assert.equal(voids.length, 2)
  assert.equal(voids[1].nonce, mid.pendingNonce) // same slot
  assert.equal(voids[1].replaces, mid.pendingTx!.hash)
  fakeEscrowControl.mine(s.pendingTx!.hash!)
  const end = await settle(b.code, new Date(soon.getTime() + 32 * 60_000))
  assert.equal(end.state, 'declined')
  assert.equal(end.voidTx, s.pendingTx!.hash)
  assert.ok((await events(b.id)).some((e) => e.kind === 'tx_replaced'))
})

test('a landed write whose re-run fails keeps its hash on the row and its intent for the next read', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/8', postId: '8' }, new Date(t.getTime() + 2 * D))
  const due = new Date(t.getTime() + 4 * D + H)
  fakeEscrowControl.timeoutNext('capture')
  assert.equal((await settle(b.code, due)).state, 'live')
  const hash = (await getBooking(b.code))!.pendingTx!.hash!
  fakeEscrowControl.land(hash)
  fakeEscrowControl.failNext('state', new TypeError('rpc down'))
  const s1 = await settle(b.code, due)
  assert.equal(s1.state, 'live')
  assert.equal(s1.captureTx, hash) // kept even though the re-run failed
  assert.equal(s1.pendingTx?.hash, null)
  assert.equal(s1.pendingTx?.to, 'released')
  const s2 = await settle(b.code, due)
  assert.equal(s2.state, 'released')
  assert.equal(s2.captureTx, hash)
  assert.equal(s2.pendingTx, null)
  assert.equal(ops('capture'), 1)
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

// ---- fix round 3 ----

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

for (const which of ['original', 'replacement'] as const) {
  test(`slow $220 capture, replaced in the same slot after 30 min; the ${which} is mined: exactly $220 captured`, db, async () => {
    const t = clockNow()
    const { b, due } = await lowered220(t)
    fakeEscrowControl.slowNext('capture')
    assert.equal((await settle(b.code, due)).state, 'live')
    const first = (await getBooking(b.code))!
    const h1 = first.pendingTx!.hash!
    assert.equal((await fakeEscrowControl.escrow.operatorNonce()).latest, first.pendingNonce) // not advanced
    const later = new Date(due.getTime() + 31 * 60_000)
    assert.equal((await settle(b.code, later)).state, 'live')
    const second = (await getBooking(b.code))!
    const h2 = second.pendingTx!.hash!
    assert.notEqual(h2, h1)
    assert.equal(second.pendingNonce, first.pendingNonce)
    const captures = fakeEscrowControl.calls.filter((c) => c.op === 'capture')
    assert.equal(captures.length, 2)
    assert.deepEqual(captures.map((c) => c.nonce), [first.pendingNonce, first.pendingNonce])
    assert.deepEqual(captures[1].args, [220_000000n, 20_000000n])

    const mined = which === 'original' ? h1 : h2
    fakeEscrowControl.mine(mined)
    assert.throws(() => fakeEscrowControl.mine(which === 'original' ? h2 : h1), /no pending tx/) // the other is cancelled
    const s = await settle(b.code, new Date(later.getTime() + 60_000))
    assert.equal(s.state, 'released')
    assert.equal(s.captureTx, mined)
    assert.equal(s.pendingTx, null)
    assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 220_000000n })
    assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'capture').length, 2) // no third capture
  })
}

test('the nonce was used by another tx and our receipt is null: dropped, then the re-run captures once', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, due)
  const first = (await getBooking(b.code))!
  fakeEscrowControl.drop(first.pendingTx!.hash!)
  fakeEscrowControl.useNonce(first.pendingNonce!)
  assert.equal((await settle(b.code, new Date(due.getTime() + 20 * 60_000))).state, 'live') // under 30 min: wait
  const s = await settle(b.code, new Date(due.getTime() + 31 * 60_000))
  assert.equal(s.state, 'released')
  assert.notEqual(s.captureTx, first.pendingTx!.hash)
  const dropped = (await events(b.id)).find((e) => e.kind === 'tx_dropped')!
  assert.deepEqual(dropped.data.hashes, [first.pendingTx!.hash])
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 220_000000n })
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'capture').length, 2) // the dropped one and one re-run
})

test('a capture never runs when something was already captured, even less than the total', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  await getEscrow().capture(b.paymentInfo!, 100_000000n, 10_000000n) // partial, behind our back
  const s = await settle(b.code, due)
  assert.equal(s.state, 'released')
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'capture').length, 1) // only the manual one
  assert.equal((await getEscrow().state(b.paymentInfo!)).refundable, 100_000000n)
  assert.equal((await events(b.id)).at(-1)!.data.capturedOnChain, '100000000')
})

test('a definite failure on a re-run clears the intent: clocks run (escrow_expired) and nothing says confirming', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/10', postId: '10' }, new Date(t.getTime() + 2 * D))
  const due = new Date(t.getTime() + 4 * D + H)
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, due)
  const first = (await getBooking(b.code))!
  fakeEscrowControl.drop(first.pendingTx!.hash!)
  fakeEscrowControl.useNonce(first.pendingNonce!)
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

test('a definite failure lets the owner act: a dropped release capture refused on re-run, then the refund goes through', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/11', postId: '11' }, new Date(t.getTime() + 2 * D))
  await act(b.code, FOUNDER, 'flag', { note: 'No label' }, new Date(t.getTime() + 3 * D))
  const at4 = new Date(t.getTime() + 4 * D)
  fakeEscrowControl.slowNext('capture')
  assert.deepEqual(await act(b.code, OWNER, 'release', {}, at4), { error: 'A payment is still confirming. Try again in a moment.' })
  const first = (await getBooking(b.code))!
  fakeEscrowControl.drop(first.pendingTx!.hash!)
  fakeEscrowControl.useNonce(first.pendingNonce!)
  fakeEscrowControl.failNext('capture') // the re-run is refused (definite: reverted)
  const r = await act(b.code, OWNER, 'refund', {}, new Date(at4.getTime() + 31 * 60_000))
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
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 6)
  await settle(b.code, due)
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 6) // no more tries
})

test('a hash-less retry on an unreleased booking answers "didn\'t go through", not "confirming"', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const soon = new Date(t.getTime() + H)
  fakeEscrowControl.slowNext('void')
  await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon)
  const first = (await getBooking(b.code))!
  fakeEscrowControl.drop(first.pendingTx!.hash!)
  fakeEscrowControl.useNonce(first.pendingNonce!)
  fakeEscrowControl.failNext('state', new TypeError('rpc down'), 2) // the dropped re-run (in settle) and the retry in act both fail
  const r = await act(b.code, CREATOR, 'accept', {}, new Date(soon.getTime() + 31 * 60_000))
  assert.deepEqual(r, { error: "The payment didn't go through. Try again in a minute." })
  const mid = (await getBooking(b.code))!
  assert.equal(mid.pendingTx?.hash, null)
  assert.equal(mid.state, 'funded')
  const s = await settle(b.code, new Date(soon.getTime() + 33 * 60_000))
  assert.equal(s.state, 'declined')
})

import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { buildPaymentInfo } from '../chain/payment-info'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getEscrow } from '../chain/escrow'
import { act, getBooking, insertBooking, settle } from './store'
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
const savedOwners = process.env.KIT_OWNER_X_IDS

async function person(xId: string, handle: string): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values (${xId}, ${handle}, ${handle}, ${handle}) returning id`
  return Number(r.id)
}

/** A Video booking ($540 + $54) authorized in the fake escrow and funded at `t`. */
async function fundedBooking(t: Date = clockNow(), priceCents = 54000): Promise<Booking> {
  const [creatorId, founderId] = [await person('fx-maya', 'maya'), await person('fx-tom', 'tom')]
  const salt = newSalt()
  const b = await insertBooking({ code: newCode(), creatorId, founderId, format: 'video', brief: 'Show the app', link: null, goCode: null, priceCents, salt: salt.toString(), now: t })
  assert.equal(b.state, 'pending')
  const pi = buildPaymentInfo({ payer: PAYER, receiver: CREATOR_WALLET, totalCents: b.totalCents, salt, now: clockNow() })
  const authTx = await getEscrow().authorize(pi, '0x1234')
  const r = await act(b.code, FOUNDER, 'authorized', { paymentInfo: pi, payer: PAYER, authTx }, t)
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

test('two concurrent settles run the void once', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  const late = new Date(t.getTime() + 49 * H)
  const [a, c] = await Promise.all([settle(b.code, late), settle(b.code, late)])
  assert.equal(a.state, 'expired')
  assert.equal(c.state, 'expired')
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

test('capture lands but the remainder void fails: stays live with the capture logged; the retry only voids', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  await act(b.code, CREATOR, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: 45000 }, new Date(t.getTime() + H))
  await act(b.code, FOUNDER, 'approve_change', {}, new Date(t.getTime() + 2 * H))
  await act(b.code, CREATOR, 'accept', {}, new Date(t.getTime() + 3 * H))
  await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/5', postId: '5' }, new Date(t.getTime() + 2 * D))
  const due = new Date(t.getTime() + 4 * D + H)
  fakeEscrowControl.failNext('void')
  assert.equal((await settle(b.code, due)).state, 'live')
  const failed = (await events(b.id)).find((e) => e.kind === 'effect_failed')!
  assert.equal(failed.data.effect, 'capture')
  assert.match(String(failed.data.captureTx), /^0x[0-9a-f]{64}$/)
  const s = await settle(b.code, due)
  assert.equal(s.state, 'released')
  assert.equal(ops('capture'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 495_000000n })
})

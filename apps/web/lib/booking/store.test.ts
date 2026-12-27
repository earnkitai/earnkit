import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, operatorSql, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getEscrow, EscrowError } from '../chain/escrow'
import { getOperatorTx, resolveOperatorTx, type OperatorTx } from '../chain/outbox'
import { act, authorizeAndFund, getBooking, insertRequest, settle } from './store'
import { newCode, newSalt } from './code'
import type { Booking } from './machine'
import { seedAccept, seedPayment, seedRequest } from './test-seed'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const D = 24 * H
const M = 60_000
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const CREATOR_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const CREATOR = { xUserId: 'fx-maya' }
const FOUNDER = { xUserId: 'fx-tom' }
const OWNER = { xUserId: 'fx-owner' }
const OTHER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
const savedOwners = process.env.KIT_OWNER_X_IDS
const PRESENT = { seen: { post: 'present' as const } }

async function person(xId: string, handle: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, payout_address) values (${xId}, ${handle}, ${handle}, ${handle}, ${payout}) returning id`
  return Number(r.id)
}

async function maybePerson(xId: string, handle: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`select id from creators where x_user_id = ${xId}`
  return r ? Number(r.id) : person(xId, handle, payout)
}

/** Tom's Video request to Maya ($540 offer) at `t`. */
async function requestBooking(t: Date): Promise<Booking> {
  const [creatorId, founderId] = [await maybePerson('fx-maya', 'maya', CREATOR_WALLET), await maybePerson('fx-tom', 'tom')]
  const b = await seedRequest({ creatorId, founderId, now: t })
  assert.equal(b.state, 'requested')
  return b
}

/** Accepted at `t` (due t + 10d), with the PaymentInfo the founder signs built at `t` (Task 5's preparePayment). */
async function acceptedBooking(t: Date = clockNow(), over: { receiver?: `0x${string}` } = {}): Promise<Booking> {
  const r = await requestBooking(t)
  await seedAccept(r.code, CREATOR.xUserId, CREATOR_WALLET, t)
  return seedPayment(r.code, t, { payer: PAYER, receiver: over.receiver })
}

/** Funded through the only path: authorizeAndFund. Due t + 10d. */
async function fundedBooking(t: Date = clockNow()): Promise<Booking> {
  const b = await acceptedBooking(t)
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  assert.equal(r.state, 'funded')
  return r
}

/** Funded, then live at t + 2d (payout at t + 3d). */
async function liveBooking(t: Date, post: string, who = CREATOR, b0?: Booking): Promise<Booking> {
  const b = b0 ?? (await fundedBooking(t))
  const l = await act(b.code, who, 'live', { liveUrl: `https://x.com/maya/status/${post}`, postId: post }, new Date(t.getTime() + 2 * D))
  assert.ok(!('error' in l), 'error' in l ? l.error : '')
  assert.equal(l.state, 'live')
  return l
}
/** After the payout time of a liveBooking. */
const payoutAt = (t: Date) => new Date(t.getTime() + 3 * D + H)

/** Live and flagged at t + 2d + 1h: the owner decides. */
async function flaggedBooking(t: Date, post = '61'): Promise<Booking> {
  const b = await liveBooking(t, post)
  const f = await act(b.code, FOUNDER, 'flag', { flagReason: 'missing_must_have', note: 'No label' }, new Date(t.getTime() + 2 * D + H))
  assert.ok(!('error' in f), 'error' in f ? f.error : '')
  assert.equal(f.state, 'flagged')
  return f
}

/**
 * A live $594 booking whose agreed total is now $220 (price $200 + fee $20), so a payout captures $220 and
 * voids the rest. v7.2 never lowers a held price (the counter is before money); this re-seeds the v7.1
 * remainder-void cases straight in the row so the void_rest path stays covered.
 */
async function lowered220(t: Date, post = '9') {
  const b = await liveBooking(t, post)
  await sql`update bookings set price_cents = 20000, fee_cents = 2000, total_cents = 22000 where id = ${b.id}`
  return { b: (await getBooking(b.code))!, due: payoutAt(t) }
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
const STILL_CONFIRMING = { error: 'Still confirming your payment.' }
const NEEDS_CHECK = { error: 'This payment is waiting on a manual check. Nothing can change until then.' }
const PAID_OUT = { error: 'This booking was already paid out.' }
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

// ---- v7.2: requests ----

test('insertRequest writes requested, reply_by, a created event, no payment_info', db, async () => {
  const [creatorId, founderId] = [await person('fx-maya', 'maya', CREATOR_WALLET), await person('fx-tom', 'tom')]
  const t = clockNow()
  const preferredAt = new Date(t.getTime() + 9 * D)
  const b = await insertRequest({ code: newCode(), creatorId, founderId, format: 'post', brief: 'Show it', priceCents: 18000, preferredAt, link: 'https://draftbase.app', mustTag: '@draftbase', now: t })
  assert.equal(b.state, 'requested')
  assert.equal(b.replyBy?.getTime(), t.getTime() + 72 * H)
  assert.equal(b.preferredAt?.getTime(), preferredAt.getTime())
  assert.equal(b.link, 'https://draftbase.app')
  assert.equal(b.mustTag, '@draftbase')
  assert.equal(b.priceCents, 18000)
  assert.equal(b.feeCents, 1800)
  assert.equal(b.totalCents, 19800)
  assert.equal(b.paymentInfo, null)
  assert.equal(b.salt, null)
  assert.equal(b.payer, null)
  assert.equal(b.dueAt, null)
  const [raw] = await sql`select payment_info, salt from bookings where id = ${b.id}`
  assert.equal(raw.payment_info, null)
  assert.deepEqual(await events(b.id), [{ kind: 'created', data: { to: 'requested' } }])
})

test('insertRequest unclaimed: reply_by +7d, unclaimed stored, no notice to a placeholder creator', db, async () => {
  const [creatorId, founderId] = [await person('fx-maya', 'maya'), await person('fx-tom', 'tom')]
  await sql`update creators set placeholder = true where id = ${creatorId}`
  const t = clockNow()
  const b = await insertRequest({ code: newCode(), creatorId, founderId, format: 'post', brief: 'Show it', priceCents: 15000, preferredAt: new Date(t.getTime() + 9 * D), link: null, mustTag: null, now: t, unclaimed: true })
  assert.equal(b.unclaimed, true)
  assert.equal(b.replyBy?.getTime(), t.getTime() + 7 * D)
  const [raw] = await sql`select unclaimed from bookings where id = ${b.id}`
  assert.equal(raw.unclaimed, true)
  assert.equal((await sql`select 1 from notifications where booking_code = ${b.code}`).length, 0)
  const plain = await seedRequest({ creatorId, founderId, now: t })
  assert.equal(plain.unclaimed, false)
})

test('a request with no answer expires at 72h with no escrow call', db, async () => {
  const t = clockNow()
  const b = await requestBooking(t)
  assert.equal((await settle(b.code, new Date(t.getTime() + 72 * H - 1000))).state, 'requested')
  const s = await settle(b.code, new Date(t.getTime() + 72 * H + 1000))
  assert.equal(s.state, 'expired')
  assert.ok(s.closedAt)
  assert.equal(fakeEscrowControl.calls.length, 0)
})

test('counter, take and refuse through act; roles follow the new ROLE map', db, async () => {
  const t = clockNow()
  const b = await requestBooking(t)
  const soon = new Date(t.getTime() + H)
  assert.deepEqual(await act(b.code, FOUNDER, 'counter', { priceCents: 60000, receiver: CREATOR_WALLET }, soon), { error: "You can't do that on this booking." })
  const c = await act(b.code, CREATOR, 'counter', { priceCents: 60000, dueAt: new Date(t.getTime() + 12 * D), receiver: CREATOR_WALLET, note: 'Longer cut' }, soon)
  assert.ok(!('error' in c) && c.state === 'countered')
  assert.equal(c.counter?.priceCents, 60000)
  assert.equal(c.receiver, CREATOR_WALLET)
  assert.deepEqual(await act(b.code, CREATOR, 'take_counter', {}, soon), { error: "You can't do that on this booking." })
  const tk = await act(b.code, FOUNDER, 'take_counter', {}, new Date(t.getTime() + 2 * H))
  assert.ok(!('error' in tk) && tk.state === 'accepted')
  assert.equal(tk.priceCents, 60000)
  assert.equal(tk.totalCents, 66000)
  assert.equal(tk.dueAt?.getTime(), t.getTime() + 12 * D)
  assert.equal(tk.replyBy?.getTime(), t.getTime() + 2 * H + 48 * H)
  assert.equal(tk.counter?.answer, 'taken')

  const b2 = await requestBooking(t)
  await act(b2.code, CREATOR, 'counter', { dueAt: new Date(t.getTime() + 12 * D), receiver: CREATOR_WALLET }, soon)
  const no = await act(b2.code, FOUNDER, 'refuse_counter', {}, new Date(t.getTime() + 2 * H))
  assert.ok(!('error' in no) && no.state === 'cancelled' && no.counter?.answer === 'refused')
  assert.equal(fakeEscrowControl.calls.length, 0)
})

test('settle on a lapsed accepted row with nothing collected persists lapsed and calls no escrow write', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  assert.equal((await settle(b.code, new Date(t.getTime() + 48 * H - 1000))).state, 'accepted')
  const s = await settle(b.code, new Date(t.getTime() + 48 * H))
  assert.equal(s.state, 'lapsed')
  assert.ok(s.closedAt)
  assert.equal(ops('void'), 0)
  assert.equal(fakeEscrowControl.sent.length, 0)
  const ev = (await events(b.id)).at(-1)!
  assert.equal(ev.kind, 'clock')
  assert.equal(ev.data.to, 'lapsed')
  assert.equal(ev.data.voidSkipped, true)
})

test('settle on a lapsed accepted row with a collected payment voids it once', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  fakeEscrowControl.force({ op: 'authorize', pi: b.paymentInfo!, signature: '0x1234' }) // authorized, never funded
  const late = new Date(t.getTime() + 48 * H)
  const s = await settle(b.code, late)
  assert.equal(s.state, 'lapsed')
  assert.ok(s.voidTx)
  assert.equal(ops('void'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 0n })
  assert.equal((await settle(b.code, new Date(late.getTime() + H))).state, 'lapsed')
  assert.equal(ops('void'), 1)
})

test('two concurrent settles on the lapsed row move it once', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  fakeEscrowControl.force({ op: 'authorize', pi: b.paymentInfo!, signature: '0x1234' })
  const late = new Date(t.getTime() + 49 * H)
  const [a, c] = await Promise.all([settle(b.code, late), settle(b.code, late)])
  assert.ok([a.state, c.state].includes('lapsed'))
  assert.equal((await getBooking(b.code))?.state, 'lapsed')
  assert.equal(ops('void'), 1)
  assert.equal((await events(b.id)).filter((e) => e.kind === 'clock').length, 1)
})

test("act('accept') by the founder is refused; strangers, wrong events and unknown codes too; decline moves no money", db, async () => {
  const t = clockNow()
  const b = await requestBooking(t)
  const soon = new Date(t.getTime() + H)
  const due = new Date(t.getTime() + 10 * D)
  assert.deepEqual(await act(b.code, FOUNDER, 'accept', { dueAt: due, receiver: CREATOR_WALLET }, soon), { error: "You can't do that on this booking." })
  assert.ok('error' in (await act(b.code, { xUserId: 'fx-stranger' }, 'decline', { reason: 'Busy' }, soon)))
  assert.ok('error' in (await act(b.code, CREATOR, 'release', {}, soon)))
  assert.ok('error' in (await act(b.code, CREATOR, 'withdraw', {}, soon)))
  assert.ok('error' in (await act('zzzzzzzzzz', CREATOR, 'accept', { dueAt: due, receiver: CREATOR_WALLET }, soon)))
  assert.ok('error' in (await act(b.code, CREATOR, 'decline', {}, soon))) // a reason is required
  const d = await act(b.code, CREATOR, 'decline', { reason: 'Busy' }, soon)
  assert.ok(!('error' in d))
  assert.equal(d.state, 'declined')
  assert.equal(d.declineReason, 'Busy')
  assert.equal(fakeEscrowControl.calls.length, 0)
  const last = (await events(b.id)).at(-1)!
  assert.equal(last.kind, 'decline')
  assert.equal(last.data.by, CREATOR.xUserId)
  await assert.rejects(settle('zzzzzzzzzz'), /not found/)
  assert.equal(await getBooking('zzzzzzzzzz'), null)
})

test('withdraw: the founder cancels a request or an unpaid yes; never a funded booking', db, async () => {
  const t = clockNow()
  const r = await requestBooking(t)
  assert.ok('error' in (await act(r.code, CREATOR, 'withdraw', {}, t)))
  const w = await act(r.code, FOUNDER, 'withdraw', {}, new Date(t.getTime() + H))
  assert.ok(!('error' in w) && w.state === 'cancelled')
  const a = await acceptedBooking(t)
  const wa = await act(a.code, FOUNDER, 'withdraw', {}, new Date(t.getTime() + H))
  assert.ok(!('error' in wa) && wa.state === 'cancelled')
  assert.equal(fakeEscrowControl.sent.length, 0) // nothing held, nothing sent
  const f = await fundedBooking(t)
  assert.ok('error' in (await act(f.code, FOUNDER, 'withdraw', {}, new Date(t.getTime() + H))))
  assert.equal((await getBooking(f.code))!.state, 'funded')
})

test('a live booking moves at its payout time only with a re-read: none waits, present captures', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t, '1')
  assert.equal(b.flagBy?.getTime(), t.getTime() + 3 * D)
  assert.equal((await settle(b.code, payoutAt(t))).state, 'live')
  assert.equal(ops('capture'), 0)
  const s = await settle(b.code, payoutAt(t), PRESENT)
  assert.equal(s.state, 'released')
  assert.equal(ops('capture'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 594_000000n })
})

test('a live booking whose post is gone at payout is refunded with a void', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t, '2')
  const s = await settle(b.code, payoutAt(t), { seen: { post: 'gone' } })
  assert.equal(s.state, 'refunded')
  assert.equal(ops('void'), 1)
  assert.equal(ops('capture'), 0)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 0n })
})

test('an unpaid yes never goes live (act live from accepted is refused)', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  const l = await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/3', postId: '3' }, new Date(t.getTime() + H))
  assert.ok('error' in l)
  assert.equal((await getBooking(b.code))!.state, 'accepted')
})

// ---- money: the v7.1 cases, re-seeded through funded and live rows ----

test('authorize: money, salt and payment info round-trip; events are written', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  assert.equal(b.priceCents, 54000)
  assert.equal(b.feeCents, 5400)
  assert.equal(b.totalCents, 59400)
  assert.equal(b.paymentInfo?.maxAmount, 594_000000n)
  assert.equal(b.paymentInfo?.salt.toString(), b.salt)
  assert.equal(b.paymentInfo?.receiver, CREATOR_WALLET)
  assert.equal(b.dueAt?.getTime(), t.getTime() + 10 * D)
  assert.equal(b.replyBy, null)
  const [raw] = await sql`select payment_info from bookings where id = ${b.id}`
  assert.equal(typeof raw.payment_info.maxAmount, 'string')
  assert.deepEqual((await events(b.id)).map((e) => e.kind), ['created', 'accept', 'authorized'])
})

test('settle on a funded booking past due voids once and persists missed', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  assert.equal((await settle(b.code, new Date(t.getTime() + 10 * D - 1000))).state, 'funded')
  assert.equal(ops('void'), 0)
  const s = await settle(b.code, new Date(t.getTime() + 10 * D + 1000))
  assert.equal(s.state, 'missed')
  assert.ok(s.voidTx)
  assert.ok(s.closedAt)
  assert.equal(ops('void'), 1)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
  assert.equal((await settle(b.code, new Date(t.getTime() + 12 * D))).state, 'missed')
  assert.equal(ops('void'), 1)
  const ev = (await events(b.id)).at(-1)!
  assert.equal(ev.kind, 'clock')
  assert.equal(ev.data.from, 'funded')
  assert.equal(ev.data.to, 'missed')
})

test('a failed void leaves the booking funded, records effect_failed, and the next settle retries', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  fakeEscrowControl.failNext('void')
  const late = new Date(t.getTime() + 10 * D + H)
  const s1 = await settle(b.code, late)
  assert.equal(s1.state, 'funded')
  assert.equal(s1.voidTx, null)
  const failed = (await events(b.id)).filter((e) => e.kind === 'effect_failed')
  assert.equal(failed.length, 1)
  assert.equal(failed[0].data.code, 'reverted')
  assert.equal(failed[0].data.effect, 'void')
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 594_000000n)
  const s2 = await settle(b.code, late)
  assert.equal(s2.state, 'missed')
  assert.equal(ops('void'), 2) // the failed try and the retry
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
})

test('payout skips the capture when an earlier capture already landed (no double capture)', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t, '1')
  // An earlier capture landed on chain but the booking never recorded it.
  fakeEscrowControl.force({ op: 'capture', pi: b.paymentInfo!, amount: 594_000000n, fee: 54_000000n })
  const s = await settle(b.code, payoutAt(t), PRESENT)
  assert.equal(s.state, 'released')
  assert.ok(s.releasedAt)
  assert.equal(ops('capture'), 0)
  const ev = (await events(b.id)).at(-1)!
  assert.equal(ev.data.to, 'released')
  assert.equal(ev.data.captureSkipped, true)
})

/** A lagging RPC node: the state reads as before the capture (nothing refundable, everything capturable). */
const staleBeforeCapture = () => fakeEscrowControl.staleReads((s) => ({ ...s, capturable: s.capturable + s.refundable, refundable: 0n }))

/** Live and past its payout time, with the payout capture sent but not mined yet (the booking waits on it). */
async function captureInFlight(t: Date) {
  const b = await liveBooking(t, '1')
  fakeEscrowControl.slowNext('capture')
  const s = await settle(b.code, payoutAt(t), PRESENT)
  assert.equal(s.state, 'live')
  assert.notEqual(s.pendingNonce, null)
  return s
}

test('I3: a capture the booking recorded is never sent again, even when the RPC still reads refundable 0', db, async () => {
  const t = clockNow()
  const b = await captureInFlight(t)
  fakeEscrowControl.mineNext()
  staleBeforeCapture()
  const s = await settle(b.code, new Date(payoutAt(t).getTime() + H), PRESENT)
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
  assert.equal((await resolveOperatorTx(b.pendingNonce!, new Date(payoutAt(t).getTime() + H))).status, 'landed')
  await sql`update bookings set pending_tx = null, pending_nonce = null, capture_tx = null where id = ${b.id}`
  staleBeforeCapture()
  const s = await settle(b.code, new Date(payoutAt(t).getTime() + 2 * H), PRESENT)
  assert.equal(s.state, 'released')
  assert.equal(ops('capture'), 1, 'one capture attempt, never a second')
  assert.equal(minedOk('capture').length, 1)
  const ev = (await events(b.id)).find((e) => e.kind === 'clock' && e.data.to === 'released')!
  assert.equal(ev.data.captureSkipped, true)
})

test('payout captures the total with the fee; anything still held above it is voided', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t, '2')
  const s = await settle(b.code, due, PRESENT)
  assert.equal(s.state, 'released')
  const cap = fakeEscrowControl.calls.find((c) => c.op === 'capture')!
  assert.deepEqual(cap.args, [220_000000n, 20_000000n])
  assert.equal(ops('void'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 220_000000n })
})

test('act: a failed void on an owner refund returns an error and leaves the booking flagged', db, async () => {
  const t = clockNow()
  const b = await flaggedBooking(t)
  fakeEscrowControl.failNext('void')
  const r = await act(b.code, OWNER, 'refund', {}, new Date(t.getTime() + 4 * D))
  assert.ok('error' in r)
  assert.equal((await getBooking(b.code))?.state, 'flagged')
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed').length, 1)
})

test('flag holds the booking; the owner releases or refunds', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t, '3')
  assert.ok('error' in (await act(b.code, FOUNDER, 'flag', { note: 'No label' }, new Date(t.getTime() + 2 * D + H)))) // a reason is required
  const f = await act(b.code, FOUNDER, 'flag', { flagReason: 'wrong_account', note: 'No label' }, new Date(t.getTime() + 2 * D + H))
  assert.ok(!('error' in f) && f.state === 'flagged')
  assert.equal(f.flagReason, 'wrong_account')
  assert.equal((await settle(b.code, new Date(t.getTime() + 30 * D), PRESENT)).state, 'flagged')
  assert.ok('error' in (await act(b.code, FOUNDER, 'refund', {}, new Date(t.getTime() + 4 * D))))
  const r = await act(b.code, OWNER, 'refund', {}, new Date(t.getTime() + 4 * D))
  assert.ok(!('error' in r) && r.state === 'refunded')
  assert.equal(ops('void'), 1)
  assert.equal(ops('capture'), 0)
})

test('a payout due past the authorization expiry never captures: escrow_expired once, left for the owner', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t, '4')
  const late = new Date(b.paymentInfo!.authorizationExpiry * 1000 + H)
  assert.equal((await settle(b.code, late, PRESENT)).state, 'live')
  assert.equal((await settle(b.code, late, PRESENT)).state, 'live')
  assert.equal(ops('capture'), 0)
  assert.equal((await events(b.id)).filter((e) => e.kind === 'escrow_expired').length, 1)
})

test('capture lands but the remainder void fails: released at once (money is out), the remainder void is retried', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t, '5')
  fakeEscrowControl.failNext('void')
  const s1 = await settle(b.code, due, PRESENT)
  assert.equal(s1.state, 'released')
  assert.match(String(s1.captureTx), /^0x[0-9a-f]{64}$/)
  assert.equal(s1.pendingTx?.effect, 'void_rest')
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed').length, 1)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 374_000000n)
  const s2 = await settle(b.code, due)
  assert.equal(s2.state, 'released')
  assert.equal(s2.pendingTx, null)
  assert.ok(s2.voidTx)
  assert.equal(ops('capture'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 220_000000n })
})

// ---- authorizeAndFund ----

test('authorizeAndFund: authorizes once, checks the chain, stores our own hash; a double submit returns the funded booking', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r))
  assert.equal(r.state, 'funded')
  assert.equal(ops('authorize'), 1)
  assert.equal(await getEscrow().receipt(r.authTx!), 'success')
  assert.deepEqual(await getEscrow().state(r.paymentInfo!), { collected: true, capturable: 594_000000n, refundable: 0n })
  const again = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in again) && again.state === 'funded')
  assert.equal(ops('authorize'), 1)
  assert.deepEqual((await events(b.id)).map((e) => e.kind), ['created', 'accept', 'authorized'])
})

test('authorizeAndFund refuses a payment that differs from the server rebuild, the wrong founder or payer; act cannot fund', db, async () => {
  const t = clockNow()
  const wrongReceiver = await acceptedBooking(t, { receiver: OTHER })
  assert.deepEqual(await authorizeAndFund(wrongReceiver.code, FOUNDER.xUserId, '0x1234', PAYER, t), { error: "The payment doesn't match this booking." })
  await resetKitForTests()
  const b = await acceptedBooking(t)
  assert.ok('error' in (await authorizeAndFund(b.code, CREATOR.xUserId, '0x1234', PAYER, t)))
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', OTHER, t), { error: "The payment doesn't match this booking." })
  assert.ok('error' in (await act(b.code, FOUNDER, 'authorized', {}, t)))
  // A stored payment tampered with (fee bps above 10%) is refused too.
  await sql`update bookings set payment_info = jsonb_set(payment_info, '{maxFeeBps}', '2000') where id = ${b.id}`
  assert.ok('error' in (await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)))
  assert.equal(ops('authorize'), 0)
  assert.equal((await getBooking(b.code))?.state, 'accepted')
})

test('authorizeAndFund: the receiver is the one fixed at the yes, never the current payout wallet', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  await sql`update creators set payout_address = ${OTHER} where x_user_id = ${CREATOR.xUserId}`
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r) && r.state === 'funded')
  assert.equal(r.paymentInfo?.receiver, CREATOR_WALLET)
})

test('authorizeAndFund refuses a requested row and an unpaid row that lapsed', db, async () => {
  const t = clockNow()
  const r = await requestBooking(t)
  assert.deepEqual(await authorizeAndFund(r.code, FOUNDER.xUserId, '0x1234', PAYER, t), { error: "This booking can't take a payment now." })
  const b = await acceptedBooking(t)
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, new Date(t.getTime() + 48 * H)), {
    error: 'The time to pay ran out. Send a new request.',
  })
  assert.equal(ops('authorize'), 0)
})

test('authorizeAndFund retry: already collected on chain goes straight to verify and fund', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  fakeEscrowControl.force({ op: 'authorize', pi: b.paymentInfo!, signature: '0x1234' }) // already collected on chain
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r) && r.state === 'funded')
  assert.equal(r.authTx, null) // never a hash we did not get from our own call
  assert.equal(ops('authorize'), 0)
})

test('authorizeAndFund: a timed-out authorize waits for its receipt, then funds with that hash', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), STILL_CONFIRMING)
  const hash = (await waiting(b.code)).hashes[0]
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), STILL_CONFIRMING)
  fakeEscrowControl.mine(hash)
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r) && r.state === 'funded')
  assert.equal(r.authTx, hash)
  assert.equal(r.pendingTx, null)
  assert.equal(ops('authorize'), 1)
})

test('M1: an authorize that lands after the wait funds the booking on the next settle (no founder retry needed)', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), STILL_CONFIRMING)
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
  const b = await acceptedBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), STILL_CONFIRMING)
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
  const b = await acceptedBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), STILL_CONFIRMING)
  fakeEscrowControl.mine((await waiting(b.code)).hashes[0])
  fakeEscrowControl.staleReads((s) => ({ ...s, capturable: s.capturable - 1n }))
  const s = await settle(b.code, new Date(t.getTime() + 5 * M))
  assert.equal(s.state, 'accepted')
})

test('an authorize in flight at the pay deadline holds the lapse clock; once it lands nothing stays stuck in escrow', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), STILL_CONFIRMING)
  const late = new Date(t.getTime() + 49 * H)
  assert.equal((await settle(b.code, late)).state, 'accepted') // waits on the tx, never lapses under it
  fakeEscrowControl.mine((await waiting(b.code)).hashes[0])
  const s = await settle(b.code, late)
  // I1: sent before reply_by, so it funds even though it landed after (the outbox's sent time decides).
  assert.equal(s.state, 'funded')
  assert.equal(s.fundedAt?.getTime(), late.getTime())
  assert.equal(ops('void'), 0)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 594_000000n)
})

test('I1: a landed authorize uses its first sent time (kept in the outbox intent), not a later replacement time', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), STILL_CONFIRMING)
  const row = await waiting(b.code)
  assert.equal((row.intent!.data as { sentAt?: string }).sentAt, t.toISOString())
  // A replacement after reply_by moves sent_at; the first send still counts.
  await operatorSql`update operator_txs set sent_at = ${new Date(t.getTime() + 49 * H)} where nonce = ${row.nonce} and chain_id = 84532`
  fakeEscrowControl.mine(row.hashes[0])
  assert.equal((await settle(b.code, new Date(t.getTime() + 50 * H))).state, 'funded')
})

test('I1: an authorize first sent at or after reply_by never funds; the lapse voids it', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await authorizeAndFund(b.code, FOUNDER.xUserId, '0x1234', PAYER, t), STILL_CONFIRMING)
  const row = await waiting(b.code)
  // As if it had been sent at the deadline (I2 refuses that now; older rows may still say so).
  const atDeadline = new Date(t.getTime() + 48 * H).toISOString()
  await operatorSql`update operator_txs set intent = jsonb_set(intent, '{data,sentAt}', to_jsonb(${atDeadline}::text)) where nonce = ${row.nonce} and chain_id = 84532`
  fakeEscrowControl.mine(row.hashes[0])
  const s = await settle(b.code, new Date(t.getTime() + 50 * H))
  assert.equal(s.state, 'lapsed')
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
})

test('authorizeAndFund rejects expiries outside policy', db, async () => {
  const t = clockNow()
  const b = await acceptedBooking(t)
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
  await tamper({ refundExpiry: pi.preApprovalExpiry + 11 * 86400, authorizationExpiry: pi.preApprovalExpiry + 11 * 86400 }) // shorter than due + 49h
  assert.deepEqual(await fund(), MISMATCH)
  await tamper({ refundExpiry: pi.refundExpiry, authorizationExpiry: pi.authorizationExpiry })
  const ok = await fund()
  assert.ok(!('error' in ok) && ok.state === 'funded')
  assert.equal(ops('authorize'), 1)
})

// ---- failures and the outbox ----

test('a void that finds the money already captured is already_captured: the booking does not move', db, async () => {
  const t = clockNow()
  const b = await fundedBooking(t)
  fakeEscrowControl.force({ op: 'capture', pi: b.paymentInfo!, amount: 594_000000n, fee: 54_000000n })
  const s = await settle(b.code, new Date(t.getTime() + 11 * D)) // past due: missed + void
  assert.equal(s.state, 'funded')
  const f = (await events(b.id)).filter((e) => e.kind === 'effect_failed')
  assert.equal(f.length, 1)
  assert.equal(f[0].data.code, 'already_captured')
  assert.equal(ops('void'), 0)
})

test('release times out, the capture lands, then a refund never persists refunded: the release completes', db, async () => {
  const t = clockNow()
  const b = await flaggedBooking(t, '6')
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

test('a refund void times out, the owner tries to release, and the booking ends refunded once the receipt lands', db, async () => {
  const t = clockNow()
  const b = await flaggedBooking(t)
  const at4 = new Date(t.getTime() + 4 * D)
  fakeEscrowControl.slowNext('void')
  assert.deepEqual(await act(b.code, OWNER, 'refund', {}, at4), CONFIRMING)
  assert.deepEqual(await act(b.code, OWNER, 'release', {}, at4), CONFIRMING)
  assert.equal((await getBooking(b.code))!.state, 'flagged')
  const h = (await waiting(b.code)).hashes[0]
  fakeEscrowControl.mine(h)
  assert.ok('error' in (await act(b.code, OWNER, 'release', {}, at4))) // resolves to refunded first
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'refunded')
  assert.equal(end.voidTx, h)
  assert.equal(end.releasedAt, null)
  assert.equal(ops('void'), 1)
  assert.equal(ops('capture'), 0)
})

test('a pending write that reverts is re-run from chain state: the refund completes, the release is refused', db, async () => {
  const t = clockNow()
  const b = await flaggedBooking(t)
  const at4 = new Date(t.getTime() + 4 * D)
  fakeEscrowControl.slowNext('void')
  await act(b.code, OWNER, 'refund', {}, at4)
  fakeEscrowControl.revert((await waiting(b.code)).hashes[0])
  const r = await act(b.code, OWNER, 'release', {}, at4)
  assert.ok('error' in r)
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'refunded')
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
    const s = await settle(b.code, new Date(t.getTime() + 11 * D))
    assert.equal(s.state, 'funded') // unchanged, not blocked
    assert.ok(Date.now() - t0 < 1000)
    const a = await act(b.code, CREATOR, 'live', { liveUrl: 'https://x.com/maya/status/20', postId: '20' }, new Date(t.getTime() + H))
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
  const late = new Date(t.getTime() + 10 * D + H)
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
  assert.equal((await settle(b.code, new Date(t.getTime() + 10 * D + H))).state, 'funded')
  const f = (await events(b.id)).find((e) => e.kind === 'effect_failed')!
  assert.equal(f.data.code, 'unknown')
  assert.equal(f.data.errorClass, 'TypeError')
  assert.equal('message' in f.data, false)
  assert.ok(!JSON.stringify(f.data).includes('SECRETKEY'))
})

test('a creator cannot book themselves (db check)', db, async () => {
  const id = await person('fx-solo', 'solo')
  await assert.rejects(
    insertRequest({ code: newCode(), creatorId: id, founderId: id, format: 'post', brief: 'x', priceCents: 2000, preferredAt: new Date(Date.now() + 10 * D), link: null, mustTag: null }),
    /check/,
  )
})

test('reviewer case: a lower total, flagged, release with a failed void, then refund: stays released, refund refused', db, async () => {
  const t = clockNow()
  const { b } = await lowered220(t, '7')
  await sql`update bookings set price_cents = 45000, fee_cents = 4500, total_cents = 49500 where id = ${b.id}`
  await act(b.code, FOUNDER, 'flag', { flagReason: 'broke_must_have', note: 'No label' }, new Date(t.getTime() + 2 * D + H))
  const at4 = new Date(t.getTime() + 4 * D)
  fakeEscrowControl.failNext('void')
  const rel = await act(b.code, OWNER, 'release', {}, at4)
  assert.ok(!('error' in rel) && rel.state === 'released')
  const ref = await act(b.code, OWNER, 'refund', {}, at4)
  assert.deepEqual(ref, PAID_OUT)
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
  const b = await flaggedBooking(t)
  fakeEscrowControl.force({ op: 'capture', pi: b.paymentInfo!, amount: 100_000000n, fee: 10_000000n }) // partial capture behind our back
  const r = await act(b.code, OWNER, 'refund', {}, new Date(t.getTime() + 4 * D))
  assert.deepEqual(r, PAID_OUT)
  assert.equal((await getBooking(b.code))?.state, 'flagged')
  assert.equal(ops('void'), 0)
  assert.equal((await events(b.id)).filter((e) => e.kind === 'effect_failed')[0].data.code, 'already_captured')
})

test('a landed write whose re-run fails keeps its hash on the row and its intent for the next read', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t, '8')
  const due = payoutAt(t)
  fakeEscrowControl.slowNext('capture')
  assert.equal((await settle(b.code, due, PRESENT)).state, 'live')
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
  const s = await settle(b.code, due, PRESENT)
  assert.equal(s.state, 'released')
  assert.equal(ops('capture'), 0)
  assert.equal((await getEscrow().state(b.paymentInfo!)).refundable, 100_000000n)
  assert.equal((await events(b.id)).at(-1)!.data.capturedOnChain, '100000000')
})

test('a reverted capture re-run past the capture limit fails for good: intent cleared, clocks run (escrow_expired)', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t, '10')
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, payoutAt(t), PRESENT)
  fakeEscrowControl.revert((await waiting(b.code)).hashes[0])
  const late = new Date(b.paymentInfo!.authorizationExpiry * 1000 + H) // the re-run is past the capture limit
  const s = await settle(b.code, late, PRESENT)
  assert.equal(s.state, 'live')
  assert.equal(s.pendingTx, null)
  const ev = await events(b.id)
  assert.ok(ev.some((e) => e.kind === 'effect_failed' && e.data.code === 'reverted'))
  assert.ok(ev.some((e) => e.kind === 'escrow_expired'))
  const f = await act(b.code, FOUNDER, 'flag', { flagReason: 'deleted' }, late)
  assert.ok('error' in f && !/confirming/.test(f.error))
})

test('a definite failure lets the owner act: a reverted release capture refused on re-run, then the refund goes through', db, async () => {
  const t = clockNow()
  const b = await flaggedBooking(t, '11')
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
  const { b, due } = await lowered220(t, '12')
  fakeEscrowControl.failNext('void', new TypeError('rpc down'), 6)
  assert.equal((await settle(b.code, due, PRESENT)).pendingTx?.attempts, 1) // released, remainder void queued
  for (let i = 2; i <= 5; i++) assert.equal((await settle(b.code, due)).pendingTx?.attempts, i)
  const r = await act(b.code, OWNER, 'refund', {}, due)
  assert.deepEqual(r, PAID_OUT) // not "confirming"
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
  const b = await flaggedBooking(t)
  const at4 = new Date(t.getTime() + 4 * D)
  fakeEscrowControl.failNext('nonce', new TypeError('rpc down'))
  const r = await act(b.code, OWNER, 'refund', {}, at4)
  assert.deepEqual(r, { error: "The payment didn't go through. Try again in a minute." })
  const mid = (await getBooking(b.code))!
  assert.equal(mid.state, 'flagged')
  assert.equal(mid.pendingNonce, null) // nothing was signed, so nothing is recorded or waited on
  assert.equal((await sql`select count(*)::int as n from operator_txs where op = 'void'`)[0].n, 0)
  const d = await act(b.code, OWNER, 'refund', {}, at4)
  assert.ok(!('error' in d) && d.state === 'refunded')
  assert.deepEqual(fakeEscrowControl.sent.map((x) => x.nonce), [0, 1]) // the authorize and one void: no nonce wasted
})

// ---- the write-ahead operator tx outbox ----

for (const which of ['original', 'replacement'] as const) {
  test(`$594 held, $220 owed: a slow capture is replaced in its own slot after 30 min; the ${which} is mined: exactly $220 moves`, db, async () => {
    const t = clockNow()
    const { b, due } = await lowered220(t)
    fakeEscrowControl.slowNext('capture')
    assert.equal((await settle(b.code, due, PRESENT)).state, 'live')
    const first = await waiting(b.code)
    assert.equal(first.status, 'sent')
    assert.equal(fakeEscrowControl.confirmedNonce(), first.nonce) // held: the slot is still open
    assert.deepEqual(await act(b.code, FOUNDER, 'flag', { flagReason: 'deleted' }, due), CONFIRMING)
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
    await settle(b.code, new Date(later.getTime() + 2 * H), PRESENT)
    assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'capture').length, 2) // no third capture, ever
    await assertExactly220(b)
  })
}

const CREATOR2 = { xUserId: 'fx-ana' }
const FOUNDER2 = { xUserId: 'fx-ben' }

/** Another funded $594 booking between two new people (due t + 10d). */
async function secondBooking(t: Date): Promise<Booking> {
  const [creatorId, founderId] = [await person(CREATOR2.xUserId, 'ana', OTHER), await person(FOUNDER2.xUserId, 'ben')]
  const r = await seedRequest({ creatorId, founderId, brief: 'Two', now: t })
  await seedAccept(r.code, CREATOR2.xUserId, OTHER, t)
  await seedPayment(r.code, t, { payer: PAYER })
  const f = await authorizeAndFund(r.code, FOUNDER2.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in f) && f.state === 'funded')
  return f
}

test('the broadcast throws after the node took the capture: same hash and nonce kept, it lands once', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  fakeEscrowControl.slowNext('capture')
  fakeEscrowControl.lostResponseNext()
  assert.equal((await settle(b.code, due, PRESENT)).state, 'live')
  const row = await waiting(b.code)
  assert.equal(row.status, 'signed') // recorded before broadcast; the broadcast "failed"
  assert.deepEqual(await act(b.code, FOUNDER, 'flag', { flagReason: 'deleted' }, due), CONFIRMING)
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
  const d = await settle(b2.code, new Date(t.getTime() + 10 * D + H)) // past due: missed + void
  assert.equal(d.state, 'missed')
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'void').length, 2) // the remainder void above, and this one
})

test('two bookings pay out at the same moment: distinct nonces, each captured once', db, async () => {
  const t = clockNow()
  const a = await fundedBooking(t)
  const c = await secondBooking(t)
  // One post pays out one booking (unique post_id), so each has its own.
  await liveBooking(t, '13', CREATOR, a)
  await liveBooking(t, '14', CREATOR2, c)
  const due = payoutAt(t)
  const [sa, sc] = await Promise.all([settle(a.code, due, PRESENT), settle(c.code, due, PRESENT)])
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
  await settle(b.code, due, PRESENT)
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
  assert.deepEqual(await act(b.code, FOUNDER, 'flag', { flagReason: 'deleted' }, new Date(due.getTime() + 9 * 31 * M)), NEEDS_CHECK)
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
  await settle(b.code, due, PRESENT)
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
  assert.equal((await settle(b2.code, new Date(t.getTime() + 10 * D + H))).state, 'funded')
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'void').length, 0)
})

test('an underpriced replacement goes to needs_owner at once, never retried forever', db, async () => {
  const t = clockNow()
  const { b, due } = await lowered220(t)
  fakeEscrowControl.slowNext('capture')
  await settle(b.code, due, PRESENT)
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
  await settle(b.code, due, PRESENT)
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
  await settle(b.code, due, PRESENT)
  const row = await waiting(b.code)
  await sql`update bookings set pending_tx = null, pending_nonce = null where id = ${b.id}` // as if the booking commit was lost
  assert.equal((await settle(b.code, new Date(due.getTime() + M), PRESENT)).state, 'live')
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'capture').length, 1)
  fakeEscrowControl.mine(row.hashes[0])
  const s = await settle(b.code, new Date(due.getTime() + 2 * M), PRESENT)
  assert.equal(s.state, 'released') // the clock re-runs, finds the capture landed, voids the rest
  assert.equal(s.captureTx, row.hashes[0])
  await assertExactly220(b)
})

// ---- Task 6a ----

test('6a(c): an outbox lock held past 5s answers Busy; nothing is signed or kept, and the next try goes through', db, async () => {
  const t = clockNow()
  const b = await flaggedBooking(t)
  const at4 = new Date(t.getTime() + 4 * D)
  const hold = await sql.reserve()
  try {
    await hold`select pg_advisory_lock(hashtext('kit.operator_txs'))`
    assert.deepEqual(await act(b.code, OWNER, 'refund', {}, at4), { error: 'Busy. Try again in a moment.' })
  } finally {
    await hold`select pg_advisory_unlock_all()`
    hold.release()
  }
  const mid = (await getBooking(b.code))!
  assert.equal(mid.state, 'flagged')
  assert.equal(mid.pendingTx, null)
  assert.equal(fakeEscrowControl.sent.filter((s) => s.op === 'void').length, 0)
  const r = await act(b.code, OWNER, 'refund', {}, at4)
  assert.ok(!('error' in r) && r.state === 'refunded')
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
  assert.deepEqual(r, PAID_OUT)
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'released')
  assert.equal(end.captureTx, row.hashes[0])
  assert.ok(end.releasedAt)
  assert.equal(ops('void'), 0)
  assert.equal(ops('capture'), 1)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 594_000000n })
  assert.ok((await events(b.id)).some((e) => e.kind === 'release' && e.data.reconciledNonce === row.nonce))
})

test('6a(d): a void that landed for a refund whose intent was lost completes the refund before a release', db, async () => {
  const t = clockNow()
  const b = await flaggedBooking(t)
  const at4 = new Date(t.getTime() + 4 * D)
  fakeEscrowControl.slowNext('void')
  assert.deepEqual(await act(b.code, OWNER, 'refund', {}, at4), CONFIRMING)
  const row = await waiting(b.code)
  fakeEscrowControl.mine(row.hashes[0])
  await resolveOperatorTx(row.nonce, at4)
  await sql`update bookings set pending_tx = null, pending_nonce = null where id = ${b.id}`
  assert.ok('error' in (await act(b.code, OWNER, 'release', {}, at4)))
  const end = (await getBooking(b.code))!
  assert.equal(end.state, 'refunded')
  assert.equal(end.voidTx, row.hashes[0])
  assert.equal(end.releasedAt, null)
})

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
    // A clock: the missed void can't get the outbox lock.
    const b = await secondBooking(t)
    const lapsed = new Date(t.getTime() + 10 * D + 1000)
    await busy(() => settle(b.code, lapsed))
    let s = (await getBooking(b.code))!
    assert.equal(s.state, 'funded')
    assert.equal(s.pendingTx, null)
    assert.ok(!(await events(b.id)).some((e) => e.kind === 'effect_failed'))
    assert.equal((await settle(b.code, lapsed)).state, 'missed') // the next read goes through

    // A retry re-run: a queued remainder void keeps its count.
    const { b: b2, due } = await lowered220(t, '77')
    fakeEscrowControl.failNext('void', new TypeError('rpc down'), 1)
    assert.equal((await settle(b2.code, due, PRESENT)).pendingTx?.attempts, 1)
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

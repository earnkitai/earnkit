import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { buildPaymentInfo } from '../chain/payment-info'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getEscrow } from '../chain/escrow'
import { getOperatorTx } from '../chain/outbox'
import { act, authorizeAndFund, getBooking, insertBooking, settle } from './store'
import { createBooking, firstBookingFree, submitSignature } from './create'
import { approveChange, cancelChange, flagBooking } from './change'
import { bookingsNeedingOwner, isOwner, markTxDropped, ownerRefund, ownerRelease } from './admin'
import { newCode, newSalt } from './code'
import type { Booking } from './machine'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const OTHER_PAYER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
const CREATOR_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const SIG = `0x${'11'.repeat(65)}` as const
const CREATOR = { xUserId: 'fx-maya' }
const FOUNDER = { xUserId: 'fx-tom' }
const OWNER = { xUserId: 'fx-owner' }
const STRANGER = { xUserId: 'fx-ana' }
const savedOwners = process.env.KIT_OWNER_X_IDS

async function person(xId: string, handle: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`
    insert into creators (x_user_id, handle, handle_lc, name, payout_address, live, price_post, price_video, price_podcast)
    values (${xId}, ${handle}, ${handle}, ${handle}, ${payout}, ${payout !== null}, 180, 540, 300) returning id`
  return Number(r.id)
}

/** A funded Video booking ($540 + $54 = $594), through the only path: authorizeAndFund. */
async function funded(t: Date = clockNow()): Promise<Booking> {
  const [creatorId] = await sql`select id from creators where x_user_id = ${CREATOR.xUserId}`
  const [founderId] = await sql`select id from creators where x_user_id = ${FOUNDER.xUserId}`
  const salt = newSalt()
  const pi = buildPaymentInfo({ payer: PAYER, receiver: CREATOR_WALLET, totalCents: 59400, salt, now: t })
  const b = await insertBooking({
    code: newCode(),
    creatorId: Number(creatorId.id),
    founderId: Number(founderId.id),
    format: 'video',
    brief: 'Show the app',
    link: null,
    goCode: null,
    priceCents: 54000,
    salt: salt.toString(),
    paymentInfo: pi,
    payer: PAYER,
    now: t,
  })
  const r = await authorizeAndFund(b.code, FOUNDER.xUserId, SIG, PAYER, t)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  return r
}

/** Funded, then the creator asks for `priceCents` (null: same price) and a date 2 days later. */
async function changed(priceCents: number | null, t: Date = clockNow()): Promise<Booking> {
  const b = await funded(t)
  const r = await act(b.code, CREATOR, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: priceCents ?? undefined, note: 'Team plan too' }, new Date(t.getTime() + H))
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  assert.equal(r.state, 'change_requested')
  return r
}

let posts = 0
/** accepted -> live with a post, as the creator would. */
async function live(code: string, at: Date): Promise<Booking> {
  const id = String(++posts)
  assert.ok(!('error' in (await act(code, CREATOR, 'accept', {}, at))))
  const r = await act(code, CREATOR, 'live', { liveUrl: `https://x.com/maya/status/${id}`, postId: id, impressions: 1200, postText: 'Draftbase in one minute', postedAt: at }, new Date(at.getTime() + 1000))
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  return r
}

const mined = () => fakeEscrowControl.mined.filter((m) => m.status === 'success')
const events = async (id: number) => (await sql`select kind, data from booking_events where booking_id = ${id} order by id`).map((e) => e.kind as string)

beforeEach(async () => {
  fakeEscrowControl.reset()
  process.env.KIT_OWNER_X_IDS = 'fx-owner'
  if (!run) return
  await migrate()
  await resetKitForTests()
  await person(CREATOR.xUserId, 'maya', CREATOR_WALLET)
  await person(FOUNDER.xUserId, 'tom')
  await person(STRANGER.xUserId, 'ana')
})
after(async () => {
  if (savedOwners === undefined) delete process.env.KIT_OWNER_X_IDS
  else process.env.KIT_OWNER_X_IDS = savedOwners
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

test('a lower price: approve patches it in place; release captures the new total with the new fee, then voids the rest', db, async () => {
  const t = clockNow()
  const b = await changed(45000, t)
  const r = await approveChange(b.code, FOUNDER.xUserId, new Date(t.getTime() + 2 * H))
  assert.deepEqual(r, { ok: true })
  const a = (await getBooking(b.code))!
  assert.equal(a.state, 'funded')
  assert.deepEqual([a.priceCents, a.feeCents, a.totalCents], [45000, 4500, 49500])
  assert.equal(a.salt, b.salt) // same escrow
  await live(b.code, new Date(t.getTime() + 3 * H))
  const done = await settle(b.code, new Date(t.getTime() + 3 * H + 49 * H))
  assert.equal(done.state, 'released')
  const ops = mined().filter((m) => m.salt === b.salt).map((m) => m.op)
  assert.deepEqual(ops, ['authorize', 'capture', 'void'])
  const cap = fakeEscrowControl.sent.find((s) => s.op === 'capture')!
  assert.deepEqual(cap.args, [495_000000n, 45_000000n])
  assert.equal(fakeEscrowControl.balance(CREATOR_WALLET), 450_000000n)
  assert.equal((await getEscrow().state(a.paymentInfo!)).capturable, 0n)
})

test('a higher price: approve returns a new payment to sign; nothing moves until it is authorized', db, async () => {
  const t = clockNow()
  const b = await changed(60000, t)
  const at = new Date(t.getTime() + 2 * H)
  const r = await approveChange(b.code, FOUNDER.xUserId, at)
  assert.ok('reauthorize' in r, JSON.stringify(r))
  const pi = r.reauthorize.paymentInfo
  assert.equal(pi.maxAmount, '660000000') // $600 + $60
  assert.notEqual(pi.salt, b.salt)
  assert.equal(pi.payer.toLowerCase(), PAYER.toLowerCase())
  assert.equal(r.reauthorize.typedData.message.value, '660000000')
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'change_requested')
  assert.equal(s.totalCents, 59400)
  assert.equal(s.reauth?.paymentInfo.salt.toString(), pi.salt)
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 0)
  // Asking again while the window is open returns the same payment.
  const again = await approveChange(b.code, FOUNDER.xUserId, new Date(at.getTime() + 60_000))
  assert.ok('reauthorize' in again)
  assert.equal(again.reauthorize.paymentInfo.salt, pi.salt)
  // A same-price act can't sneak a higher price through.
  assert.deepEqual(await act(b.code, FOUNDER, 'approve_change', {}, at), { error: 'A higher price needs a new payment.' })
})

test('a higher price: the old payment is voided only after the new one is authorized; release captures only the new one', db, async () => {
  const t = clockNow()
  const b = await changed(60000, t)
  const at = new Date(t.getTime() + 2 * H)
  const r = await approveChange(b.code, FOUNDER.xUserId, at)
  assert.ok('reauthorize' in r)
  // Another wallet can't pay for it.
  assert.deepEqual(await submitSignature(b.code, FOUNDER.xUserId, OTHER_PAYER, SIG), { error: 'Pay from the same wallet as before.' })
  assert.deepEqual(await submitSignature(b.code, FOUNDER.xUserId, PAYER, SIG), { ok: true })
  const f = (await getBooking(b.code))!
  assert.equal(f.state, 'funded')
  assert.deepEqual([f.priceCents, f.feeCents, f.totalCents], [60000, 6000, 66000])
  assert.equal(f.salt, r.reauthorize.paymentInfo.salt)
  assert.equal(f.reauth, null)
  assert.equal(f.stalePaymentInfo, null)
  assert.equal(f.change?.answer, 'approved')
  assert.match(f.authTx!, /^0x[0-9a-f]{64}$/)
  // Order on chain: old authorize, new authorize, then the old void.
  const order = mined().map((m) => `${m.op}:${m.salt === b.salt ? 'old' : 'new'}`)
  assert.deepEqual(order, ['authorize:old', 'authorize:new', 'void:old'])
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
  assert.equal(fakeEscrowControl.balance(PAYER), -660_000000n) // the $594 came back
  // Double submit is fine.
  assert.deepEqual(await submitSignature(b.code, FOUNDER.xUserId, PAYER, SIG), { ok: true })
  await live(b.code, new Date(t.getTime() + 3 * H))
  assert.equal((await settle(b.code, new Date(t.getTime() + 3 * H + 49 * H))).state, 'released')
  const caps = mined().filter((m) => m.op === 'capture')
  assert.equal(caps.length, 1)
  assert.equal(caps[0].salt, f.salt)
  assert.equal(fakeEscrowControl.balance(CREATOR_WALLET), 600_000000n)
  assert.deepEqual((await events(b.id)).filter((k) => k === 'reauthorized' || k === 'stale_voided'), ['reauthorized', 'stale_voided'])
})

test('a higher price: a refused authorize voids nothing and the booking waits', db, async () => {
  const t = clockNow()
  const b = await changed(60000, t)
  const at = new Date(t.getTime() + 2 * H)
  assert.ok('reauthorize' in (await approveChange(b.code, FOUNDER.xUserId, at)))
  fakeEscrowControl.failNext('authorize')
  const r = await submitSignature(b.code, FOUNDER.xUserId, PAYER, SIG)
  assert.ok('error' in r)
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'change_requested')
  assert.equal(s.salt, b.salt)
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 0)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 594_000000n)
})

test('a higher price: an authorize in flight is waited on; when it lands the swap and the old void follow', db, async () => {
  const t = clockNow()
  const b = await changed(60000, t)
  const at = new Date(t.getTime() + 2 * H)
  assert.ok('reauthorize' in (await approveChange(b.code, FOUNDER.xUserId, at)))
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await submitSignature(b.code, FOUNDER.xUserId, PAYER, SIG), { error: 'A payment is still confirming. Try again in a moment.' })
  const w = (await getBooking(b.code))!
  assert.equal(w.state, 'change_requested')
  assert.equal(w.pendingTx?.effect, 'reauthorize')
  // Nothing else moves meanwhile: the founder can't cancel and no void is sent.
  assert.deepEqual(await cancelChange(b.code, FOUNDER.xUserId, at), { error: 'A payment is still confirming. Try again in a moment.' })
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 0)
  fakeEscrowControl.mineNext()
  const s = await settle(b.code, new Date(at.getTime() + 60_000))
  assert.equal(s.state, 'funded')
  assert.equal(s.totalCents, 66000)
  assert.equal(s.stalePaymentInfo, null)
  assert.equal((await getOperatorTx(w.pendingNonce!))?.status, 'landed')
  assert.equal(s.authTx, (await getOperatorTx(w.pendingNonce!))?.landedHash)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
})

test('a higher price: a failed old void is retried by settle; the booking moves on meanwhile', db, async () => {
  const t = clockNow()
  const b = await changed(60000, t)
  const at = new Date(t.getTime() + 2 * H)
  assert.ok('reauthorize' in (await approveChange(b.code, FOUNDER.xUserId, at)))
  fakeEscrowControl.failNext('void')
  assert.deepEqual(await submitSignature(b.code, FOUNDER.xUserId, PAYER, SIG), { ok: true })
  const f = (await getBooking(b.code))!
  assert.equal(f.state, 'funded')
  assert.equal(f.stalePaymentInfo?.salt.toString(), b.salt)
  assert.equal(f.pendingTx, null) // not blocking
  // The creator can still accept; the settle before it voids the old payment.
  const a = await act(b.code, CREATOR, 'accept', {}, new Date(at.getTime() + 60_000))
  assert.ok(!('error' in a) && a.state === 'accepted')
  assert.equal(a.stalePaymentInfo, null)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
  assert.ok((await events(b.id)).includes('void_stale_failed'))
})

test('a higher price: after five failed old voids it waits for the owner, who can retry it', db, async () => {
  const t = clockNow()
  const b = await changed(60000, t)
  const at = new Date(t.getTime() + 2 * H)
  assert.ok('reauthorize' in (await approveChange(b.code, FOUNDER.xUserId, at)))
  fakeEscrowControl.failNext('void', undefined, 5)
  assert.deepEqual(await submitSignature(b.code, FOUNDER.xUserId, PAYER, SIG), { ok: true })
  for (let i = 0; i < 6; i++) await settle(b.code, new Date(at.getTime() + (i + 1) * 60_000))
  const ev = await events(b.id)
  assert.equal(ev.filter((k) => k === 'void_stale_failed').length, 5)
  assert.ok(ev.includes('needs_owner'))
  const list = await bookingsNeedingOwner()
  assert.deepEqual(list.map((x) => [x.code, x.why]), [[b.code, 'old_payment']])
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 594_000000n) // still held
  // The RPC is back: the owner retries it.
  const r = await ownerVoidStaleViaAdmin(b.code)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  assert.equal((await getBooking(b.code))!.stalePaymentInfo, null)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
})

async function ownerVoidStaleViaAdmin(code: string) {
  const { ownerVoidOld } = await import('./admin')
  return ownerVoidOld(code, OWNER.xUserId)
}

test('a higher price: if the reply window passes before it is authorized, the change is cancelled and only the old one is voided', db, async () => {
  const t = clockNow()
  const b = await changed(60000, t)
  assert.ok('reauthorize' in (await approveChange(b.code, FOUNDER.xUserId, new Date(t.getTime() + 2 * H))))
  const s = await settle(b.code, new Date(t.getTime() + H + 49 * H))
  assert.equal(s.state, 'cancelled')
  assert.equal(s.reauth, null)
  // The never-signed new payment was checked once and dropped: nothing held.
  const later = await settle(b.code, new Date(t.getTime() + 52 * H))
  assert.equal(later.stalePaymentInfo, null)
  assert.deepEqual(mined().map((m) => m.op), ['authorize', 'void'])
  // A late signature authorizes nothing.
  await submitSignature(b.code, FOUNDER.xUserId, PAYER, SIG)
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'authorize').length, 1)
})

test('cancel change: cancelled and voided, by the founder only', db, async () => {
  const t = clockNow()
  const b = await changed(null, t)
  const at = new Date(t.getTime() + 2 * H)
  assert.deepEqual(await cancelChange(b.code, CREATOR.xUserId, at), { error: "You can't do that on this booking." })
  assert.deepEqual(await cancelChange(b.code, FOUNDER.xUserId, at), { ok: true })
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'cancelled')
  assert.ok(s.voidTx)
  assert.equal(s.change?.answer, 'cancelled')
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
})

test('flag: only in live, before flag_by, and only by the founder', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  assert.deepEqual(await flagBooking(b.code, FOUNDER.xUserId, 'Wrong product', new Date(t.getTime() + H)), { error: "This booking can't do that now." })
  const l = await live(b.code, new Date(t.getTime() + 2 * H))
  const at = new Date(l.liveAt!.getTime() + H)
  assert.deepEqual(await flagBooking(b.code, CREATOR.xUserId, 'x', at), { error: "You can't do that on this booking." })
  assert.deepEqual(await flagBooking(b.code, STRANGER.xUserId, 'x', at), { error: "You can't do that on this booking." })
  // Too late: the settle before it releases the payment, so the flag is refused.
  assert.deepEqual(await flagBooking(b.code, FOUNDER.xUserId, 'x', new Date(l.flagBy!.getTime() + 1000)), { error: 'This booking was already paid out.' })
  assert.equal((await getBooking(b.code))!.state, 'released')
  const b2 = await funded(t)
  const l2 = await live(b2.code, new Date(t.getTime() + 2 * H))
  assert.deepEqual(await flagBooking(b2.code, FOUNDER.xUserId, 'The link is missing', new Date(l2.liveAt!.getTime() + H)), { ok: true })
  const f = (await getBooking(b2.code))!
  assert.equal(f.state, 'flagged')
  assert.equal(f.flagNote, 'The link is missing')
  // Flagged never moves on its own.
  assert.equal((await settle(b2.code, new Date(t.getTime() + 20 * D))).state, 'flagged')
})

test('admin: only owners; Release captures, Refund voids; flagged bookings are listed', db, async () => {
  const t = clockNow()
  assert.equal(isOwner(OWNER.xUserId), true)
  assert.equal(isOwner(FOUNDER.xUserId), false)
  assert.equal(isOwner(''), false)
  const mk = async () => {
    const b = await funded(t)
    const l = await live(b.code, new Date(t.getTime() + 2 * H))
    assert.deepEqual(await flagBooking(b.code, FOUNDER.xUserId, 'Not posted', new Date(l.liveAt!.getTime() + H)), { ok: true })
    return b
  }
  const a = await mk()
  const c = await mk()
  const list = await bookingsNeedingOwner()
  assert.deepEqual(list.map((x) => [x.code, x.why]).sort(), [[a.code, 'flagged'], [c.code, 'flagged']].sort())
  const at = new Date(t.getTime() + 4 * H)
  assert.deepEqual(await ownerRelease(a.code, FOUNDER.xUserId, at), { error: "You can't do that on this booking." })
  assert.deepEqual(await ownerRelease(a.code, OWNER.xUserId, at), { ok: true })
  assert.equal((await getBooking(a.code))!.state, 'released')
  assert.equal(fakeEscrowControl.balance(CREATOR_WALLET), 540_000000n)
  assert.deepEqual(await ownerRefund(c.code, OWNER.xUserId, at), { ok: true })
  assert.equal((await getBooking(c.code))!.state, 'refunded')
  assert.equal((await getEscrow().state(c.paymentInfo!)).capturable, 0n)
  assert.deepEqual(await bookingsNeedingOwner(), [])
})

test('admin: Mark tx dropped only when the chain shows its slot used and none of its hashes landed', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  fakeEscrowControl.slowNext('void')
  await act(b.code, CREATOR, 'decline', {}, new Date(t.getTime() + H))
  const w = (await getBooking(b.code))!
  const nonce = w.pendingNonce!
  // Still in flight (its slot is open): refused.
  await sql`update operator_txs set status = 'needs_owner', note = 'fee_cap' where nonce = ${nonce}`
  assert.deepEqual((await bookingsNeedingOwner()).map((x) => [x.code, x.why, x.nonce]), [[b.code, 'tx', nonce]])
  assert.deepEqual(await markTxDropped(nonce, OWNER.xUserId, new Date(t.getTime() + 2 * H)), { error: 'That transaction may still land. Wait for it.' })
  assert.deepEqual(await markTxDropped(nonce, FOUNDER.xUserId, new Date(t.getTime() + 2 * H)), { error: "You can't do that." })
  // Something outside the outbox used the slot: ours can never land now.
  fakeEscrowControl.useNonce(nonce)
  assert.deepEqual(await markTxDropped(nonce, OWNER.xUserId, new Date(t.getTime() + 2 * H)), { ok: true })
  assert.equal((await getOperatorTx(nonce))?.status, 'dropped')
  // The booking re-runs its void from chain state.
  const s = await settle(b.code, new Date(t.getTime() + 3 * H))
  assert.equal(s.state, 'declined')
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
})

test('the first booking that reaches funded has no fee; the next one does', db, async () => {
  const first = await createBooking(FOUNDER.xUserId, 'maya', 'video', 'Show the app')
  assert.ok(!('error' in first))
  assert.equal(first.paymentInfo.maxAmount, '540000000')
  assert.equal(first.paymentInfo.maxFeeBps, 0)
  const b1 = (await getBooking(first.code))!
  assert.deepEqual([b1.feeWaived, b1.feeCents, b1.totalCents], [true, 0, 54000])
  // A second one made before the first is paid is also offered free, but only one can reach funded.
  const second = await createBooking(FOUNDER.xUserId, 'maya', 'post', 'Show the app')
  assert.ok(!('error' in second))
  assert.equal((await getBooking(second.code))!.feeWaived, true)
  assert.deepEqual(await submitSignature(first.code, FOUNDER.xUserId, PAYER, SIG), { ok: true })
  assert.deepEqual(await submitSignature(second.code, FOUNDER.xUserId, PAYER, SIG), { error: 'Your free first booking is already used. Book again.' })
  assert.equal((await getBooking(second.code))!.state, 'pending')
  // From now on the fee applies.
  const third = await createBooking(FOUNDER.xUserId, 'maya', 'video', 'Show the app')
  assert.ok(!('error' in third))
  assert.equal(third.paymentInfo.maxAmount, '594000000')
  assert.equal(third.paymentInfo.maxFeeBps, 1000)
  assert.deepEqual(await submitSignature(third.code, FOUNDER.xUserId, PAYER, SIG), { ok: true })
  // The release of the free one captures with no fee.
  const f = (await getBooking(first.code))!
  await live(f.code, new Date(f.fundedAt!.getTime() + H))
  assert.equal((await settle(f.code, new Date(f.fundedAt!.getTime() + 52 * H))).state, 'released')
  const cap = fakeEscrowControl.sent.find((s) => s.op === 'capture')!
  assert.deepEqual(cap.args, [540_000000n, 0n])
})

test('the server uses the stored fee flag, never the client: a waived booking with a fee-taking PaymentInfo is refused', db, async () => {
  const c = await createBooking(FOUNDER.xUserId, 'maya', 'video', 'Show the app')
  assert.ok(!('error' in c))
  await sql`update bookings set payment_info = jsonb_set(payment_info, '{maxFeeBps}', '1000') where code = ${c.code}`
  assert.deepEqual(await submitSignature(c.code, FOUNDER.xUserId, PAYER, SIG), { error: "The payment doesn't match this booking." })
  // And a fee-paying booking can't claim the waiver by changing its PaymentInfo either.
  await sql`update bookings set fee_waived = false, fee_cents = 5400, total_cents = 59400 where code = ${c.code}`
  await sql`update bookings set payment_info = jsonb_set(payment_info, '{maxFeeBps}', '0') where code = ${c.code}`
  assert.deepEqual(await submitSignature(c.code, FOUNDER.xUserId, PAYER, SIG), { error: "The payment doesn't match this booking." })
})

test('a waived booking keeps a waived fee on a price change', db, async () => {
  const c = await createBooking(FOUNDER.xUserId, 'maya', 'video', 'Show the app')
  assert.ok(!('error' in c))
  assert.deepEqual(await submitSignature(c.code, FOUNDER.xUserId, PAYER, SIG), { ok: true })
  const f = (await getBooking(c.code))!
  const r = await act(c.code, CREATOR, 'change', { dueAt: new Date(f.dueAt!.getTime() + 2 * D), priceCents: 60000 }, new Date(f.fundedAt!.getTime() + H))
  assert.ok(!('error' in r))
  assert.deepEqual([r.change?.priceCents, r.change?.feeCents, r.change?.totalCents], [60000, 0, 60000])
  const a = await approveChange(c.code, FOUNDER.xUserId, new Date(f.fundedAt!.getTime() + 2 * H))
  assert.ok('reauthorize' in a)
  assert.equal(a.reauthorize.paymentInfo.maxFeeBps, 0)
  assert.deepEqual(await submitSignature(c.code, FOUNDER.xUserId, PAYER, SIG), { ok: true })
  assert.deepEqual([(await getBooking(c.code))!.feeCents, (await getBooking(c.code))!.totalCents], [0, 60000])
})

test('M1: an email is saved only once the booking is inserted', db, async () => {
  // Five open payments: the sixth is refused after the email step used to run.
  for (let i = 0; i < 5; i++) assert.ok(!('error' in (await createBooking(FOUNDER.xUserId, 'maya', 'post', 'Hi'))))
  const r = await createBooking(FOUNDER.xUserId, 'maya', 'video', 'Hi', undefined, 'tom@draftbase.app')
  assert.deepEqual(r, { error: 'Too many open payments. Try again in a few minutes.' })
  const [a] = await sql`select email from creators where x_user_id = ${FOUNDER.xUserId}`
  assert.equal(a.email ?? null, null)
  await sql`update bookings set state = 'abandoned'`
  assert.ok(!('error' in (await createBooking(FOUNDER.xUserId, 'maya', 'video', 'Hi', undefined, 'tom@draftbase.app'))))
  const [b] = await sql`select email from creators where x_user_id = ${FOUNDER.xUserId}`
  assert.equal(b.email, 'tom@draftbase.app')
})

// ---- Task 6a ----

test('6a M1: a free booking whose authorize is still confirming, or that holds an open outbox row, counts as used', db, async () => {
  const first = await createBooking(FOUNDER.xUserId, 'maya', 'video', 'Show the app')
  const second = await createBooking(FOUNDER.xUserId, 'maya', 'post', 'Show the app')
  assert.ok(!('error' in first) && !('error' in second))
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await submitSignature(first.code, FOUNDER.xUserId, PAYER, SIG), { error: 'A payment is still confirming. Try again in a moment.' })
  const b1 = (await getBooking(first.code))!
  assert.equal(b1.fundedAt, null)
  assert.notEqual(b1.pendingTx, null)
  assert.equal(await firstBookingFree(FOUNDER.xUserId), false)
  assert.deepEqual(await submitSignature(second.code, FOUNDER.xUserId, PAYER, SIG), { error: 'Your free first booking is already used. Book again.' })
  // The booking lost its intent, but its outbox row is still open: still used.
  await sql`update bookings set pending_tx = null, pending_nonce = null where id = ${b1.id}`
  assert.equal(await firstBookingFree(FOUNDER.xUserId), false)
  assert.deepEqual(await submitSignature(second.code, FOUNDER.xUserId, PAYER, SIG), { error: 'Your free first booking is already used. Book again.' })
  assert.equal(fakeEscrowControl.sent.filter((s) => s.op === 'authorize').length, 1)
})

test('6a M4: the admin list offers Mark tx dropped only when the server would allow it', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  fakeEscrowControl.slowNext('void')
  await act(b.code, CREATOR, 'decline', {}, new Date(t.getTime() + H))
  const nonce = (await getBooking(b.code))!.pendingNonce!
  await sql`update operator_txs set status = 'needs_owner', note = 'fee_cap' where nonce = ${nonce}`
  const before = (await bookingsNeedingOwner()).find((x) => x.why === 'tx')!
  assert.equal(before.canDrop, false)
  fakeEscrowControl.useNonce(nonce)
  const after = (await bookingsNeedingOwner()).find((x) => x.why === 'tx')!
  assert.equal(after.canDrop, true)
  assert.equal((await getOperatorTx(nonce))?.status, 'needs_owner') // looking changes nothing
})

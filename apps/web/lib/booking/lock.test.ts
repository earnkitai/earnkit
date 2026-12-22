import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { zeroAddress } from 'viem'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getBooking, settle } from './store'
import { preparePayment } from './pay'
import { fundFromLock, prepareLock, submitLock } from './lock'
import { acceptRequest, counterRequest, takeCounter, withdrawRequest } from './request'
import { PAY_MS, REPLY_MS } from './machine'
import { seedRequest } from './test-seed'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const D = 24 * H
const M = 60_000
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const NEW_WALLET = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65'
const SIG = `0x${'11'.repeat(65)}` as const
const MAYA = 'fx-maya'
const TOM = 'fx-tom'

async function person(xId: string, handle: string, payout: string | null = null, live = payout !== null): Promise<number> {
  const [r] = await sql`
    insert into creators (x_user_id, handle, handle_lc, name, live, payout_address, price_post, price_video, price_podcast)
    values (${xId}, ${handle}, ${handle.toLowerCase()}, ${handle}, ${live}, ${payout}, 180, 540, 300) returning id`
  return Number(r.id)
}

const ops = (op: string) => fakeEscrowControl.calls.filter((c) => c.op === op).length
const ymd = (d: Date) => d.toISOString().slice(0, 10)

let mayaId = 0
let tomId = 0
beforeEach(async () => {
  if (!run) return
  await migrate()
  await resetKitForTests()
  fakeEscrowControl.reset()
  mayaId = await person(MAYA, 'maya_builds', MAYA_WALLET)
  tomId = await person(TOM, 'devtom')
})

after(async () => {
  await sql.end()
})

/** A released booking of Tom's: his free first booking is used. */
async function spendFree() {
  await sql`
    insert into bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, fee_waived, state, salt, funded_at, released_at, closed_at)
    values (84532, 'spentfree2', ${mayaId}, ${tomId}, 'post', 'Earlier', 9500, 0, 9500, true, 'released', '1', now() - interval '20 days', now() - interval '10 days', now() - interval '10 days')`
}

/** Tom's $540 request to Maya sent at `t`, locked (signed) at `t`. */
async function lockedRequest(t: Date, o: { free?: boolean } = {}): Promise<string> {
  if (!o.free) await spendFree()
  const r = await seedRequest({ creatorId: mayaId, founderId: tomId, now: t, priceCents: 54000 })
  const p = await prepareLock(r.code, TOM, t)
  assert.ok(!('error' in p), 'error' in p ? p.error : '')
  assert.deepEqual(await submitLock(r.code, TOM, PAYER, SIG, t), { ok: true })
  return r.code
}

/** Maya's yes at `t`, due in 10 days, to her saved wallet (or a new one). */
async function yes(code: string, t: Date, payout?: string) {
  const r = await acceptRequest(code, MAYA, { dueAt: ymd(new Date(t.getTime() + 10 * D)), ...(payout ? { payout } : {}) }, t)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  return r
}

async function bells(code: string): Promise<[string, string][]> {
  const rows = await sql`select user_x_id, kind from notifications where booking_code = ${code} order by id`
  return rows.map((r) => [String(r.user_x_id), String(r.kind)])
}
async function fallbackOf(code: string): Promise<string | null> {
  const [r] = await sql`select e.data from booking_events e join bookings b on b.id = e.booking_id where b.code = ${code} and e.kind = 'lock_fallback' order by e.id desc limit 1`
  return (r?.data?.reason as string | undefined) ?? null
}

test('prepareLock: receiver = the saved wallet, total = offer + fee, pre = the reply deadline, 45 days from signing; stored unsigned', db, async () => {
  await spendFree()
  const t = clockNow()
  const r = await seedRequest({ creatorId: mayaId, founderId: tomId, now: t, priceCents: 54000 })
  const p = await prepareLock(r.code, TOM, t)
  assert.ok(!('error' in p), 'error' in p ? p.error : '')
  assert.equal(p.totalCents, 59400)
  assert.equal(p.feeCents, 5400)
  assert.equal(p.feeWaived, false)
  assert.equal(p.paymentInfo.receiver, MAYA_WALLET)
  assert.equal(p.paymentInfo.payer, zeroAddress)
  assert.equal(p.paymentInfo.maxFeeBps, 1000)
  assert.equal(p.paymentInfo.preApprovalExpiry, Math.floor((t.getTime() + REPLY_MS) / 1000))
  assert.equal(p.paymentInfo.authorizationExpiry, Math.floor(t.getTime() / 1000) + 45 * 86400)
  assert.equal(p.typedData.message.validBefore, String(p.paymentInfo.preApprovalExpiry))
  const b = (await getBooking(r.code))!
  assert.equal(b.lock!.signature, null)
  assert.equal(b.lock!.salt, p.paymentInfo.salt)
  assert.equal(b.lock!.replyBy, b.replyBy!.toISOString())
  assert.equal(b.paymentInfo, null) // nothing on the payment columns before the yes
  // A still-unsigned lock is the same one again.
  const again = await prepareLock(r.code, TOM, new Date(t.getTime() + M))
  assert.ok(!('error' in again))
  assert.deepEqual(again.typedData, p.typedData)
  assert.equal(ops('authorize'), 0)
})

test('prepareLock: the free first booking is waived at signing (maxFeeBps 0)', db, async () => {
  const t = clockNow()
  const r = await seedRequest({ creatorId: mayaId, founderId: tomId, now: t, priceCents: 54000 })
  const p = await prepareLock(r.code, TOM, t)
  assert.ok(!('error' in p))
  assert.equal(p.totalCents, 54000)
  assert.equal(p.feeWaived, true)
  assert.equal(p.paymentInfo.maxFeeBps, 0)
})

test('accept at the offered price funds with exactly one authorize', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t)
  const signedAt = (await getBooking(code))!.lock!.signedAt
  await yes(code, t)
  assert.equal(ops('authorize'), 1)
  const b = (await getBooking(code))!
  assert.equal(b.state, 'funded')
  assert.equal(b.totalCents, 59400)
  assert.equal(b.payer, PAYER)
  assert.equal(b.paymentInfo!.payer, PAYER)
  assert.equal(b.paymentInfo!.receiver, MAYA_WALLET)
  assert.equal(b.salt, b.lock!.salt)
  assert.equal(b.paymentBuiltAt!.toISOString(), signedAt)
  assert.ok(b.authTx)
  const n = await bells(code)
  assert.deepEqual(n.filter(([, k]) => k !== 'requested'), [
    [MAYA, 'locked'],
    [TOM, 'locked_on_yes'],
  ])
  assert.ok(!n.some(([, k]) => k === 'accepted'))
})

test('counter then take_counter falls back (no authorize)', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t)
  const c = await counterRequest(code, MAYA, { priceCents: 60000 }, t)
  assert.ok(!('error' in c), 'error' in c ? c.error : '')
  const r = await takeCounter(code, TOM, new Date(t.getTime() + H))
  assert.ok(!('error' in r) && r.state === 'accepted')
  assert.equal(ops('authorize'), 0)
  assert.equal(await fundFromLock(code, new Date(t.getTime() + H)).then((x) => JSON.stringify(x)), JSON.stringify({ fallback: 'countered' }))
  assert.equal(ops('authorize'), 0)
  assert.equal((await getBooking(code))!.paymentInfo, null)
})

test('wallet changed since signing falls back', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t)
  await yes(code, t, NEW_WALLET)
  const b = (await getBooking(code))!
  assert.equal(b.receiver, NEW_WALLET)
  assert.equal(b.state, 'accepted')
  assert.equal(await fallbackOf(code), 'wallet')
  assert.equal(ops('authorize'), 0)
  assert.equal(b.paymentInfo, null)
})

test('signature inside 2 min of preApprovalExpiry falls back', db, async () => {
  const now = clockNow()
  // Sent 72h - 90s ago: the reply deadline (= preApprovalExpiry) is 90s away at the yes.
  const t = new Date(now.getTime() - REPLY_MS + 90_000)
  const code = await lockedRequest(t)
  await yes(code, now)
  assert.equal(await fallbackOf(code), 'expired')
  assert.equal((await getBooking(code))!.state, 'accepted')
  assert.equal(ops('authorize'), 0)
})

test('short balance falls back', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t)
  fakeEscrowControl.setUsdcBalance(PAYER, 594_000000n - 1n)
  await yes(code, t)
  assert.equal(await fallbackOf(code), 'balance')
  assert.equal((await getBooking(code))!.state, 'accepted')
  assert.equal(ops('authorize'), 0)
})

test('waiver used by another booking falls back', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t, { free: true })
  assert.equal((await getBooking(code))!.lock!.feeWaived, true)
  await spendFree()
  await yes(code, t)
  assert.equal(await fallbackOf(code), 'waiver')
  assert.equal((await getBooking(code))!.state, 'accepted')
  assert.equal(ops('authorize'), 0)
})

test('authorize error falls back and clears payment_info so preparePayment builds fresh', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t)
  fakeEscrowControl.failNext('authorize')
  await yes(code, t)
  assert.equal(await fallbackOf(code), 'failed')
  const b = (await getBooking(code))!
  assert.equal(b.state, 'accepted')
  assert.equal(b.paymentInfo, null)
  assert.equal(b.salt, null)
  assert.equal(b.payer, null)
  const p = await preparePayment(code, TOM, t)
  assert.ok(!('error' in p), 'error' in p ? p.error : '')
  assert.notEqual(p.paymentInfo.salt, b.lock!.salt)
  assert.equal(p.totalCents, 59400)
})

test('an authorize still in flight at the yes: payment kept, no pay notice; the landing funds it and tells the founder', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t)
  fakeEscrowControl.slowNext('authorize')
  await yes(code, t)
  assert.equal(await fallbackOf(code), 'in_flight')
  const b = (await getBooking(code))!
  assert.equal(b.state, 'accepted')
  assert.ok(b.paymentInfo, 'the copied payment is kept')
  assert.equal(b.salt, b.lock!.salt)
  assert.ok(b.pendingTx)
  assert.deepEqual(await preparePayment(code, TOM, t), { error: 'A payment is still confirming. Try again in a moment.' })
  assert.ok(!(await bells(code)).some(([who, k]) => who === TOM && k === 'accepted'))
  fakeEscrowControl.mineNext()
  const s = await settle(code, new Date(t.getTime() + M))
  assert.equal(s.state, 'funded')
  assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'authorize').length, 1)
  assert.equal(ops('authorize'), 1)
  const n = (await bells(code)).filter(([, k]) => k !== 'requested')
  assert.deepEqual(n.filter(([who]) => who === TOM), [[TOM, 'locked_on_yes']])
  assert.deepEqual(n.filter(([who]) => who === MAYA), [[MAYA, 'locked']])
})

test('fallback row is accepted with reply_by = now + 48h and the founder gets the accepted email', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t)
  await sql`update creators set email = 'tom@example.com' where x_user_id = ${TOM}`
  fakeEscrowControl.setUsdcBalance(PAYER, 0n)
  const at = new Date(t.getTime() + H)
  await yes(code, at)
  const b = (await getBooking(code))!
  assert.equal(b.state, 'accepted')
  assert.equal(b.replyBy!.getTime(), at.getTime() + PAY_MS)
  const n = await bells(code)
  assert.deepEqual(n.filter(([, k]) => k !== 'requested'), [[TOM, 'accepted']])
  const [mail] = await sql`select email_error, email from notifications where booking_code = ${code} and kind = 'accepted'`
  assert.ok(mail.email !== null || mail.email_error === 'no key', JSON.stringify(mail.email_error))
})

test('withdraw and expire make no escrow call', db, async () => {
  const t = clockNow()
  const a = await lockedRequest(t)
  const w = await withdrawRequest(a, TOM, new Date(t.getTime() + H))
  assert.ok(!('error' in w) && w.state === 'cancelled')
  const b = await seedRequest({ creatorId: mayaId, founderId: tomId, now: t, priceCents: 54000 })
  assert.ok(!('error' in (await prepareLock(b.code, TOM, t))))
  assert.deepEqual(await submitLock(b.code, TOM, PAYER, SIG, t), { ok: true })
  assert.equal((await settle(b.code, new Date(t.getTime() + REPLY_MS + 1))).state, 'expired')
  assert.equal(fakeEscrowControl.calls.length, 0)
  assert.equal(fakeEscrowControl.sent.length, 0)
})

test('double accept authorizes once', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t)
  const dueAt = ymd(new Date(t.getTime() + 10 * D))
  const results = await Promise.all([acceptRequest(code, MAYA, { dueAt }, t), acceptRequest(code, MAYA, { dueAt }, t)])
  assert.ok(results.some((x) => !('error' in x)))
  assert.equal(ops('authorize'), 1)
  assert.equal((await getBooking(code))!.state, 'funded')
  // A concurrent second fund (a retry, or a sweep that calls it) finds it funded and sends nothing.
  const again = await Promise.all([fundFromLock(code, t), fundFromLock(code, t)])
  assert.deepEqual(again, [{ funded: true }, { funded: true }])
  assert.equal(ops('authorize'), 1)
  assert.equal(fakeEscrowControl.sent.filter((s) => s.op === 'authorize').length, 1)
})

test('two funds from the lock at the same moment authorize once', db, async () => {
  const t = clockNow()
  const code = await lockedRequest(t)
  // The yes without the lock step (as if the accept's own fund had not run yet).
  const [row] = await sql`select id from bookings where code = ${code}`
  await sql`update bookings set state = 'accepted', accepted_at = ${t}, due_at = ${new Date(t.getTime() + 10 * D)}, receiver = ${MAYA_WALLET}, reply_by = ${new Date(t.getTime() + PAY_MS)} where id = ${row.id}`
  const out = await Promise.all([fundFromLock(code, t), fundFromLock(code, t), fundFromLock(code, t)])
  assert.ok(out.some((x) => 'funded' in x), JSON.stringify(out))
  assert.equal(fakeEscrowControl.sent.filter((s) => s.op === 'authorize').length, 1)
  assert.equal((await getBooking(code))!.state, 'funded')
})

test('prepareLock refuses an unclaimed request and a creator with no saved wallet', db, async () => {
  const t = clockNow()
  const ghost = await person('fx-ghost', 'ghost_dev', null, false)
  const u = await seedRequest({ creatorId: ghost, founderId: tomId, now: t, unclaimed: true, format: 'post' })
  assert.ok('error' in (await prepareLock(u.code, TOM, t)))
  // Even with a wallet on the row, an unclaimed request never locks.
  await sql`update creators set payout_address = ${NEW_WALLET} where id = ${ghost}`
  assert.ok('error' in (await prepareLock(u.code, TOM, t)))
  const noWallet = await person('fx-lea', 'leapark', null, true)
  const r = await seedRequest({ creatorId: noWallet, founderId: tomId, now: t })
  assert.ok('error' in (await prepareLock(r.code, TOM, t)))
  // Someone else's request.
  const m = await seedRequest({ creatorId: mayaId, founderId: tomId, now: t })
  assert.deepEqual(await prepareLock(m.code, MAYA, t), { error: 'Booking not found.' })
  assert.equal((await getBooking(u.code))!.lock, null)
  assert.equal((await getBooking(r.code))!.lock, null)
})

test('submitLock after reply_by is refused', db, async () => {
  const t = clockNow()
  const r = await seedRequest({ creatorId: mayaId, founderId: tomId, now: t })
  assert.ok(!('error' in (await prepareLock(r.code, TOM, t))))
  assert.ok('error' in (await submitLock(r.code, TOM, PAYER, SIG, new Date(t.getTime() + REPLY_MS))))
  assert.equal((await getBooking(r.code))!.lock!.signature, null)
  // Bad payer and signature, as submitSignature.
  assert.deepEqual(await submitLock(r.code, TOM, '0x1234' as never, SIG, t), { error: "That wallet address isn't valid." })
  assert.deepEqual(await submitLock(r.code, TOM, PAYER, 'nope' as never, t), { error: "The signature isn't valid. Try again." })
  // Signed once only.
  assert.deepEqual(await submitLock(r.code, TOM, PAYER, SIG, t), { ok: true })
  assert.ok('error' in (await submitLock(r.code, TOM, PAYER, SIG, t)))
  assert.ok('error' in (await prepareLock(r.code, TOM, t)))
})

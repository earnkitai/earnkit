import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { zeroAddress } from 'viem'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getEscrow, EscrowError } from '../chain/escrow'
import { buildPaymentInfo } from '../chain/payment-info'
import { authorizeAndFund, FREE_USED, getBooking, settle } from './store'
import { preparePayment, submitSignature } from './pay'
import { seedAccept, seedRequest } from './test-seed'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const D = 24 * H
const M = 60_000
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const OTHER_PAYER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const NEW_WALLET = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65'
const SIG = `0x${'11'.repeat(65)}` as const
const MAYA = 'fx-maya'
const TOM = 'fx-tom'
const MISMATCH = { error: "The payment doesn't match this booking." }

async function person(xId: string, handle: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`
    insert into creators (x_user_id, handle, handle_lc, name, live, payout_address, price_post, price_video, price_podcast)
    values (${xId}, ${handle}, ${handle.toLowerCase()}, ${handle}, ${payout !== null}, ${payout}, 180, 540, 300) returning id`
  return Number(r.id)
}

const ops = (op: string) => fakeEscrowControl.calls.filter((c) => c.op === op).length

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

/** Tom's request to Maya ($540 unless priceCents), accepted at `t` (due t + 10d, pay by t + 48h). No payment built yet. */
async function accepted(t: Date, priceCents = 54000): Promise<string> {
  const r = await seedRequest({ creatorId: mayaId, founderId: tomId, now: t, priceCents })
  await seedAccept(r.code, MAYA, MAYA_WALLET, t)
  return r.code
}

/** A released booking of Tom's: his free first booking is used. */
async function spendFree() {
  await sql`
    insert into bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, fee_waived, state, salt, funded_at, released_at, closed_at)
    values (84532, 'spentfree2', ${mayaId}, ${tomId}, 'post', 'Earlier', 9500, 0, 9500, true, 'released', '1', now() - interval '20 days', now() - interval '10 days', now() - interval '10 days')`
}

async function prepared(code: string, t: Date) {
  const p = await preparePayment(code, TOM, t)
  assert.ok(!('error' in p), 'error' in p ? p.error : '')
  return p
}

test('pay twice authorizes once', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), { ok: true })
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), { ok: true })
  assert.equal(ops('authorize'), 1)
  const b = (await getBooking(code))!
  assert.equal(b.state, 'funded')
  assert.equal(b.payer, PAYER)
  assert.equal(b.paymentInfo!.payer, PAYER)
  assert.equal(b.paymentInfo!.receiver, MAYA_WALLET)
  assert.ok(b.authTx)
  assert.equal(b.replyBy, null)
})

test('submitSignature at the same moment runs one authorize', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  const results = await Promise.all([submitSignature(code, TOM, PAYER, SIG), submitSignature(code, TOM, PAYER, SIG)])
  for (const x of results) assert.ok('ok' in x || x.error === 'Busy. Try again in a moment.', JSON.stringify(x))
  assert.equal(ops('authorize'), 1)
  assert.equal((await getBooking(code))!.state, 'funded')
})

test('submitSignature refuses another founder, a bad payer or signature, and a second wallet', db, async () => {
  await person('fx-lea', 'leapark')
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  assert.deepEqual(await submitSignature(code, 'fx-lea', PAYER, SIG), { error: 'Booking not found.' })
  assert.deepEqual(await submitSignature('nosuchcode', TOM, PAYER, SIG), { error: 'Booking not found.' })
  assert.deepEqual(await submitSignature(code, TOM, '0x1234' as never, SIG), { error: "That wallet address isn't valid." })
  assert.deepEqual(await submitSignature(code, TOM, PAYER, 'nope' as never), { error: "The signature isn't valid. Try again." })
  assert.equal(ops('authorize'), 0)
  assert.equal((await getBooking(code))!.payer, null)
  // The first wallet that pays is the payer; another one is refused.
  fakeEscrowControl.failNext('authorize')
  assert.ok('error' in (await submitSignature(code, TOM, PAYER, SIG)))
  assert.deepEqual(await submitSignature(code, TOM, OTHER_PAYER, SIG), MISMATCH)
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), { ok: true })
  assert.equal((await getBooking(code))!.state, 'funded')
})

test('prepare twice returns the same typed data while signable; a new salt after it expires', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  const a = await prepared(code, t)
  assert.equal(a.paymentInfo.payer, zeroAddress)
  assert.equal(a.paymentInfo.receiver, MAYA_WALLET)
  assert.equal(a.chainId, 84532)
  const b = await prepared(code, new Date(t.getTime() + 20 * M))
  assert.deepEqual(b.typedData, a.typedData)
  assert.deepEqual(b.paymentInfo, a.paymentInfo)
  // A new salt once fewer than 2 minutes are left to sign.
  const later = new Date(t.getTime() + 28 * M + 30_000)
  const c = await prepared(code, later)
  assert.notEqual(c.paymentInfo.salt, a.paymentInfo.salt)
  assert.notDeepEqual(c.typedData, a.typedData)
  const row = (await getBooking(code))!
  assert.equal(row.payer, null)
  assert.equal(row.salt, c.paymentInfo.salt)
  assert.equal(row.paymentBuiltAt?.getTime(), later.getTime())
  assert.equal(ops('authorize'), 0)
})

test('M-4: a wallet set by a failed try is cleared by the next prepare, so another wallet can pay', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  const a = await prepared(code, t)
  fakeEscrowControl.failNext('authorize')
  assert.ok('error' in (await submitSignature(code, TOM, PAYER, SIG)))
  assert.equal((await getBooking(code))!.payer, PAYER)
  // Without a new prepare the other wallet is still refused.
  assert.deepEqual(await submitSignature(code, TOM, OTHER_PAYER, SIG), MISMATCH)
  const b = await prepared(code, new Date(t.getTime() + M))
  assert.notEqual(b.paymentInfo.salt, a.paymentInfo.salt)
  assert.equal((await getBooking(code))!.payer, null)
  assert.deepEqual(await submitSignature(code, TOM, OTHER_PAYER, SIG), { ok: true })
  const f = (await getBooking(code))!
  assert.equal(f.state, 'funded')
  assert.equal(f.payer, OTHER_PAYER)
  assert.equal(ops('authorize'), 2) // the refused try and the paid one
})

test('prepare: founder only, accepted only, the post date at least 24h out', db, async () => {
  await person('fx-lea', 'leapark')
  const t = clockNow()
  const code = await accepted(t)
  assert.deepEqual(await preparePayment(code, MAYA, t), { error: 'Booking not found.' })
  assert.deepEqual(await preparePayment(code, 'fx-lea', t), { error: 'Booking not found.' })
  assert.deepEqual(await preparePayment('nosuchcode', TOM, t), { error: 'Booking not found.' })
  const req = await seedRequest({ creatorId: mayaId, founderId: tomId, now: t })
  assert.deepEqual(await preparePayment(req.code, TOM, t), { error: "This booking can't take a payment now." })
  await sql`update bookings set due_at = ${new Date(t.getTime() + 23 * H)} where code = ${code}`
  assert.deepEqual(await preparePayment(code, TOM, t), { error: 'The post date is too close. Ask @maya_builds for a new one.' })
  assert.equal((await getBooking(code))!.paymentInfo, null)
})

test('signature submitted after the pay window lapses is refused before any authorize', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  // The founder signed in time, but the request lapsed before the signature reached us.
  const late = new Date(t.getTime() + 48 * H + M)
  const r = await authorizeAndFund(code, TOM, SIG, PAYER, late)
  assert.deepEqual(r, { error: 'The time to pay ran out. Send a new request.' })
  assert.equal(ops('authorize'), 0)
  assert.equal((await getBooking(code))!.state, 'lapsed')
  assert.deepEqual(await preparePayment(code, TOM, late), { error: 'The time to pay ran out. Send a new request.' })
})

test('I2: a row whose pay clock ran out (settle could not lapse it) is refused under the lock, no authorize', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  await sql`update bookings set payer = ${PAYER}, payment_info = jsonb_set(payment_info, '{payer}', to_jsonb(${PAYER}::text)) where code = ${code}`
  // The settle inside authorizeAndFund tries the lapse, but its void can't read the chain: the row stays accepted.
  fakeEscrowControl.failNext('state', new EscrowError('timeout', 'fake: state read'))
  const late = new Date(t.getTime() + 48 * H + M)
  const r = await authorizeAndFund(code, TOM, SIG, PAYER, late)
  assert.deepEqual(r, { error: 'The time to pay ran out. Send a new request.' })
  assert.equal(ops('authorize'), 0)
  assert.equal((await getBooking(code))!.state, 'accepted') // the next settle lapses it
  assert.equal((await settle(code, late)).state, 'lapsed')
})

test('lapsed with a held authorization voids it', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  await sql`update bookings set payer = ${PAYER}, payment_info = jsonb_set(payment_info, '{payer}', to_jsonb(${PAYER}::text)) where code = ${code}`
  const b = (await getBooking(code))!
  // Money held for this booking that never funded it (no landed authorize of ours in the outbox).
  fakeEscrowControl.force({ op: 'authorize', pi: b.paymentInfo!, signature: SIG })
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 540_000000n)
  const s = await settle(code, new Date(t.getTime() + 48 * H + M))
  assert.equal(s.state, 'lapsed')
  assert.ok(s.voidTx)
  assert.equal((await getEscrow().state(b.paymentInfo!)).capturable, 0n)
  assert.equal(fakeEscrowControl.balance(PAYER), 0n) // -540 held, +540 back
})

test('prepare: a stored payment the chain shows collected funds the row and answers Paid', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  await sql`update bookings set payer = ${PAYER}, payment_info = jsonb_set(payment_info, '{payer}', to_jsonb(${PAYER}::text)) where code = ${code}`
  fakeEscrowControl.force({ op: 'authorize', pi: (await getBooking(code))!.paymentInfo!, signature: SIG })
  assert.deepEqual(await preparePayment(code, TOM, new Date(t.getTime() + 5 * M)), { error: 'Paid. Refresh.' })
  assert.equal((await getBooking(code))!.state, 'funded')
  assert.equal(ops('authorize'), 0)
})

test('payout wallet changed after Accept: the PaymentInfo receiver is still the accepted one, authorize passes', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await sql`update creators set payout_address = ${NEW_WALLET} where x_user_id = ${MAYA}`
  const p = await prepared(code, t)
  assert.equal(p.paymentInfo.receiver, MAYA_WALLET)
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), { ok: true })
  assert.equal((await getBooking(code))!.state, 'funded')
})

test('a PaymentInfo tampered to the new payout wallet is refused', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  await sql`update creators set payout_address = ${NEW_WALLET} where x_user_id = ${MAYA}`
  await sql`update bookings set payment_info = jsonb_set(payment_info, '{receiver}', to_jsonb(${NEW_WALLET}::text)) where code = ${code}`
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), MISMATCH)
  assert.equal(ops('authorize'), 0)
})

test('fee: the first funded booking is waived (fee 0, maxFeeBps 0)', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  const p = await prepared(code, t)
  assert.equal(p.feeWaived, true)
  assert.equal(p.feeCents, 0)
  assert.equal(p.priceCents, 54000)
  assert.equal(p.totalCents, 54000)
  assert.equal(p.paymentInfo.maxFeeBps, 0)
  assert.equal(p.paymentInfo.maxAmount, '540000000')
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), { ok: true })
  const b = (await getBooking(code))!
  assert.equal(b.state, 'funded')
  assert.equal(b.feeWaived, true)
  assert.equal(b.feeCents, 0)
  assert.equal(b.totalCents, 54000)
})

test('fee: a second concurrent waived pay is refused with FREE_USED; its next prepare carries the fee', db, async () => {
  const t = clockNow()
  const a = await accepted(t)
  const b = await accepted(t)
  assert.equal((await prepared(a, t)).feeWaived, true)
  assert.equal((await prepared(b, t)).feeWaived, true)
  const results = await Promise.all([submitSignature(a, TOM, PAYER, SIG), submitSignature(b, TOM, PAYER, SIG)])
  const ok = results.filter((r) => 'ok' in r)
  assert.equal(ok.length, 1, JSON.stringify(results))
  assert.deepEqual(results.find((r) => 'error' in r), { error: FREE_USED })
  assert.equal(ops('authorize'), 1)
  const loser = 'error' in results[0] ? a : b
  const again = await prepared(loser, new Date(t.getTime() + M))
  assert.equal(again.feeWaived, false)
  assert.equal(again.feeCents, 5400)
  assert.equal(again.totalCents, 59400)
  assert.equal(again.paymentInfo.maxFeeBps, 1000)
  assert.deepEqual(await submitSignature(loser, TOM, PAYER, SIG), { ok: true })
  assert.equal((await getBooking(loser))!.totalCents, 59400)
})

test('fee: a $5 offer gives a $0.50 fee and passes the assert', db, async () => {
  await spendFree()
  const t = clockNow()
  const code = await accepted(t, 500)
  const p = await prepared(code, t)
  assert.equal(p.feeWaived, false)
  assert.equal(p.feeCents, 50)
  assert.equal(p.totalCents, 550)
  assert.equal(p.paymentInfo.maxAmount, '5500000')
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), { ok: true })
  assert.equal((await getBooking(code))!.state, 'funded')
})

test('fee: a stored fee that does not match the price is refused (the 10% assert)', db, async () => {
  await spendFree()
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  // The fee folded into the price: the total (and so the PaymentInfo) still matches, but fee != round(price x 10%).
  await sql`update bookings set price_cents = 59400, fee_cents = 0 where code = ${code}`
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), MISMATCH)
  assert.equal(ops('authorize'), 0)
})

test('authorize in flight at the deadline funds when it lands (clocks wait on pending_tx)', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), { error: 'A payment is still confirming. Try again in a moment.' })
  const late = new Date(t.getTime() + 49 * H)
  const mid = await settle(code, late)
  assert.equal(mid.state, 'accepted')
  assert.ok(mid.pendingTx)
  fakeEscrowControl.mineNext()
  const s = await settle(code, late)
  assert.equal(s.state, 'funded')
  assert.equal(s.fundedAt?.getTime(), late.getTime())
  assert.equal(ops('void'), 0)
})

test('the pay-window line for a PaymentInfo built by hand is still checked (no fee rows trusted from the client)', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  // A PaymentInfo with a longer signing window than policy is refused.
  const b = (await getBooking(code))!
  const pi = buildPaymentInfo({ payer: zeroAddress, receiver: MAYA_WALLET, totalCents: 54000, salt: BigInt(b.salt!), now: new Date(t.getTime() + H), maxFeeBps: 0 })
  const stored = { ...pi, maxAmount: pi.maxAmount.toString(), salt: pi.salt.toString() }
  await sql`update bookings set payment_info = ${sql.json(stored as never)} where code = ${code}`
  assert.deepEqual(await submitSignature(code, TOM, PAYER, SIG), MISMATCH)
  assert.equal(ops('authorize'), 0)
})

test('a stranger with the code is refused before anything settles or reads the chain', db, async () => {
  await person('fx-lea', 'leapark')
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  await sql`update bookings set payer = ${PAYER}, payment_info = jsonb_set(payment_info, '{payer}', to_jsonb(${PAYER}::text)) where code = ${code}`
  // Past reply_by: any settle would lapse the row (and its void would read the chain).
  fakeEscrowControl.failNext('state', new EscrowError('timeout', 'fake: no chain read expected'), 99)
  const late = new Date(t.getTime() + 49 * H)
  const before = (await getBooking(code))!
  assert.deepEqual(await preparePayment(code, 'fx-lea', late), { error: 'Booking not found.' })
  assert.deepEqual(await preparePayment(code, 'fx-nobody', late), { error: 'Booking not found.' })
  assert.deepEqual(await submitSignature(code, 'fx-lea', PAYER, SIG), { error: 'Booking not found.' })
  const after = (await getBooking(code))!
  assert.equal(after.state, 'accepted')
  assert.equal(after.updatedAt.getTime(), before.updatedAt.getTime())
  const [ev] = await sql`select count(*)::int as n from booking_events where booking_id = ${after.id} and kind in ('effect_failed', 'lapsed', 'clock')`
  assert.equal(ev.n, 0)
  // The founder's own call settles: the clock runs (its void can't read the chain yet, so it stays accepted and records the failure).
  assert.deepEqual(await preparePayment(code, TOM, late), { error: 'The time to pay ran out. Send a new request.' })
  const [ev2] = await sql`select count(*)::int as n from booking_events where booking_id = ${after.id} and kind = 'effect_failed'`
  assert.equal(ev2.n, 1)
  fakeEscrowControl.reset()
})

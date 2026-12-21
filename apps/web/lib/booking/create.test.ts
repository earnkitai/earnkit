import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getBooking } from './store'
import { bookPerMinute, submitSignature } from './create'
import { seedAccept, seedPayment, seedRequest } from './test-seed'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const OTHER_PAYER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const SIG = `0x${'11'.repeat(65)}` as const
const MAYA = 'fx-maya'
const TOM = 'fx-tom'

async function person(xId: string, handle: string, o: { live?: boolean; payout?: string | null; video?: number | null } = {}) {
  await sql`
    insert into creators (x_user_id, handle, handle_lc, name, live, payout_address, price_post, price_video, price_podcast)
    values (${xId}, ${handle}, ${handle.toLowerCase()}, ${handle}, ${o.live ?? false}, ${o.payout ?? null}, 180, ${o.video === undefined ? 540 : o.video}, 300)`
}

const authorizes = () => fakeEscrowControl.calls.filter((c) => c.op === 'authorize').length

beforeEach(async () => {
  if (!run) return
  await migrate()
  await resetKitForTests()
  fakeEscrowControl.reset()
  await person(MAYA, 'maya_builds', { live: true, payout: MAYA_WALLET })
  await person(TOM, 'devtom')
})

after(async () => {
  await sql.end()
})

/** Tom's request to Maya, accepted, with the PaymentInfo built (payer not set yet). */
async function acceptedRequest(): Promise<{ code: string }> {
  const [m] = await sql`select id from creators where x_user_id = ${MAYA}`
  const [t] = await sql`select id from creators where x_user_id = ${TOM}`
  const now = new Date()
  const r = await seedRequest({ creatorId: Number(m.id), founderId: Number(t.id), now })
  await seedAccept(r.code, MAYA, MAYA_WALLET, now)
  await seedPayment(r.code, now)
  return { code: r.code }
}

test('submitSignature funds through authorizeAndFund; twice runs one authorize', db, async () => {
  const r = await acceptedRequest()
  assert.deepEqual(await submitSignature(r.code, TOM, PAYER, SIG), { ok: true })
  assert.deepEqual(await submitSignature(r.code, TOM, PAYER, SIG), { ok: true })
  assert.equal(authorizes(), 1)
  const b = (await getBooking(r.code))!
  assert.equal(b.state, 'funded')
  assert.equal(b.payer!.toLowerCase(), PAYER.toLowerCase())
  assert.equal(b.paymentInfo!.payer.toLowerCase(), PAYER.toLowerCase())
  assert.ok(b.authTx)
  assert.equal(b.replyBy, null)
  assert.ok(b.dueAt)
})

test('submitSignature at the same moment runs one authorize', db, async () => {
  const r = await acceptedRequest()
  const results = await Promise.all([submitSignature(r.code, TOM, PAYER, SIG), submitSignature(r.code, TOM, PAYER, SIG)])
  for (const x of results) assert.ok('ok' in x || x.error === 'Busy. Try again in a moment.', JSON.stringify(x))
  assert.equal(authorizes(), 1)
  assert.equal((await getBooking(r.code))!.state, 'funded')
})

test('submitSignature refuses another founder, a bad payer or signature, and a second wallet', db, async () => {
  await person('fx-lea', 'leapark')
  const r = await acceptedRequest()
  assert.deepEqual(await submitSignature(r.code, 'fx-lea', PAYER, SIG), { error: 'Booking not found.' })
  assert.deepEqual(await submitSignature('nosuchcode', TOM, PAYER, SIG), { error: 'Booking not found.' })
  assert.deepEqual(await submitSignature(r.code, TOM, '0x1234' as never, SIG), { error: "That wallet address isn't valid." })
  assert.deepEqual(await submitSignature(r.code, TOM, PAYER, 'nope' as never), { error: "The signature isn't valid. Try again." })
  assert.equal(authorizes(), 0)
  assert.equal((await getBooking(r.code))!.payer, null)
  // The first wallet that pays is the payer; another one is refused.
  fakeEscrowControl.failNext('authorize')
  assert.ok('error' in (await submitSignature(r.code, TOM, PAYER, SIG)))
  assert.deepEqual(await submitSignature(r.code, TOM, OTHER_PAYER, SIG), { error: "The payment doesn't match this booking." })
  assert.deepEqual(await submitSignature(r.code, TOM, PAYER, SIG), { ok: true })
  assert.equal((await getBooking(r.code))!.state, 'funded')
})

test('6a M6: KIT_BOOK_PER_MINUTE is honoured outside production only', () => {
  assert.equal(bookPerMinute({ KIT_BOOK_PER_MINUTE: '100', NODE_ENV: 'test' }), 100)
  assert.equal(bookPerMinute({ KIT_BOOK_PER_MINUTE: '100', NODE_ENV: 'production' }), 10)
  assert.equal(bookPerMinute({ NODE_ENV: 'development' }), 10)
  for (const bad of ['0', '-3', '2.5', 'abc', '']) assert.equal(bookPerMinute({ KIT_BOOK_PER_MINUTE: bad, NODE_ENV: 'test' }), 10, bad)
})

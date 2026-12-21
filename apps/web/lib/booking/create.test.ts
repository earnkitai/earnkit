import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { zeroAddress } from 'viem'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { chainConfig } from '../chain/config'
import { paymentInfoHash, withZeroPayer } from '../chain/payment-info'
import { getBooking } from './store'
import { bookPerMinute, createBooking, submitSignature } from './create'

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

/** Tom already had a booking reach funded, so the fee applies (his first one is free: change.test.ts). */
async function spentFreeBooking() {
  await sql`
    insert into bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, fee_waived, state, salt, funded_at, closed_at)
    select 84532, 'spentfree2', m.id, t.id, 'post', 'Earlier', 18000, 0, 18000, true, 'released', '1', now() - interval '20 days', now() - interval '10 days'
    from creators m, creators t where m.x_user_id = ${MAYA} and t.x_user_id = ${TOM}`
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

test('createBooking refuses: yourself, not live, no payout, unknown format, empty or long brief, non-https link', db, async () => {
  await person('fx-lea', 'leapark', { live: true, payout: MAYA_WALLET })
  await person('fx-hidden', 'hidden_one', { live: false, payout: MAYA_WALLET })
  await person('fx-nopay', 'nopay', { live: true, payout: null })
  assert.deepEqual(await createBooking('fx-lea', 'leapark', 'video', 'Hi'), { error: "You can't book yourself." })
  assert.deepEqual(await createBooking(TOM, 'hidden_one', 'video', 'Hi'), { error: "They aren't taking bookings." })
  assert.deepEqual(await createBooking(TOM, 'nobody_here', 'video', 'Hi'), { error: "They aren't taking bookings." })
  assert.deepEqual(await createBooking(TOM, 'nopay', 'video', 'Hi'), { error: "They can't take bookings yet." })
  assert.deepEqual(await createBooking(TOM, 'maya_builds', 'reel', 'Hi'), { error: 'Pick a format.' })
  assert.deepEqual(await createBooking(TOM, 'maya_builds', 'video', '   '), { error: 'Add a brief.' })
  assert.deepEqual(await createBooking(TOM, 'maya_builds', 'video', 'x'.repeat(1001)), { error: 'Keep the brief under 1,000 characters.' })
  for (const link of ['http://draftbase.app', 'javascript:alert(1)', 'draftbase', 'https://user:pw@draftbase.app'])
    assert.deepEqual(await createBooking(TOM, 'maya_builds', 'video', 'Hi', link), { error: 'Use an https link.' }, link)
  assert.deepEqual(await createBooking('fx-nobody', 'maya_builds', 'video', 'Hi'), { error: 'Sign in again.' })
  const [{ n }] = await sql`select count(*)::int as n from bookings`
  assert.equal(n, 0)
})

test('createBooking takes the price from the DB, stores the PaymentInfo built with the insert clock, payer zero', db, async () => {
  await spentFreeBooking()
  const r = await createBooking(TOM, 'maya_builds', 'video', ' Show how Draftbase works. ')
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  const b = (await getBooking(r.code))!
  assert.equal(b.state, 'pending')
  assert.equal(b.priceCents, 54000)
  assert.equal(b.feeCents, 5400)
  assert.equal(b.totalCents, 59400)
  assert.equal(b.brief, 'Show how Draftbase works.')
  assert.equal(b.payer, null)
  const pi = b.paymentInfo!
  assert.equal(pi.payer, zeroAddress)
  assert.equal(pi.receiver.toLowerCase(), MAYA_WALLET.toLowerCase())
  assert.equal(pi.maxAmount, 594_000_000n)
  assert.equal(pi.maxFeeBps, 1000)
  assert.equal(b.feeWaived, false)
  assert.equal(pi.salt.toString(), b.salt)
  assert.equal(pi.preApprovalExpiry, Math.floor(b.createdAt.getTime() / 1000) + 30 * 60)
  // What goes back to the client matches what was stored (bigints as strings).
  assert.equal(r.paymentInfo.maxAmount, '594000000')
  assert.equal(r.typedData.message.value, '594000000')
  assert.equal(r.typedData.message.from, zeroAddress)
  assert.equal(r.typedData.message.validBefore, String(pi.preApprovalExpiry))
  assert.equal(r.typedData.message.nonce, paymentInfoHash(withZeroPayer(pi), chainConfig().chainId))
  assert.equal(r.typedData.domain.name, chainConfig().usdcDomainName)
  assert.equal(r.typedData.message.to, chainConfig().collector)

  // The creator changes the price: a new booking takes the new one (the client never sends a price).
  await sql`update creators set price_video = 600 where x_user_id = ${MAYA}`
  const r2 = await createBooking(TOM, 'maya_builds', 'video', 'Again')
  assert.ok(!('error' in r2))
  assert.equal((await getBooking(r2.code))!.totalCents, 66000)
  // An unset price comes from reach, as the page shows it.
  await sql`update creators set price_video = null where x_user_id = ${MAYA}`
  const r3 = await createBooking(TOM, 'maya_builds', 'video', 'Default')
  assert.ok(!('error' in r3))
  assert.ok((await getBooking(r3.code))!.priceCents > 0)
})

test('createBooking sets go_code only when a link is given; saves an email when given', db, async () => {
  const none = await createBooking(TOM, 'maya_builds', 'post', 'No link')
  assert.ok(!('error' in none))
  assert.equal((await getBooking(none.code))!.goCode, null)
  const linked = await createBooking(TOM, 'maya_builds', 'post', 'With link', 'https://draftbase.app/launch', 'Tom@Draftbase.APP')
  assert.ok(!('error' in linked))
  const b = (await getBooking(linked.code))!
  assert.equal(b.link, 'https://draftbase.app/launch')
  assert.match(b.goCode!, /^[a-z2-7]{10}$/)
  assert.notEqual(b.goCode, b.code)
  const [c] = await sql`select email from creators where x_user_id = ${TOM}`
  assert.equal(c.email, 'Tom@draftbase.app')
  assert.deepEqual(await createBooking(TOM, 'maya_builds', 'post', 'Bad email', undefined, 'nope'), { error: "That isn't an email address." })
})

test('createBooking caps open payments per founder', db, async () => {
  for (let i = 0; i < 5; i++) assert.ok(!('error' in (await createBooking(TOM, 'maya_builds', 'post', `Try ${i}`))))
  assert.deepEqual(await createBooking(TOM, 'maya_builds', 'post', 'One more'), { error: 'Too many open payments. Try again in a few minutes.' })
})

test('submitSignature funds through authorizeAndFund; twice runs one authorize', db, async () => {
  const r = await createBooking(TOM, 'maya_builds', 'video', 'Show the app')
  assert.ok(!('error' in r))
  assert.deepEqual(await submitSignature(r.code, TOM, PAYER, SIG), { ok: true })
  assert.deepEqual(await submitSignature(r.code, TOM, PAYER, SIG), { ok: true })
  assert.equal(authorizes(), 1)
  const b = (await getBooking(r.code))!
  assert.equal(b.state, 'funded')
  assert.equal(b.payer!.toLowerCase(), PAYER.toLowerCase())
  assert.equal(b.paymentInfo!.payer.toLowerCase(), PAYER.toLowerCase())
  assert.ok(b.authTx)
  assert.ok(b.replyBy && b.dueAt)
})

test('submitSignature at the same moment runs one authorize', db, async () => {
  const r = await createBooking(TOM, 'maya_builds', 'video', 'Show the app')
  assert.ok(!('error' in r))
  const results = await Promise.all([submitSignature(r.code, TOM, PAYER, SIG), submitSignature(r.code, TOM, PAYER, SIG)])
  for (const x of results) assert.ok('ok' in x || x.error === 'Busy. Try again in a moment.', JSON.stringify(x))
  assert.equal(authorizes(), 1)
  assert.equal((await getBooking(r.code))!.state, 'funded')
})

test('submitSignature refuses another founder, a bad payer or signature, and a second wallet', db, async () => {
  await person('fx-lea', 'leapark')
  const r = await createBooking(TOM, 'maya_builds', 'video', 'Show the app')
  assert.ok(!('error' in r))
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

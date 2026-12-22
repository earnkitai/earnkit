import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { act, authorizeAndFund, getBooking } from './store'
import { seedAccept, seedPayment, seedRequest } from './test-seed'
import type { Booking } from './machine'
import { flagBooking, FLAG_LABELS } from './flag'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const MAYA = 'fx-maya'
const TOM = 'fx-tom'

async function person(xId: string, handle: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, payout_address) values (${xId}, ${handle}, ${handle.toLowerCase()}, ${handle}, ${payout}) returning id`
  return Number(r.id)
}

/** Requested at t, yes and paid at t + 1h, live at t + 3h: payout (flag_by) at t + 27h. */
async function live(t: Date): Promise<Booking> {
  const creatorId = await person(MAYA, 'maya_builds', WALLET)
  const founderId = await person(TOM, 'devtom')
  const yes = new Date(t.getTime() + H)
  const b = await seedRequest({ creatorId, founderId, now: t })
  await seedAccept(b.code, MAYA, WALLET, yes)
  await seedPayment(b.code, yes, { payer: PAYER })
  const f = await authorizeAndFund(b.code, TOM, '0x1234', PAYER, yes)
  assert.ok(!('error' in f), 'error' in f ? f.error : '')
  const l = await act(b.code, { xUserId: MAYA }, 'live', { liveUrl: 'https://x.com/maya_builds/status/1870000000000000001', postId: '1870000000000000001' }, new Date(t.getTime() + 3 * H))
  assert.ok(!('error' in l), 'error' in l ? l.error : '')
  return l
}

beforeEach(async () => {
  fakeEscrowControl.reset()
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

test('the four reasons, as shown; no taste reason exists', () => {
  assert.deepEqual(FLAG_LABELS, [
    { key: 'deleted', label: 'Deleted' },
    { key: 'missing_must_have', label: 'Missing a must-have' },
    { key: 'wrong_account', label: 'Wrong account' },
    { key: 'broke_must_have', label: 'Broke a written must-have' },
  ])
})

test('flagBooking: the founder flags a live booking before flag_by, with a reason and an optional note', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const r = await flagBooking(b.code, TOM, 'missing_must_have', '  The tag is missing.  ', new Date(t.getTime() + 4 * H))
  assert.deepEqual(r, { ok: true })
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'flagged')
  assert.equal(s.flagReason, 'missing_must_have')
  assert.equal(s.flagNote, 'The tag is missing.')
})

test('flagBooking: no note is fine', db, async () => {
  const t = clockNow()
  const b = await live(t)
  assert.deepEqual(await flagBooking(b.code, TOM, 'deleted', undefined, new Date(t.getTime() + 4 * H)), { ok: true })
  const s = (await getBooking(b.code))!
  assert.equal(s.flagReason, 'deleted')
  assert.equal(s.flagNote, null)
})

test('flagBooking refuses after flag_by, and reads nothing from X', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const before = Number((await sql`select coalesce(sum(usd), 0) as usd from x_spend`)[0].usd)
  assert.deepEqual(await flagBooking(b.code, TOM, 'deleted', undefined, b.flagBy!), { error: 'The 24 hours to flag this have passed.' })
  assert.deepEqual(await flagBooking(b.code, TOM, 'deleted', undefined, new Date(b.flagBy!.getTime() + 5 * H)), { error: 'The 24 hours to flag this have passed.' })
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'live')
  assert.equal(s.postRecheckedAt, null)
  assert.equal(Number((await sql`select coalesce(sum(usd), 0) as usd from x_spend`)[0].usd), before)
})

test('flagBooking refuses an unknown reason, a taste reason and a note over 500', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const at = new Date(t.getTime() + 4 * H)
  for (const bad of ['taste', 'other', '', 'DELETED', undefined, null, 3]) assert.deepEqual(await flagBooking(b.code, TOM, bad as never, undefined, at), { error: 'Pick what is wrong.' }, String(bad))
  assert.deepEqual(await flagBooking(b.code, TOM, 'deleted', 'x'.repeat(501), at), { error: 'Keep the note under 500 characters.' })
  assert.equal((await getBooking(b.code))!.state, 'live')
})

test('flagBooking refuses the creator, a stranger and an unknown code, without settling', db, async () => {
  const t = clockNow()
  const b = await live(t)
  await person('fx-ana', 'ana_ships')
  const at = new Date(t.getTime() + 4 * H)
  assert.deepEqual(await flagBooking(b.code, MAYA, 'deleted', undefined, at), { error: "You can't do that on this booking." })
  assert.deepEqual(await flagBooking(b.code, 'fx-ana', 'deleted', undefined, at), { error: "You can't do that on this booking." })
  assert.deepEqual(await flagBooking(b.code, 'fx-nobody', 'deleted', undefined, at), { error: "You can't do that on this booking." })
  assert.deepEqual(await flagBooking('aaaaaaaaaa', TOM, 'deleted', undefined, at), { error: "You can't do that on this booking." })
  // A stranger past flag_by triggers no settle (no re-read, no move).
  assert.deepEqual(await flagBooking(b.code, 'fx-ana', 'deleted', undefined, new Date(b.flagBy!.getTime() + H)), { error: "You can't do that on this booking." })
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'live')
  assert.equal(s.postRecheckedAt, null)
})

test('flagBooking refuses a booking that is not live', db, async () => {
  const t = clockNow()
  const b = await live(t)
  assert.deepEqual(await flagBooking(b.code, TOM, 'deleted', undefined, new Date(t.getTime() + 4 * H)), { ok: true })
  assert.deepEqual(await flagBooking(b.code, TOM, 'deleted', undefined, new Date(t.getTime() + 5 * H)), { error: "This booking can't do that now." })
})

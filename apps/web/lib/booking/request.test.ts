import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { act, getBooking } from './store'
import { cleanTag, createRequest, MAX_BRIEF } from './request'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const MAYA = 'fx-maya'
const TOM = 'fx-tom'
const D = 24 * 3600_000
const NOW = new Date('2026-12-21T10:00:00Z')
const DAY = (n: number) => new Date(NOW.getTime() + n * D).toISOString().slice(0, 10)

async function person(xId: string, handle: string, o: { live?: boolean; followers?: number | null; verified?: boolean | null; rule?: string; min?: number; formats?: string[]; wontDo?: string } = {}) {
  await sql`
    insert into creators (x_user_id, handle, handle_lc, name, live, price_post, price_video, price_podcast, x_followers, x_verified, request_rule, request_min_followers, formats_on)
    values (${xId}, ${handle}, ${handle.toLowerCase()}, ${handle}, ${o.live ?? false}, 180, 540, 300, ${o.followers === undefined ? 5000 : o.followers},
      ${o.verified === undefined ? false : o.verified}, ${o.rule ?? 'anyone'}, ${o.min ?? null}, ${o.formats ?? ['post', 'video', 'podcast']})`
}

const good = { handle: 'maya_builds', format: 'video', brief: 'Show Draftbase', offerCents: 54000, preferredAt: DAY(10) }
const req = (o: Record<string, unknown> = {}) => createRequest(TOM, { ...good, ...o } as never, NOW)
const refused = async (o: Record<string, unknown>, line: string) => assert.deepEqual(await req(o), { error: line })

beforeEach(async () => {
  if (!run) return
  await migrate()
  await resetKitForTests()
  fakeEscrowControl.reset()
  await person(MAYA, 'maya_builds', { live: true })
  await person(TOM, 'devtom')
})

after(async () => {
  await sql.end()
})

test('cleanTag strips @ and takes 1 to 15 of A-Za-z0-9_', () => {
  assert.equal(cleanTag('@draftbase'), 'draftbase')
  assert.equal(cleanTag('  Draftbase '), 'Draftbase')
  assert.equal(cleanTag(''), null)
  assert.equal(cleanTag(undefined), null)
  assert.deepEqual(cleanTag('has space'), { error: 'Use an X handle, like @draftbase.' })
  assert.deepEqual(cleanTag('a'.repeat(16)), { error: 'Use an X handle, like @draftbase.' })
})

test('the row: requested, offer, link, tag, date, reply_by +72h, no payment info, no escrow call', db, async () => {
  const r = await req({ mustLink: 'https://draftbase.com/launch', mustTag: '@draftbase', offerCents: 50000 })
  assert.ok('code' in r)
  const b = (await getBooking((r as { code: string }).code))!
  assert.equal(b.state, 'requested')
  assert.equal(b.priceCents, 50000)
  assert.equal(b.link, 'https://draftbase.com/launch')
  assert.equal(b.mustTag, 'draftbase')
  assert.equal(b.preferredAt?.toISOString().slice(0, 10), DAY(10))
  assert.equal(b.replyBy?.getTime(), NOW.getTime() + 72 * 3600_000)
  const [row] = await sql`select payment_info, salt from bookings where code = ${(r as { code: string }).code}`
  assert.equal(row.payment_info, null)
  assert.equal(fakeEscrowControl.calls.length, 0)
})

test('refusals, one line each', db, async () => {
  await refused({ format: 'nope' }, "@maya_builds doesn't take that.")
  await sql`update creators set formats_on = '{post,video}' where handle_lc = 'maya_builds'`
  await refused({ format: 'podcast' }, "@maya_builds doesn't take podcasts.")
  await refused({ brief: '   ' }, 'Add a brief.')
  await refused({ brief: 'x'.repeat(MAX_BRIEF + 1) }, 'Keep the brief under 1,000 characters.')
  await refused({ offerCents: 99 }, 'Offer at least $1.')
  await refused({ offerCents: 150.5 }, 'Offer at least $1.')
  await refused({ offerCents: undefined }, 'Offer at least $1.')
  await refused({ offerCents: '54000' }, 'Offer at least $1.')
  await refused({ preferredAt: DAY(0) }, 'Pick a date at least 3 days out.')
  await refused({ preferredAt: 'soon' }, 'Pick a date.')
  await refused({ mustLink: 'http://x.com' }, 'Use an https link.')
  await refused({ mustTag: 'no way' }, 'Use an X handle, like @draftbase.')
  assert.deepEqual(await createRequest('nobody', good, NOW), { error: 'Sign in again.' })
  assert.deepEqual(await createRequest(MAYA, good, NOW), { error: "You can't request yourself." })
  await sql`update creators set live = false where handle_lc = 'maya_builds'`
  await refused({}, "@maya_builds isn't taking requests.")
  assert.equal((await sql`select 1 from bookings`).length, 0)
})

test('a missing or bad offer never falls back to a client price', db, async () => {
  for (const offerCents of [undefined, null, NaN, 0, -5000, Infinity]) assert.deepEqual(await req({ offerCents }), { error: 'Offer at least $1.' })
  assert.equal((await sql`select 1 from bookings`).length, 0)
})

test('the creator rule is checked on the server', db, async () => {
  await sql`update creators set request_rule = 'min_followers', request_min_followers = 1000 where handle_lc = 'maya_builds'`
  await sql`update creators set x_followers = 500 where x_user_id = ${TOM}`
  await refused({}, '@maya_builds takes requests from accounts with 1,000+ followers.')
  await sql`update creators set x_followers = null where x_user_id = ${TOM}`
  await refused({}, 'Sign in with X again so we can check your account.')
  await sql`update creators set x_followers = 1000 where x_user_id = ${TOM}`
  assert.ok('code' in (await req()))
})

test('verified rule refuses an unverified founder', db, async () => {
  await sql`update creators set request_rule = 'verified' where handle_lc = 'maya_builds'`
  await refused({}, 'Only verified X accounts can request @maya_builds.')
  await sql`update creators set x_verified = true where x_user_id = ${TOM}`
  assert.ok('code' in (await req()))
})

test('a format the creator turned off is refused even when the sheet is bypassed', db, async () => {
  await sql`update creators set formats_on = '{post}' where handle_lc = 'maya_builds'`
  await refused({ format: 'video' }, "@maya_builds doesn't take videos.")
  assert.ok('code' in (await req({ format: 'post', preferredAt: DAY(8) })))
})

test('a 4th open request is refused; after a decline a new one is accepted', db, async () => {
  const codes: string[] = []
  for (let i = 0; i < 3; i++) {
    const r = await req()
    assert.ok('code' in r)
    codes.push((r as { code: string }).code)
  }
  await refused({}, 'You have 3 open requests to @maya_builds. Wait for an answer.')
  assert.deepEqual(await act(codes[0], { xUserId: MAYA }, 'decline', { reason: 'Not now' }, NOW).then((x) => ('error' in x ? x : { ok: true })), { ok: true })
  assert.ok('code' in (await req()))
})

test('the founder email is saved when given', db, async () => {
  await req({ email: 'tom@example.com' })
  const [t] = await sql`select email from creators where x_user_id = ${TOM}`
  assert.equal(t.email, 'tom@example.com')
})

test('five concurrent sends from one founder: exactly 3 rows, 2 refused with the cap error', db, async () => {
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => req()))
  const ok = rs.filter((r) => 'code' in r)
  const no = rs.filter((r) => 'error' in r)
  assert.equal(ok.length, 3)
  assert.equal(no.length, 2)
  for (const r of no) assert.deepEqual(r, { error: 'You have 3 open requests to @maya_builds. Wait for an answer.' })
  assert.equal((await sql`select 1 from bookings`).length, 3)
})

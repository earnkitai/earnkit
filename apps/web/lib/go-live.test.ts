import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from './db'
import { isTestDb, resetKitForTests } from './test-db'
import { goLiveChecked } from './go-live'
import { NEED_POST_PRICE } from './prices'
import { fixtureProvider } from './x/fixture'
import type { XProvider } from './x/provider'

const run = isTestDb()
const db = { skip: !run }
const DEAD = '0x000000000000000000000000000000000000dEaD'
const PRICES = { post: 180, video: 540, podcast: 300, quote: 90 }

async function creator(handle: string) {
  await sql`insert into creators (x_user_id, handle, handle_lc, name) values (${`fx-${handle}`}, ${handle}, ${handle}, ${handle})`
}
const live = async (id: string) => (await sql`select live from creators where x_user_id = ${id}`)[0]?.live

beforeEach(async () => {
  delete process.env.KIT_X_MONTHLY_CAP_USD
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

test('go live: a protected account is refused on the server and stays off', db, async () => {
  await creator('locked_acct')
  const r = await goLiveChecked('fx-locked_acct', PRICES, DEAD, null, { provider: fixtureProvider })
  assert.ok('error' in r)
  assert.match(r.error, /private/)
  assert.equal(await live('fx-locked_acct'), false)
})

test('go live: unknown account, X errors and paused lookups are refused', db, async () => {
  assert.ok('error' in (await goLiveChecked('fx-nobody', PRICES, DEAD, null, { provider: fixtureProvider })))
  await creator('devtom')
  const boom: XProvider = { userByHandle: async () => { throw new Error('x down') }, recentPosts: async () => [], tweetById: fixtureProvider.tweetById }
  assert.ok('error' in (await goLiveChecked('fx-devtom', PRICES, DEAD, null, { provider: boom })))
  const paused: XProvider = { ...fixtureProvider, ready: () => false }
  const p = await goLiveChecked('fx-devtom', PRICES, DEAD, null, { provider: paused })
  assert.ok('error' in p && /paused/.test(p.error))
  process.env.KIT_X_MONTHLY_CAP_USD = '0'
  assert.ok('error' in (await goLiveChecked('fx-devtom', PRICES, DEAD, null, { provider: fixtureProvider })))
  assert.equal(await live('fx-devtom'), false)
})

test('go live: claimable and too_few_posts go live; a live member may update', db, async () => {
  await creator('maya_builds')
  assert.deepEqual(await goLiveChecked('fx-maya_builds', PRICES, DEAD, null, { provider: fixtureProvider }), { ok: true })
  assert.equal(await live('fx-maya_builds'), true)
  assert.deepEqual(await goLiveChecked('fx-maya_builds', PRICES, DEAD, null, { provider: fixtureProvider }), { ok: true })
  await creator('few_posts')
  assert.deepEqual(await goLiveChecked('fx-few_posts', { post: 20, video: 60, podcast: 35, quote: 10 }, DEAD, null, { provider: fixtureProvider }), { ok: true })
  assert.equal(await live('fx-few_posts'), true)
})

test('go live: only a post price is needed, with too few posts too; none is refused', db, async () => {
  await creator('few_posts')
  assert.deepEqual(await goLiveChecked('fx-few_posts', { video: 400 }, undefined, null, { provider: fixtureProvider }), { error: NEED_POST_PRICE })
  assert.equal(await live('fx-few_posts'), false)
  assert.deepEqual(await goLiveChecked('fx-few_posts', { post: 275 }, undefined, null, { provider: fixtureProvider }), { ok: true })
  const [c] = await sql`select live, formats_on, price_post, price_video from creators where x_user_id = 'fx-few_posts'`
  assert.deepEqual({ ...c }, { live: true, formats_on: ['post'], price_post: 275, price_video: null })
})

test('go live: prices and no payout makes the creator live', db, async () => {
  await creator('maya_builds')
  assert.deepEqual(await goLiveChecked('fx-maya_builds', PRICES, undefined, null, { provider: fixtureProvider }), { ok: true })
  assert.equal(await live('fx-maya_builds'), true)
  const [c] = await sql`select payout_address, price_post from creators where x_user_id = 'fx-maya_builds'`
  assert.equal(c.payout_address, null)
  assert.equal(c.price_post, 180)
})

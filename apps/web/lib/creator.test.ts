import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from './db'
import { isTestDb, resetKitForTests } from './test-db'
import { creatorByXUserId, goLiveFor, liveCreatorByHandle, orderedFormats } from './creator'

const run = isTestDb()
const db = { skip: !run }
const DEAD = '0x000000000000000000000000000000000000dEaD'

beforeEach(async () => {
  if (!run) return
  await migrate()
  await resetKitForTests()
  await sql`insert into creators (x_user_id, handle, handle_lc, name) values ('u1', 'Maya_Builds', 'maya_builds', 'Maya Chen')`
  await sql`insert into x_profiles (x_user_id, handle_lc, typical_reach, topics, fetched_at)
    values ('u1', 'maya_builds', 38200, ${['AI', 'Dev tools']}, now())`
})
after(async () => {
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

test('goLiveFor sets clamped prices, checksummed payout, live, and copies topics', db, async () => {
  const r = await goLiveFor('u1', { post: 180.6, video: -4, podcast: 1e9, quote: 3 }, DEAD.toLowerCase())
  assert.deepEqual(r, { ok: true })
  const [c] = await sql`select * from creators where x_user_id = 'u1'`
  assert.equal(c.live, true)
  assert.deepEqual([c.price_post, c.price_video, c.price_podcast, c.price_quote, c.price_reply], [181, 20, 100000, 10, null])
  assert.equal(c.payout_address, DEAD)
  assert.deepEqual(c.topics, ['AI', 'Dev tools'])
  const s = await creatorByXUserId('u1')
  assert.equal(s?.live, true)
  assert.equal(s?.handle, 'Maya_Builds')
  assert.equal(s?.pricePost, 181)
})

test('goLiveFor keeps the stored price of a format that is not sent, and an unset one stays unset', db, async () => {
  await sql`update creators set price_post = 180, price_video = 540, price_quote = 45, price_reply = 7 where x_user_id = 'u1'`
  assert.deepEqual(await goLiveFor('u1', { post: 200 }), { ok: true })
  const [c] = await sql`select price_post, price_video, price_podcast, price_quote, price_reply from creators where x_user_id = 'u1'`
  assert.deepEqual({ ...c }, { price_post: 200, price_video: 540, price_podcast: null, price_quote: 45, price_reply: 7 })
})

test('creatorByXUserId: an unset post price is the default from reach, not a flat $20', db, async () => {
  assert.equal((await creatorByXUserId('u1'))?.pricePost, 180)
  await sql`update creators set price_post = 250 where x_user_id = 'u1'`
  assert.equal((await creatorByXUserId('u1'))?.pricePost, 250)
  await sql`update creators set price_post = null where x_user_id = 'u1'`
  await sql`delete from x_profiles where x_user_id = 'u1'`
  assert.equal((await creatorByXUserId('u1'))?.pricePost, 20)
})

test('goLiveFor keeps topics the creator already has', db, async () => {
  await sql`update creators set topics = ${['Design']} where x_user_id = 'u1'`
  await goLiveFor('u1', { post: 180, video: 540, podcast: 300, quote: 90 }, DEAD)
  const [c] = await sql`select topics from creators where x_user_id = 'u1'`
  assert.deepEqual(c.topics, ['Design'])
})

test('goLiveFor rejects a bad address and changes nothing', db, async () => {
  for (const bad of ['maya.eth', '0x123', '0x000000000000000000000000000000000000DEAd', '0x0000000000000000000000000000000000000000']) {
    const r = await goLiveFor('u1', { post: 180, video: 540, podcast: 300, quote: 90 }, bad)
    assert.deepEqual(r, { error: "That isn't a Base address." }, bad)
  }
  const [c] = await sql`select live, payout_address from creators where x_user_id = 'u1'`
  assert.equal(c.live, false)
  assert.equal(c.payout_address, null)
})

test('goLiveFor for an unknown account asks to sign in again', db, async () => {
  const r = await goLiveFor('nobody', { post: 180, video: 540, podcast: 300, quote: 90 }, DEAD)
  assert.ok('error' in r)
  assert.equal(await creatorByXUserId('nobody'), null)
})

test('liveCreatorByHandle reads a live creator from the DB, any case, stored handle case kept', db, async () => {
  assert.equal(await liveCreatorByHandle('maya_builds'), null, 'not live yet')
  await sql`update creators set live = true, price_post = 180, bio = ${'Building AI tools in public\nmore'} where x_user_id = 'u1'`
  await sql`update x_profiles set engagement = 0.0312, avatar_url = 'https://pbs.twimg.com/p.jpg' where x_user_id = 'u1'`
  const c = await liveCreatorByHandle('MAYA_BUILDS')
  assert.ok(c)
  assert.equal(c.handle, 'Maya_Builds')
  assert.equal(c.name, 'Maya Chen')
  assert.equal(c.avatarUrl, 'https://pbs.twimg.com/p.jpg')
  assert.equal(c.bio, 'Building AI tools in public\nmore')
  assert.equal(c.reach, 38200)
  assert.equal(c.engagement, 0.0312)
  // Unset video, podcast and quote prices come from reach.
  assert.deepEqual(c.prices, { post: 180, video: 540, podcast: 300, quote: 90 })
  assert.equal(await liveCreatorByHandle('nobody'), null)
})

test('creatorByXUserId shows the handle as X writes it, not the lowercase key', db, async () => {
  const s = await creatorByXUserId('u1')
  assert.equal(s?.handle, 'Maya_Builds')
})

test('goLiveFor without a payout goes live and leaves the payout empty; a bad one is still refused', db, async () => {
  const r = await goLiveFor('u1', { post: 180, video: 540, podcast: 300, quote: 90 })
  assert.deepEqual(r, { ok: true })
  const [c] = await sql`select live, payout_address from creators where x_user_id = 'u1'`
  assert.equal(c.live, true)
  assert.equal(c.payout_address, null)
})

test('orderedFormats keeps the formats on sale in page order and drops the rest, reply too', () => {
  assert.deepEqual(orderedFormats(['podcast', 'reply', 'post', 'quote', 'video']), ['post', 'video', 'quote', 'podcast'])
  assert.deepEqual(orderedFormats(['reply', 'repost', 'quote']), ['quote'])
  assert.deepEqual(orderedFormats(null), [])
})

test('a new creator offers post, video and quote post by default', db, async () => {
  const [c] = await sql`select formats_on from creators where x_user_id = 'u1'`
  assert.deepEqual(c.formats_on, ['post', 'video', 'quote'])
})

test('liveCreatorByHandle reads the stored quote price, and never shows a reply price', db, async () => {
  await sql`update creators set live = true, price_post = 180, price_quote = 12, price_reply = 6 where x_user_id = 'u1'`
  const c = await liveCreatorByHandle('maya_builds')
  assert.deepEqual(c?.prices, { post: 180, video: 540, podcast: 300, quote: 12 })
})

test('an unset quote price is half the post price on every surface, and that is what a booking charges', db, async () => {
  const { creatorHome } = await import('./home')
  const { searchCreators } = await import('./search')
  const { lookup, lookupSelf } = await import('./lookup')
  const { findCreatorsTool, worthTool } = await import('./mcp/tools')
  const { createRequest } = await import('./booking/request')
  const { payQuote } = await import('./booking/quote')
  const { getBooking } = await import('./booking/store')
  await sql`insert into creators (x_user_id, handle, handle_lc, name) values ('u2', 'devtom', 'devtom', 'Tom')`
  await sql`update x_profiles set typical_reach = 213, handle = 'Maya_Builds' where x_user_id = 'u1'`
  // [post, stored quote, shown quote]
  for (const [post, stored, want] of [[100, null, 50], [210, null, 110], [20, null, 10], [100, 45, 45]] as const) {
    await sql`update creators set live = true, price_post = ${post}, price_quote = ${stored} where x_user_id = 'u1'`
    const page = (await liveCreatorByHandle('maya_builds'))!.prices.quote
    const home = (await creatorHome('u1'))!.prices.quote
    const [found] = await searchCreators()
    const pub = await lookup('maya_builds')
    const self = await lookupSelf('u1')
    const mcp = await worthTool({ handle: 'maya_builds' }, '1.1.1.1')
    assert.ok(pub.kind === 'member' && self.kind === 'member' && 'prices' in mcp && mcp.prices)
    const [tool] = (await findCreatorsTool({})).creators
    assert.deepEqual([page, home, found.prices.quote, pub.prices.quote, self.prices.quote, tool.prices.quote, (mcp.prices as { quote: number }).quote], Array(7).fill(want), `post ${post}`)
    // The sheet's Offer starts at the page price; the booking is charged exactly that.
    const r = await createRequest('u2', {
      handle: 'maya_builds', format: 'quote', brief: 'Say it', offerCents: page * 100, targetUrl: 'https://x.com/devtom/status/123',
      preferredAt: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10),
    })
    assert.ok('code' in r, JSON.stringify(r))
    const q = await payQuote(sql, (await getBooking(r.code))!, new Date())
    assert.equal(q.priceCents, want * 100)
    await sql`delete from booking_events`
    await sql`delete from bookings`
    // Nothing was written back to the stored price.
    const [c] = await sql`select price_quote from creators where x_user_id = 'u1'`
    assert.equal(c.price_quote, stored)
  }
})

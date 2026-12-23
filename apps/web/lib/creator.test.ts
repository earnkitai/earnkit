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
  const r = await goLiveFor('u1', { post: 180.6, video: -4, podcast: 1e9, quote: 3, reply: 2 }, DEAD.toLowerCase())
  assert.deepEqual(r, { ok: true })
  const [c] = await sql`select * from creators where x_user_id = 'u1'`
  assert.equal(c.live, true)
  assert.deepEqual([c.price_post, c.price_video, c.price_podcast, c.price_quote, c.price_reply], [181, 20, 100000, 10, 5])
  assert.equal(c.payout_address, DEAD)
  assert.deepEqual(c.topics, ['AI', 'Dev tools'])
  const s = await creatorByXUserId('u1')
  assert.equal(s?.live, true)
  assert.equal(s?.handle, 'Maya_Builds')
  assert.equal(s?.pricePost, 181)
})

test('goLiveFor keeps topics the creator already has', db, async () => {
  await sql`update creators set topics = ${['Design']} where x_user_id = 'u1'`
  await goLiveFor('u1', { post: 180, video: 540, podcast: 300, quote: 90, reply: 45 }, DEAD)
  const [c] = await sql`select topics from creators where x_user_id = 'u1'`
  assert.deepEqual(c.topics, ['Design'])
})

test('goLiveFor rejects a bad address and changes nothing', db, async () => {
  for (const bad of ['maya.eth', '0x123', '0x000000000000000000000000000000000000DEAd', '0x0000000000000000000000000000000000000000']) {
    const r = await goLiveFor('u1', { post: 180, video: 540, podcast: 300, quote: 90, reply: 45 }, bad)
    assert.deepEqual(r, { error: "That isn't a Base address." }, bad)
  }
  const [c] = await sql`select live, payout_address from creators where x_user_id = 'u1'`
  assert.equal(c.live, false)
  assert.equal(c.payout_address, null)
})

test('goLiveFor for an unknown account asks to sign in again', db, async () => {
  const r = await goLiveFor('nobody', { post: 180, video: 540, podcast: 300, quote: 90, reply: 45 }, DEAD)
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
  // Unset video, podcast, quote and reply prices come from reach.
  assert.deepEqual(c.prices, { post: 180, video: 540, podcast: 300, quote: 90, reply: 45 })
  assert.equal(await liveCreatorByHandle('nobody'), null)
})

test('creatorByXUserId shows the handle as X writes it, not the lowercase key', db, async () => {
  const s = await creatorByXUserId('u1')
  assert.equal(s?.handle, 'Maya_Builds')
})

test('goLiveFor without a payout goes live and leaves the payout empty; a bad one is still refused', db, async () => {
  const r = await goLiveFor('u1', { post: 180, video: 540, podcast: 300, quote: 90, reply: 45 })
  assert.deepEqual(r, { ok: true })
  const [c] = await sql`select live, payout_address from creators where x_user_id = 'u1'`
  assert.equal(c.live, true)
  assert.equal(c.payout_address, null)
})

test('orderedFormats keeps the five formats in page order and drops unknown ones', () => {
  assert.deepEqual(orderedFormats(['podcast', 'reply', 'post', 'quote', 'video']), ['post', 'video', 'quote', 'reply', 'podcast'])
  assert.deepEqual(orderedFormats(['reply', 'repost', 'quote']), ['quote', 'reply'])
  assert.deepEqual(orderedFormats(null), [])
})

test('a new creator offers post, video, reply and quote by default', db, async () => {
  const [c] = await sql`select formats_on from creators where x_user_id = 'u1'`
  assert.deepEqual(orderedFormats(c.formats_on), ['post', 'video', 'quote', 'reply'])
})

test('liveCreatorByHandle reads stored quote and reply prices', db, async () => {
  await sql`update creators set live = true, price_post = 180, price_quote = 12, price_reply = 6 where x_user_id = 'u1'`
  const c = await liveCreatorByHandle('maya_builds')
  assert.deepEqual(c?.prices, { post: 180, video: 540, podcast: 300, quote: 12, reply: 6 })
})

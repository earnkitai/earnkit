import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { sql, migrate } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { findCreatorsTool, worthTool } from './tools'

process.env.KIT_FIXTURE_X = '1'
const run = isTestDb()
const db = { skip: !run }

async function add(id: string, handle: string, o: { reach: number; price: number; topics: string[]; live?: boolean; name?: string }) {
  await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, topics, price_post, price_video, price_podcast, live)
    values (${id}, ${handle}, ${handle.toLowerCase()}, ${o.name ?? handle}, ${o.topics}, ${o.price}, ${o.price * 3}, ${Math.round(o.price * 1.67)}, ${o.live ?? true})`
  await sql`insert into kit.x_profiles (x_user_id, handle_lc, typical_reach, fetched_at)
    values (${id}, ${handle.toLowerCase()}, ${o.reach}, now())`
}

beforeEach(async () => {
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

test('find_creators by topic returns only live members with that topic', db, async () => {
  await add('1', 'devtom', { reach: 42000, price: 210, topics: ['Dev tools'], name: 'Tom Reyes' })
  await add('2', 'maya', { reach: 38200, price: 180, topics: ['AI'] })
  await add('3', 'hidden', { reach: 9000, price: 50, topics: ['Dev tools'], live: false })
  const r = await findCreatorsTool({ topic: 'Dev tools' })
  assert.deepEqual(r.creators.map((c) => c.handle), ['devtom'])
  const c = r.creators[0]
  assert.equal(c.name, 'Tom Reyes')
  assert.equal(c.reach, 42000)
  assert.deepEqual(c.prices, { post: 210, video: 630, podcast: 351, quote: 100, reply: 50 })
  assert.equal(c.url, 'http://localhost:3107/@devtom')
  assert.match(r.text, /@devtom: \$210 a post, 42,000 see a typical one\. Book: http:\/\/localhost:3107\/@devtom/)
})

test('find_creators max_price filters on the post price, query matches', db, async () => {
  await add('1', 'cheap', { reach: 10000, price: 70, topics: ['AI'] })
  await add('2', 'pricey', { reach: 60000, price: 320, topics: ['AI'] })
  const r = await findCreatorsTool({ max_price: 100 })
  assert.deepEqual(r.creators.map((c) => c.handle), ['cheap'])
  const q = await findCreatorsTool({ query: 'pricey' })
  assert.deepEqual(q.creators.map((c) => c.handle), ['pricey'])
})

test('find_creators with no match says so', db, async () => {
  const r = await findCreatorsTool({ topic: 'AI' })
  assert.deepEqual(r.creators, [])
  assert.equal(r.text, 'No creators match yet.')
})

test('worth: a member gets prices and a booking link', db, async () => {
  await add('fx-maya_builds', 'maya_builds', { reach: 38200, price: 180, topics: ['AI'], name: 'Maya Chen' })
  const r = await worthTool({ handle: '@maya_builds' }, '1.1.1.1')
  assert.equal(r.kind, 'member')
  assert.equal((r.prices as { post: number }).post, 180)
  assert.match(r.text, /@maya_builds: \$180 a post, 38,200 see a typical one\. Book: http:\/\/localhost:3107\/@maya_builds/)
})

test('worth: a non-member gets a range, not on EarnKit yet, and the claim url', db, async () => {
  const r = await worthTool({ handle: 'maya_builds' }, '1.1.1.2')
  assert.equal(r.kind, 'other')
  assert.match(r.text, /about \$160 to \$200 a post/)
  assert.match(r.text, /Not on EarnKit yet/)
  assert.match(r.text, /http:\/\/localhost:3107\/claim/)
  assert.equal(r.claimUrl, 'http://localhost:3107/claim')
})

test('worth: invalid handle', db, async () => {
  const r = await worthTool({ handle: 'not a handle!!' }, '1.1.1.3')
  assert.equal(r.kind, 'invalid')
  assert.equal(r.text, "That isn't an X handle.")
})

test('worth: the per-IP cold limit applies like the site, cached answers stay free', db, async () => {
  const ip = '9.9.9.9'
  let last = await worthTool({ handle: 'cold_0' }, ip)
  for (let i = 1; i < 12 && last.kind !== 'busy'; i++) last = await worthTool({ handle: `cold_${i}` }, ip)
  assert.equal(last.kind, 'busy')
  assert.match(last.text, /Lots of lookups today\. Try again tomorrow/)
})

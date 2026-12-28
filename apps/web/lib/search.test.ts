import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from './db'
import { migrate } from './db'
import { isTestDb, resetKitForTests } from './test-db'
import { searchCreators, escapeLike } from './search'

const db = { skip: !isTestDb() }

async function add(
  id: string,
  handle: string,
  o: { reach?: number | null; price?: number | null; live?: boolean; topics?: string[]; name?: string; bio?: string } = {},
) {
  await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, bio, topics, price_post, live)
    values (${id}, ${handle}, ${handle.toLowerCase()}, ${o.name ?? handle}, ${o.bio ?? null}, ${o.topics ?? []}, ${o.price === undefined ? 100 : o.price}, ${o.live ?? true})`
  await sql`insert into kit.x_profiles (x_user_id, handle_lc, typical_reach, fetched_at)
    values (${id}, ${handle.toLowerCase()}, ${o.reach === undefined ? 10000 : o.reach}, now())`
}

beforeEach(async () => {
  if (db.skip) return
  await migrate()
  await resetKitForTests()
})

test('sorts by price per reach, then reach desc', db, async () => {
  await add('1', 'cheap', { reach: 20000, price: 100 }) // 0.005
  await add('2', 'pricey', { reach: 10000, price: 100 }) // 0.01
  await add('3', 'tieA', { reach: 10000, price: 50 }) // 0.005, lower reach
  const r = await searchCreators()
  assert.deepEqual(r.map((c) => c.handle), ['cheap', 'tieA', 'pricey'])
})

test('topic filter is exact', db, async () => {
  await add('1', 'a', { topics: ['Dev tools'] })
  await add('2', 'b', { topics: ['AI'] })
  assert.deepEqual((await searchCreators({ topic: 'Dev tools' })).map((c) => c.handle), ['a'])
  assert.equal((await searchCreators({ topic: 'Dev' })).length, 2) // unknown topic ignored
})

test('excludes not live, no price, no reach', db, async () => {
  await add('1', 'ok')
  await add('2', 'off', { live: false })
  await add('3', 'noprice', { price: null })
  await add('4', 'noreach', { reach: null })
  assert.deepEqual((await searchCreators()).map((c) => c.handle), ['ok'])
})

test('someone who only takes calls is not sold at a post price; any format on is enough', db, async () => {
  await add('1', 'calls')
  await add('2', 'video')
  await add('3', 'before')
  await sql`update kit.creators set formats_on = '{}', call_on = true, call_price = 100, call_roles = '{founder}', call_for = '{advice}' where handle = 'calls'`
  await sql`update kit.creators set formats_on = '{video}' where handle = 'video'`
  // As 013 and 016 left a creator from before them.
  await sql`update kit.creators set formats_on = '{reply,quote}' where handle = 'before'`
  assert.deepEqual((await searchCreators()).map((c) => c.handle).sort(), ['before', 'video'])
})

test('a parked account, whose handle now belongs to someone else, is not listed', db, async () => {
  await add('1', 'taken')
  await sql`update kit.creators set handle_lc = '~1' where x_user_id = '1'`
  assert.deepEqual(await searchCreators(), [])
})

test('q matches name, handle, bio, topics and escapes wildcards', db, async () => {
  await add('1', 'devtom', { name: 'Tom Reyes', topics: ['Dev tools'] })
  await add('2', 'maya', { name: 'Maya', bio: 'ships rust crates', topics: ['AI'] })
  await add('3', 'pct', { name: '100% real' })
  assert.deepEqual((await searchCreators({ q: 'tom' })).map((c) => c.handle), ['devtom'])
  assert.deepEqual((await searchCreators({ q: 'rust' })).map((c) => c.handle), ['maya'])
  assert.deepEqual((await searchCreators({ q: 'dev tools' })).map((c) => c.handle), ['devtom'])
  assert.deepEqual((await searchCreators({ q: '%' })).map((c) => c.handle), ['pct'])
  assert.equal((await searchCreators({ q: '_' })).length, 0)
})

test('maxPrice and limit', db, async () => {
  await add('1', 'a', { price: 50 })
  await add('2', 'b', { price: 500 })
  assert.deepEqual((await searchCreators({ maxPrice: 100 })).map((c) => c.handle), ['a'])
  assert.equal((await searchCreators({ limit: 1 })).length, 1)
})

test('escapeLike', () => {
  assert.equal(escapeLike('a%b_c\\'), 'a\\%b\\_c\\\\')
})

after(async () => {
  if (!db.skip) await sql.end()
})

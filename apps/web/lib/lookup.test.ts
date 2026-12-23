import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from './db'
import { migrate } from './db'
import { isTestDb, resetKitForTests } from './test-db'
import { lookup, lookupSelf } from './lookup'
import { chargeX, currentMonth, daysInMonth, hasHeadroom, publicDailyLimit } from './x/spend'
import { fixtureProvider } from './x/fixture'
import { parsePosts, parseUser, realProvider } from './x/real'
import { X_COSTS, monthlyCapUsd } from './x/costs'
import type { XProvider } from './x/provider'

process.env.KIT_FIXTURE_X = '1'
const run = isTestDb()
const db = { skip: !run }

function spy(): XProvider & { users: number; posts: number } {
  const s = {
    users: 0,
    posts: 0,
    userByHandle(h: string) {
      s.users++
      return fixtureProvider.userByHandle(h)
    },
    recentPosts(id: string, n: number) {
      s.posts++
      return fixtureProvider.recentPosts(id, n)
    },
    tweetById: fixtureProvider.tweetById,
  }
  return s
}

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

test('cold lookup of maya_builds is other and writes x_profiles', db, async () => {
  const r = await lookup('@Maya_Builds')
  assert.equal(r.kind, 'other')
  if (r.kind !== 'other') return
  assert.equal(r.reach, 38200)
  assert.deepEqual(r.range, { low: 160, high: 200 })
  assert.equal(r.name, 'Maya Chen')
  assert.equal(r.avatarUrl, '/fixtures/maya_builds.png')
  const [p] = await sql`select * from x_profiles where handle_lc = 'maya_builds'`
  assert.equal(p.x_user_id, 'fx-maya_builds')
  assert.equal(p.typical_reach, 38200)
  assert.ok(p.topics.includes('AI'))
  const [s] = await sql`select usd from x_spend`
  assert.equal(Number(s.usd), 0.11)
})

test('second lookup within 7 days makes zero provider calls and no spend', db, async () => {
  const p = spy()
  await lookup('maya_builds', { provider: p })
  assert.deepEqual([p.users, p.posts], [1, 1])
  const [before] = await sql`select usd from x_spend`
  await lookup('maya_builds', { provider: p })
  assert.deepEqual([p.users, p.posts], [1, 1])
  const [again] = await sql`select usd from x_spend`
  assert.equal(again.usd, before.usd)
  await lookup('maya_builds', { provider: p, refresh: true })
  assert.deepEqual([p.users, p.posts], [2, 2])
  const rows = await sql`select 1 from x_profiles`
  assert.equal(rows.length, 1)
})

test('stale cache refetches', db, async () => {
  const p = spy()
  await lookup('maya_builds', { provider: p })
  await sql`update x_profiles set fetched_at = now() - interval '8 days'`
  await lookup('maya_builds', { provider: p })
  assert.equal(p.users, 2)
})

test('live creator row makes the result a member with stored prices', db, async () => {
  await lookup('maya_builds')
  await sql`insert into creators (x_user_id, handle, handle_lc, live, price_post, price_video, price_podcast)
    values ('fx-maya_builds', 'maya_builds', 'maya_builds', true, 250, 700, 400)`
  const r = await lookup('maya_builds')
  assert.equal(r.kind, 'member')
  if (r.kind !== 'member') return
  assert.deepEqual(r.prices, { post: 250, video: 700, podcast: 400, quote: 90, reply: 45 })
  assert.equal(r.reach, 38200)
  assert.ok(r.engagement !== null && r.engagement > 0)
})

test('non-live creator is not a member', db, async () => {
  await lookup('devtom')
  await sql`insert into creators (x_user_id, handle, handle_lc, live) values ('fx-devtom', 'devtom', 'devtom', false)`
  assert.equal((await lookup('devtom')).kind, 'other')
})

test('fixture reaches', db, async () => {
  process.env.KIT_X_MONTHLY_CAP_USD = '100' // five cold lookups need more than a $20 month's daily slice
  const want: Record<string, number> = { devtom: 42000, ana_ships: 19500, samokoro: 61700, leapark: 27300, ravi_ai: 12800 }
  for (const [h, reach] of Object.entries(want)) {
    const r = await lookup(h)
    assert.ok(r.kind === 'other' && r.reach === reach, h)
  }
})

test('edge accounts', db, async () => {
  assert.equal((await lookup('few_posts')).kind, 'too_few_posts')
  await sql`truncate x_spend`
  const p = spy()
  assert.equal((await lookup('locked_acct', { provider: p })).kind, 'protected')
  assert.equal(p.posts, 0)
  const [s] = await sql`select usd from x_spend`
  assert.equal(Number(s.usd), 0.01)
  assert.equal((await lookup('nobody_here')).kind, 'not_found')
  assert.equal((await lookup('suspended_acct')).kind, 'not_found')
  assert.equal((await lookup('not a handle!')).kind, 'invalid')
  assert.equal((await lookup('')).kind, 'invalid')
  // cached edge results make no further calls
  assert.equal((await lookup('few_posts', { provider: p })).kind, 'too_few_posts')
  assert.equal((await lookup('locked_acct', { provider: p })).kind, 'protected')
  assert.equal(p.users, 1)
})

test('spend cap gives busy, cached member still renders', db, async () => {
  await lookup('maya_builds')
  await sql`insert into creators (x_user_id, handle, handle_lc, live, price_post) values ('fx-maya_builds', 'maya_builds', 'maya_builds', true, 180)`
  await sql`update x_profiles set fetched_at = now() - interval '30 days'`
  await resetSpend()
  process.env.KIT_X_MONTHLY_CAP_USD = '0.05'
  assert.equal((await lookup('devtom')).kind, 'busy')
  const m = await lookup('maya_builds')
  assert.equal(m.kind, 'member')
  const [r] = await sql`select count(*)::int as n from x_profiles where handle_lc = 'devtom'`
  assert.equal(r.n, 0)
})

test('provider failure gives busy and never throws', db, async () => {
  const bad: XProvider = {
    userByHandle: async () => {
      throw new Error('boom')
    },
    recentPosts: async () => [],
    tweetById: fixtureProvider.tweetById,
  }
  assert.equal((await lookup('maya_builds', { provider: bad })).kind, 'busy')
})

test('chargeX is atomic and capped', db, async () => {
  process.env.KIT_X_MONTHLY_CAP_USD = '0.10'
  const results = await Promise.all(Array.from({ length: 15 }, () => chargeX(0.01, 'post')))
  assert.equal(results.filter(Boolean).length, 10)
  assert.equal(await chargeX(0.01, 'post'), false)
  assert.equal(await chargeX(5, 'post'), false)
  const [s] = await sql`select usd from x_spend`
  assert.equal(Number(s.usd), 0.1)
})

test('cumulative cap: pre-filled spend gives busy with zero calls, stale member survives', db, async () => {
  await lookup('maya_builds')
  await sql`insert into creators (x_user_id, handle, handle_lc, live) values ('fx-maya_builds', 'maya_builds', 'maya_builds', true)`
  await sql`update x_profiles set fetched_at = now() - interval '30 days'`
  await sql`truncate x_spend`
  await sql`insert into x_spend (month, usd) values (${currentMonth()}, 20)`
  const p = spy()
  assert.equal((await lookup('devtom', { provider: p })).kind, 'busy')
  assert.equal((await lookup('maya_builds', { provider: p })).kind, 'member')
  assert.deepEqual([p.users, p.posts], [0, 0])
})

test('public scope stops at 70% of the cap, member scope uses all but the post reserve', db, async () => {
  await sql`insert into x_spend (month, usd) values (${currentMonth()}, 14)`
  assert.equal(await chargeX(0.01), false)
  assert.equal(await chargeX(0.01, 'member'), true)
  const p = spy()
  assert.equal((await lookup('devtom', { provider: p })).kind, 'busy')
  assert.equal(p.users, 0)
})

test('near-cap public lookup pays nothing when the whole lookup does not fit', db, async () => {
  await sql`insert into x_spend (month, usd) values (${currentMonth()}, 13.95)`
  const p = spy()
  assert.equal((await lookup('devtom', { provider: p })).kind, 'busy')
  assert.equal(p.users, 0)
  const [s] = await sql`select usd from x_spend`
  assert.equal(Number(s.usd), 13.95)
})

test('not_found and suspended are negative cached', db, async () => {
  const p = spy()
  assert.equal((await lookup('nobody_here', { provider: p })).kind, 'not_found')
  assert.equal((await lookup('nobody_here', { provider: p })).kind, 'not_found')
  assert.equal((await lookup('suspended_acct', { provider: p })).kind, 'not_found')
  assert.equal((await lookup('suspended_acct', { provider: p })).kind, 'not_found')
  assert.equal(p.users, 2)
  await sql`update x_misses set at = now() - interval '25 hours'`
  await lookup('nobody_here', { provider: p })
  assert.equal(p.users, 3)
})

test('posts endpoint failure is busy and not cached', db, async () => {
  const bad: XProvider = {
    userByHandle: fixtureProvider.userByHandle,
    recentPosts: async () => {
      throw new Error('x api 404')
    },
    tweetById: fixtureProvider.tweetById,
  }
  assert.equal((await lookup('maya_builds', { provider: bad })).kind, 'busy')
  const rows = await sql`select 1 from x_profiles`
  assert.equal(rows.length, 0)
})

async function resetSpend() {
  await sql`truncate x_spend`
}

test('monthlyCapUsd parses safely', () => {
  assert.equal(monthlyCapUsd(), 20)
  for (const bad of ['abc', '-1', '', 'NaN']) {
    process.env.KIT_X_MONTHLY_CAP_USD = bad
    assert.equal(monthlyCapUsd(), 20, bad)
  }
  process.env.KIT_X_MONTHLY_CAP_USD = '0.05'
  assert.equal(monthlyCapUsd(), 0.05)
  assert.equal(X_COSTS.userRead, 0.01)
})

test('real provider parsers handle captured X shapes', () => {
  const u = parseUser({
    data: {
      id: '123',
      username: 'Maya_Builds',
      name: 'Maya Chen',
      description: 'AI agents',
      profile_image_url: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg',
      protected: false,
      verified: false,
      public_metrics: { followers_count: 9000 },
    },
  })
  // X's own casing, and the 400px photo instead of the blurry 48px "_normal" one.
  assert.deepEqual(u, {
    id: '123', handle: 'Maya_Builds', name: 'Maya Chen', avatarUrl: 'https://pbs.twimg.com/profile_images/1/a_400x400.jpg',
    bio: 'AI agents', followers: 9000, verified: false, protected: false,
  })
  assert.equal(parseUser({ errors: [{ title: 'Forbidden', detail: 'User has been suspended: [x].' }] }), 'suspended')
  assert.equal(parseUser({ errors: [{ detail: 'Could not find user with username: [zz].' }] }), 'not_found')
  const posts = parsePosts({
    data: [
      { id: '1', text: 'hi', created_at: '2026-12-01T10:00:00.000Z',
        public_metrics: { impression_count: 1000, like_count: 10, retweet_count: 2, reply_count: 1, quote_count: 0 } },
      { id: '2', text: 'no impressions', created_at: '2026-12-02T10:00:00.000Z', public_metrics: { like_count: 1 } },
    ],
  })
  assert.equal(posts[0].metrics.impressions, 1000)
  assert.equal(posts[0].metrics.reposts, 2)
  assert.ok(Number.isNaN(posts[1].metrics.impressions))
  assert.deepEqual(parsePosts({}), [])
})

async function addCreator(id: string, handle: string, live = false) {
  await sql`insert into creators (x_user_id, handle, handle_lc, live, price_post, price_video, price_podcast)
    values (${id}, ${handle}, ${handle}, ${live}, ${live ? 250 : null}, ${live ? 700 : null}, ${live ? 400 : null})`
}

test('lookupSelf: a not-yet-live creator is claimable with prices from reach, charged as member', db, async () => {
  await addCreator('fx-maya_builds', 'maya_builds')
  process.env.KIT_X_MONTHLY_CAP_USD = '0.15' // public scope would only get 70% (0.105) and refuse the 0.11 read
  const r = await lookupSelf('fx-maya_builds', { provider: fixtureProvider })
  assert.equal(r.kind, 'claimable')
  if (r.kind !== 'claimable') return
  assert.equal(r.handle, 'maya_builds')
  assert.equal(r.name, 'Maya Chen')
  assert.equal(r.reach, 38200)
  assert.deepEqual(r.prices, { post: 180, video: 540, podcast: 300, quote: 90, reply: 45 })
})

test('lookupSelf: a live creator gets stored prices; cache is reused', db, async () => {
  await addCreator('fx-maya_builds', 'maya_builds', true)
  const p = spy()
  const r = await lookupSelf('fx-maya_builds', { provider: p })
  assert.equal(r.kind, 'member')
  if (r.kind !== 'member') return
  assert.deepEqual(r.prices, { post: 250, video: 700, podcast: 400, quote: 90, reply: 45 })
  await lookupSelf('fx-maya_builds', { provider: p })
  assert.deepEqual([p.users, p.posts], [1, 1])
})

test('lookupSelf: too few posts and protected pass through', db, async () => {
  await addCreator('fx-few_posts', 'few_posts')
  await addCreator('fx-locked_acct', 'locked_acct')
  assert.equal((await lookupSelf('fx-few_posts', { provider: fixtureProvider })).kind, 'too_few_posts')
  assert.equal((await lookupSelf('fx-locked_acct', { provider: fixtureProvider })).kind, 'protected')
})

test('lookupSelf: unknown account is not_found; cap reached with no cache is busy', db, async () => {
  assert.equal((await lookupSelf('nobody', { provider: fixtureProvider })).kind, 'not_found')
  await addCreator('fx-maya_builds', 'maya_builds')
  process.env.KIT_X_MONTHLY_CAP_USD = '0.05'
  assert.equal((await lookupSelf('fx-maya_builds', { provider: fixtureProvider })).kind, 'busy')
})

test('lookupSelf: a provider error with a stale cache still answers', db, async () => {
  await addCreator('fx-maya_builds', 'maya_builds')
  await lookupSelf('fx-maya_builds', { provider: fixtureProvider })
  await sql`update x_profiles set fetched_at = now() - interval '8 days'`
  const broken: XProvider = {
    userByHandle: async () => {
      throw new Error('x down')
    },
    recentPosts: async () => [],
    tweetById: fixtureProvider.tweetById,
  }
  const r = await lookupSelf('fx-maya_builds', { provider: broken })
  assert.equal(r.kind, 'claimable')
})

/** The fixture provider, but X shows this account as `handle`, `name` and `avatar`. */
function asOnX(handle: string, name: string, avatar: string): XProvider {
  return {
    async userByHandle(h) {
      const u = await fixtureProvider.userByHandle(h)
      return typeof u === 'string' ? u : { ...u, handle, name, avatarUrl: avatar }
    },
    recentPosts: (id, n) => fixtureProvider.recentPosts(id, n),
    tweetById: fixtureProvider.tweetById,
  }
}

test('lookup shows the handle as X writes it; matching stays lowercase', db, async () => {
  const r = await lookup('maya_builds', { provider: asOnX('Maya_Builds', 'Maya Chen', '/fixtures/maya_builds.png') })
  assert.equal(r.kind, 'other')
  if (r.kind !== 'other') return
  assert.equal(r.handle, 'Maya_Builds')
  const [p] = await sql`select handle, handle_lc from x_profiles where x_user_id = 'fx-maya_builds'`
  assert.deepEqual([p.handle, p.handle_lc], ['Maya_Builds', 'maya_builds'])
  // Served from cache in any case, still X's casing.
  const again = await lookup('MAYA_BUILDS')
  assert.equal(again.kind === 'other' && again.handle, 'Maya_Builds')
})

test('lookupSelf writes the fresh X name, handle and photo back to the creator', db, async () => {
  await addCreator('fx-maya_builds', 'maya_builds', true)
  await sql`update creators set name = 'Old Name', avatar_url = 'https://pbs.twimg.com/old.jpg' where x_user_id = 'fx-maya_builds'`
  const r = await lookupSelf('fx-maya_builds', { provider: asOnX('Maya_Builds', 'Maya C.', 'https://pbs.twimg.com/new_400x400.jpg') })
  assert.equal(r.kind, 'member')
  if (r.kind !== 'member') return
  assert.equal(r.handle, 'Maya_Builds')
  const [c] = await sql`select handle, handle_lc, name, avatar_url from creators where x_user_id = 'fx-maya_builds'`
  assert.deepEqual([c.handle, c.handle_lc, c.name, c.avatar_url], ['Maya_Builds', 'maya_builds', 'Maya C.', 'https://pbs.twimg.com/new_400x400.jpg'])
})

test('a public lookup never rewrites someone who is not a creator, nor parks a creator', db, async () => {
  await addCreator('someone-else', 'maya_builds', true)
  await lookup('maya_builds', { provider: asOnX('Maya_Builds', 'Maya Chen', '/x.png') })
  const rows = await sql`select x_user_id, handle_lc from creators order by x_user_id`
  assert.deepEqual(rows.map((r) => [r.x_user_id, r.handle_lc]), [['someone-else', 'maya_builds']])
})

test('daysInMonth and the public daily slice follow the UTC month', () => {
  assert.equal(daysInMonth(new Date('2026-12-15T12:00:00Z')), 31)
  assert.equal(daysInMonth(new Date('2027-02-10T12:00:00Z')), 28)
  assert.equal(daysInMonth(new Date('2028-02-10T12:00:00Z')), 29)
  assert.ok(Math.abs(publicDailyLimit(new Date('2026-12-15T12:00:00Z')) - 14 / 31) < 1e-9)
  process.env.KIT_X_MONTHLY_CAP_USD = '30'
  assert.ok(Math.abs(publicDailyLimit(new Date('2026-11-15T12:00:00Z')) - 0.7) < 1e-9)
})

test('public spend stops at the daily slice; member keeps the monthly cap', db, async () => {
  const now = new Date('2026-12-15T12:00:00Z') // 14 / 31 = 0.4516 a day
  assert.equal(await chargeX(0.45, 'public', now), true)
  assert.equal(await hasHeadroom(0.01, 'public', now), false)
  assert.equal(await chargeX(0.01, 'public', now), false)
  assert.equal(await hasHeadroom(0.01, 'member', now), true)
  assert.equal(await chargeX(5, 'member', now), true)
  const [m] = await sql`select usd from x_spend where month = '2026-12'`
  assert.equal(Number(m.usd), 5.45)
  const [d] = await sql`select usd from x_spend_day where day = '2026-12-15'`
  assert.equal(Number(d.usd), 0.45)
  // The next day has a fresh slice.
  assert.equal(await chargeX(0.45, 'public', new Date('2026-12-16T00:00:01Z')), true)
})

test('public daily slice: concurrent charges never pass it', db, async () => {
  const now = new Date('2026-12-15T12:00:00Z')
  const ok = await Promise.all(Array.from({ length: 30 }, () => chargeX(0.05, 'public', now)))
  assert.equal(ok.filter(Boolean).length, 9) // 9 x 0.05 = 0.45 <= 0.4516
  const [d] = await sql`select usd from x_spend_day`
  const [m] = await sql`select usd from x_spend`
  assert.equal(Number(d.usd), 0.45)
  assert.equal(Number(m.usd), 0.45)
})

test('public charge refused by the month adds nothing to the day', db, async () => {
  const now = new Date('2026-12-15T12:00:00Z')
  await sql`insert into x_spend (month, usd) values ('2026-12', 13.99)`
  assert.equal(await chargeX(0.05, 'public', now), false)
  const days = await sql`select usd from x_spend_day`
  assert.equal(days.length === 0 || Number(days[0].usd) === 0, true)
})

test('month rollover: a full day and month in December leave January open', db, async () => {
  const dec = new Date('2026-12-31T23:59:00Z')
  await sql`insert into x_spend (month, usd) values ('2026-12', 14)`
  assert.equal(await chargeX(0.01, 'public', dec), false)
  const jan = new Date('2027-01-01T00:00:30Z')
  assert.equal(await hasHeadroom(0.11, 'public', jan), true)
  assert.equal(await chargeX(0.11, 'public', jan), true)
  const [m] = await sql`select usd from x_spend where month = '2027-01'`
  assert.equal(Number(m.usd), 0.11)
  const [d] = await sql`select usd from x_spend_day where day = '2027-01-01'`
  assert.equal(Number(d.usd), 0.11)
})

test('cold public lookups stop for the day once the slice is used', db, async () => {
  // About 4 cold lookups fit in a $20 month's daily slice (0.11 each, slice ~0.45 to 0.5).
  const p = spy()
  const handles = ['maya_builds', 'devtom', 'ana_ships', 'samokoro', 'leapark', 'ravi_ai']
  const kinds = []
  for (const h of handles) kinds.push((await lookup(h, { provider: p })).kind)
  const fits = Math.floor(publicDailyLimit() / 0.11 + 1e-9)
  assert.deepEqual(kinds, handles.map((_, i) => (i < fits ? 'other' : 'busy')))
  // A cached answer is still free.
  assert.equal((await lookup('maya_builds', { provider: p })).kind, 'other')
})

test('per-IP allowance is spent only on a cold miss; when used up the lookup is busy and X is not called', db, async () => {
  const p = spy()
  let spent = 0
  const allow = () => ++spent <= 1
  assert.equal((await lookup('maya_builds', { provider: p, allowCold: allow })).kind, 'other')
  assert.equal(spent, 1)
  assert.equal((await lookup('maya_builds', { provider: p, allowCold: allow })).kind, 'other') // cached: free
  assert.equal(spent, 1)
  assert.equal((await lookup('devtom', { provider: p, allowCold: allow })).kind, 'busy')
  assert.equal(spent, 2)
  assert.deepEqual([p.users, p.posts], [1, 1])
  const [s] = await sql`select usd from x_spend`
  assert.equal(Number(s.usd), 0.11)
})

test('no X_BEARER_TOKEN: real provider lookups are paused and charge nothing', db, async () => {
  const saved = process.env.X_BEARER_TOKEN
  try {
    for (const v of [undefined, '', '  ']) {
      if (v === undefined) delete process.env.X_BEARER_TOKEN
      else process.env.X_BEARER_TOKEN = v
      assert.equal((await lookup('maya_builds', { provider: realProvider })).kind, 'paused')
    }
    await sql`insert into creators (x_user_id, handle, handle_lc) values ('fx-devtom', 'devtom', 'devtom')`
    assert.equal((await lookupSelf('fx-devtom', { provider: realProvider })).kind, 'paused')
    assert.equal((await sql`select 1 from x_spend`).length, 0)
    assert.equal((await sql`select 1 from x_spend_day`).length, 0)
  } finally {
    if (saved === undefined) delete process.env.X_BEARER_TOKEN
    else process.env.X_BEARER_TOKEN = saved
  }
})

test('paused: a stale live member still renders from cache', db, async () => {
  await lookup('maya_builds')
  await sql`insert into creators (x_user_id, handle, handle_lc, live, price_post) values ('fx-maya_builds', 'maya_builds', 'maya_builds', true, 180)`
  await sql`update x_profiles set fetched_at = now() - interval '30 days'`
  const paused: XProvider = { ...fixtureProvider, ready: () => false }
  assert.equal((await lookup('maya_builds', { provider: paused })).kind, 'member')
  assert.equal((await lookupSelf('fx-maya_builds', { provider: paused, refresh: true })).kind, 'member')
})

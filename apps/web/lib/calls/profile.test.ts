import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { creatorByXUserId, goLiveFor, liveCreatorByHandle } from '../creator'
import { presetNotFor } from '../formats'
import { goLiveChecked } from '../go-live'
import { creatorHome, POSTS_FIRST, savePricesFor, setFormatsFor } from '../home'
import { fixtureProvider } from '../x/fixture'
import { searchCreators } from '../search'
import { BAD_CALL_LINK, callLinkHost, cleanCallLink, editCalls, goLiveWithCalls, myCallProfile, setCallLink, setCallsOn } from './profile'

const run = isTestDb()
const db = { skip: !run }
const NEW = 'x-new'
const POSTS = 'x-posts'
const GOOD = { roles: ['founder', 'investor'], for: ['pitch', 'advice'], notFor: ['fundraising'], price: 200 }

beforeEach(async () => {
  if (!run) return
  await migrate()
  await resetKitForTests()
  await sql`insert into creators (x_user_id, handle, handle_lc, name, x_followers) values (${NEW}, 'New_One', 'new_one', 'New One', 2400)`
  await sql`insert into creators (x_user_id, handle, handle_lc, name, live, price_post, price_video, formats_on)
    values (${POSTS}, 'Poster', 'poster', 'Poster', true, 180, 500, '{post}')`
  await sql`insert into x_profiles (x_user_id, handle_lc, typical_reach, fetched_at) values (${POSTS}, 'poster', 10000, now())`
})
after(async () => {
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

const row = async (id: string) => (await sql`select live, formats_on, price_post, call_on, call_price, call_roles, call_for, call_not_for, call_link from creators where x_user_id = ${id}`)[0]

// ---- the booking link ----

test('a booking link on an allowed host, or a subdomain of one, is kept', () => {
  for (const ok of [
    'https://calendly.com/maya/15min',
    'https://cal.com/maya',
    'https://acme.cal.com/maya?duration=15',
    'https://calendar.app.google/AbC123',
    'https://calendar.google.com/calendar/u/0/appointments/schedules/abc',
    'https://savvycal.com/maya/chat',
    'https://tidycal.com/maya/15-minutes',
    'https://calendar.google.com/calendar/appointments/schedules/AcZssZ0_x-Y=',
    'https://cal.com/team/acme/intro',
    'https://cal.com/maya+sam/15min',
    'https://www.calendly.com/d/abc-123/chat',
  ])
    assert.equal(cleanCallLink(ok), ok)
  assert.equal(cleanCallLink('  HTTPS://Calendly.COM/Maya  '), 'https://calendly.com/Maya')
  // Only what the booking page needs is kept.
  assert.equal(cleanCallLink('https://calendly.com/maya/15min/?month=2027-01&redirect=https://evil.example#x'), 'https://calendly.com/maya/15min')
  assert.equal(cleanCallLink('https://cal.com/maya?callbackUrl=//evil.example&duration=15'), 'https://cal.com/maya?duration=15')
  assert.equal(cleanCallLink('https://cal.com/maya?duration=15%2f..'), 'https://cal.com/maya')
  // Pasted without the scheme, as people copy it.
  assert.equal(cleanCallLink('calendly.com/maya'), 'https://calendly.com/maya')
})

test('any other booking link is refused', () => {
  const bad: Record<string, unknown[]> = {
    lookalikes: [
      'https://calendly.com.evil.example/maya', 'https://evilcalendly.com/maya', 'https://calendly.co/maya', 'https://calendly-com.example/maya',
      'https://notcal.com/maya', 'https://xcal.com/maya', 'https://google.com/maya', 'https://app.google/maya', 'https://calendar.google.com.example/x',
      'https://evil.example/calendly.com/maya', 'https://evil.example?calendly.com/maya', 'https://evil.example#calendly.com/maya', 'calendly.com.evil.example/maya',
    ],
    userinfo: ['https://calendly.com@evil.example/maya', 'https://calendly.com:pw@evil.example/maya', 'https://me@calendly.com/maya', 'https://me:pw@calendly.com/maya', 'https://@calendly.com/maya', 'calendly.com@evil.example/maya'],
    schemes: ['http://calendly.com/maya', 'javascript:alert(1)//calendly.com/maya', 'data:text/html,calendly.com', 'ftp://calendly.com/maya', '//calendly.com/maya', 'https:calendly.com/maya', 'https:/calendly.com/maya', 'https:///calendly.com/maya'],
    ports: ['https://calendly.com:8443/maya', 'https://calendly.com:80/maya', 'https://calendly.com:443/maya', 'https://calendly.com:/maya'],
    unicode: ['https://c\u0430lendly.com/maya', 'https://calendly\u3002com/maya', 'https://calendly\uff0ecom/maya', 'https://\uff43alendly.com/maya', 'https://calendly.com\u2044.evil.example/maya', 'https://calendly.com/m\u202eaya', 'https://xn--clendly-2fg.com/maya'],
    dots: ['https://calendly.com./maya', 'https://calendly.com../maya', 'https://.calendly.com/maya', 'https://a..calendly.com/maya'],
    parserTricks: ['https://evil.example\\.calendly.com/maya', 'https://calendly.com\\@evil.example/maya', 'https://calen\tdly.com/maya', 'https://calendly.com/ma\nya', 'https://calendly%2ecom/maya', 'https://evil.example%2f.calendly.com/maya', 'https://calendly.com/a b', 'https://calendly.com/a\0'],
    otherPages: [
      'https://calendar.google.com/url?q=https://evil.example', 'https://calendar.google.com/calendar/u/0/r', 'https://calendar.google.com/calendar/render?action=TEMPLATE', 'https://calendar.google.com/calendar/appointments',
      'https://calendar.google.com/calendar/appointments/schedules/', 'https://x.calendar.google.com/calendar/appointments/schedules/abc', 'https://calendar.app.google/a/b', 'https://x.calendar.app.google/abc',
      'https://app.cal.com/router?form=1', 'https://app.cal.com/maya', 'https://cal.com/router', 'https://cal.com/ROUTER?x=1', 'https://cal.com/signup?callbackUrl=https://evil.example', 'https://cal.com/auth/login', 'https://cal.com/api/x',
      'https://auth.calendly.com/maya', 'https://calendly.com/login', 'https://calendly.com/oauth/authorize', 'https://calendly.com/routing_forms/abc', 'https://savvycal.com/redirect/x', 'https://tidycal.com/maya/redirect', 'https://tidycal.com/a/b/c/d',
    ],
    slashesAndDots: [
      'https://cal.com//evil.example', 'https://cal.com/maya//evil', 'https://cal.com/maya//', 'https://cal.com/../router', 'https://cal.com/./maya', 'https://cal.com/maya/..', 'https://cal.com/maya/../router', 'https://cal.com/%2e%2e/router',
      'https://cal.com/maya/%2E%2E/router', 'https://cal.com/%2fevil.example', 'https://cal.com/r%6futer', 'https://cal.com/maya;x', 'https://cal.com/@evil.example', 'cal.com//evil.example',
      'https://calendar.google.com/calendar/appointments/../../url?q=https://evil.example',
    ],
    noPage: ['https://calendly.com', 'https://calendly.com/', 'https://cal.com/#x', '', '   ', null, undefined, 7, {}, ['https://cal.com/a'], `https://cal.com/${'a'.repeat(500)}`],
  }
  for (const [kind, list] of Object.entries(bad)) for (const b of list) assert.equal(cleanCallLink(b), null, `${kind}: ${JSON.stringify(b)}`)
})

test('callLinkHost names the service a link opens, and nothing for a bad one', () => {
  assert.equal(callLinkHost('https://calendly.com/maya'), 'calendly.com')
  assert.equal(callLinkHost('https://acme.cal.com/maya'), 'acme.cal.com')
  assert.equal(callLinkHost('https://www.calendly.com/maya'), 'calendly.com')
  for (const bad of [null, '', 'https://evil.example/x', 'https://cal.com/router']) assert.equal(callLinkHost(bad), null)
})

test('setCallLink saves a good link, and a bad or blank one leaves the saved one alone', db, async () => {
  await goLiveWithCalls(NEW, GOOD)
  assert.deepEqual(await setCallLink(NEW, 'https://cal.com/new'), { ok: true })
  assert.equal((await myCallProfile(NEW))?.link, 'https://cal.com/new')
  for (const bad of ['', 'http://cal.com/new', 'https://evil.example/cal.com']) assert.deepEqual(await setCallLink(NEW, bad), { error: BAD_CALL_LINK })
  assert.equal((await row(NEW)).call_link, 'https://cal.com/new')
  assert.ok('error' in (await setCallLink('nobody', 'https://cal.com/new')))
})

// ---- going live ----

test('someone new goes live with calls and no post format on', db, async () => {
  assert.deepEqual(await goLiveWithCalls(NEW, GOOD), { ok: true })
  assert.deepEqual({ ...(await row(NEW)) }, {
    live: true, formats_on: [], price_post: null, call_on: true, call_price: 200, call_roles: ['founder', 'investor'],
    call_for: ['pitch', 'advice'], call_not_for: ['fundraising'], call_link: null,
  })
  const page = await liveCreatorByHandle('new_one')
  assert.deepEqual(page?.formats, [])
  assert.deepEqual(page?.call, { price: 200, roles: ['founder', 'investor'], for: ['pitch', 'advice'], notFor: ['fundraising'], followers: 2400 })
})

test('live for calls only: the post settings cannot start posts, only goLiveChecked can', db, async () => {
  await goLiveWithCalls(NEW, GOOD)
  // Even with a post price already on the row.
  for (const price of [null, 90]) {
    await sql`update creators set price_post = ${price} where x_user_id = ${NEW}`
    assert.deepEqual(await savePricesFor(NEW, { post: 120, video: 400 }), { error: POSTS_FIRST })
    assert.deepEqual(await setFormatsFor(NEW, ['post']), { error: POSTS_FIRST })
    const r = await row(NEW)
    assert.deepEqual([r.formats_on, r.price_post], [[], price])
  }
  // Turning calls off and on opens no way round.
  await setCallsOn(NEW, false)
  assert.deepEqual(await setFormatsFor(NEW, ['post']), { error: POSTS_FIRST })
  await setCallsOn(NEW, true)
  assert.deepEqual((await row(NEW)).formats_on, [])
})

test('live for calls only: a private X account is refused posts, a public one gets them', db, async () => {
  await sql`update creators set x_user_id = 'fx-locked_acct', handle = 'locked_acct', handle_lc = 'locked_acct' where x_user_id = ${NEW}`
  await goLiveWithCalls('fx-locked_acct', GOOD)
  assert.ok('error' in (await goLiveChecked('fx-locked_acct', { post: 90 }, undefined, null, { provider: fixtureProvider })))
  assert.deepEqual((await row('fx-locked_acct')).formats_on, [])
  await sql`insert into creators (x_user_id, handle, handle_lc, name) values ('fx-devtom', 'devtom', 'devtom', 'Tom')`
  await goLiveWithCalls('fx-devtom', GOOD)
  assert.deepEqual(await goLiveChecked('fx-devtom', { post: 90 }, undefined, null, { provider: fixtureProvider }), { ok: true })
  assert.deepEqual((await row('fx-devtom')).formats_on, ['post'])
  assert.deepEqual(await savePricesFor('fx-devtom', { video: 400 }), { ok: true })
  assert.deepEqual(await setFormatsFor('fx-devtom', ['post', 'video']), { ok: true })
})

test('formats cannot be set before going live', db, async () => {
  const was = (await row(NEW)).formats_on
  assert.ok('error' in (await setFormatsFor(NEW, ['post'])))
  assert.deepEqual((await row(NEW)).formats_on, was)
})

test('a post creator who adds calls keeps their formats and prices', db, async () => {
  const before = await liveCreatorByHandle('poster')
  assert.deepEqual([before?.call, before?.callsOff], [null, false], 'never set up is not turned off')
  assert.deepEqual(await goLiveWithCalls(POSTS, GOOD), { ok: true })
  const r = await row(POSTS)
  assert.deepEqual([r.live, r.formats_on, r.price_post, r.call_on], [true, ['post'], 180, true])
  const { call, ...rest } = (await liveCreatorByHandle('poster'))!
  const { call: _none, ...was } = before!
  assert.deepEqual(rest, was)
  assert.equal(call?.price, 200)
  assert.equal((await searchCreators()).length, 1)
})

test('someone live with only calls can add posts later: the formats given a price go on', db, async () => {
  await goLiveWithCalls(NEW, GOOD)
  assert.deepEqual(await goLiveFor(NEW, { post: 90 }), { ok: true })
  const r = await row(NEW)
  assert.deepEqual([r.formats_on, r.call_on, r.call_price], [['post'], true, 200])
  // An account with formats on keeps its choice, as before.
  assert.deepEqual(await goLiveFor(POSTS, { post: 200, video: 600 }), { ok: true })
  assert.deepEqual((await row(POSTS)).formats_on, ['post'])
})

test('a bad profile is refused and nothing is saved', db, async () => {
  const bad = [
    null, {}, { ...GOOD, roles: undefined }, { ...GOOD, roles: [] }, { ...GOOD, roles: ['founder', 'investor', 'creator'] }, { ...GOOD, roles: ['boss'] }, { ...GOOD, roles: 'founder' },
    { ...GOOD, for: undefined }, { ...GOOD, for: [] }, { ...GOOD, for: ['chat'] }, { ...GOOD, for: [null] }, { ...GOOD, notFor: ['spam'] }, { ...GOOD, notFor: 'jobs' },
    ...[undefined, null, 49, 0, -200, 100_001, 99.5, NaN, Infinity, '200'].map((price) => ({ ...GOOD, price })),
  ]
  for (const b of bad) assert.ok('error' in (await goLiveWithCalls(NEW, b as never)), JSON.stringify(b))
  const r = await row(NEW)
  assert.deepEqual([r.live, r.call_on, r.call_price, r.call_roles], [false, false, null, null])
  assert.ok('error' in (await goLiveWithCalls('nobody', GOOD)))
})

test('the ends of the price range, no Not for, and repeats are fine', db, async () => {
  assert.deepEqual(await goLiveWithCalls(NEW, { roles: ['creator', 'creator'], for: ['advice', 'pitch', 'advice'], price: 50 }), { ok: true })
  const r = await row(NEW)
  assert.deepEqual([r.call_roles, r.call_for, r.call_not_for, r.call_price], [['creator'], ['pitch', 'advice'], [], 50])
  assert.deepEqual(await editCalls(NEW, { price: 100_000 }), { ok: true })
})

test('a row an offer made for someone who never signed in cannot go live', db, async () => {
  await sql`insert into creators (x_user_id, handle, handle_lc, placeholder) values ('ph', 'ph', 'ph', true)`
  assert.ok('error' in (await goLiveWithCalls('ph', GOOD)))
  assert.ok('error' in (await setCallLink('ph', 'https://cal.com/ph')))
})

test('Investor preselects Fundraising in Not for, nothing else does', () => {
  assert.deepEqual(presetNotFor(['investor', 'founder']), ['fundraising'])
  assert.deepEqual(presetNotFor(['founder']), [])
})

// ---- editing, off and on ----

test('an edit changes only what it is given, and never turns calls on', db, async () => {
  assert.ok('error' in (await editCalls(NEW, { price: 100 })), 'no profile yet')
  await goLiveWithCalls(NEW, GOOD)
  await setCallLink(NEW, 'https://cal.com/new')
  assert.deepEqual(await editCalls(NEW, { price: 350 }), { ok: true })
  assert.deepEqual(await editCalls(NEW, { notFor: [] }), { ok: true })
  assert.deepEqual(await myCallProfile(NEW), { on: true, price: 350, roles: ['founder', 'investor'], for: ['pitch', 'advice'], notFor: [], link: 'https://cal.com/new' })
  for (const bad of [{ price: 20 }, { price: null }, { roles: [] }, { for: [] }, { price: 100, roles: ['boss'] }]) assert.ok('error' in (await editCalls(NEW, bad as never)), JSON.stringify(bad))
  assert.equal((await row(NEW)).call_price, 350)
  await setCallsOn(NEW, false)
  assert.deepEqual(await editCalls(NEW, { price: 100 }), { ok: true })
  assert.equal((await row(NEW)).call_on, false)
})

test('turning calls off hides them and keeps the rest; on again needs a saved profile', db, async () => {
  assert.ok('error' in (await setCallsOn(POSTS, true)), 'never set up')
  await goLiveWithCalls(POSTS, GOOD)
  assert.deepEqual(await setCallsOn(POSTS, false), { ok: true })
  const page = await liveCreatorByHandle('poster')
  assert.deepEqual([page?.call, page?.callsOff, page?.formats], [null, true, ['post']])
  assert.deepEqual([(await myCallProfile(POSTS))?.on, (await myCallProfile(POSTS))?.price], [false, 200])
  assert.deepEqual(await setCallsOn(POSTS, true), { ok: true })
  const back = await liveCreatorByHandle('poster')
  assert.deepEqual([back?.call?.price, back?.callsOff], [200, false])
})

test('home shows the call profile to its owner, null before there is one', db, async () => {
  assert.equal((await creatorHome(POSTS))?.call, null)
  await goLiveWithCalls(POSTS, GOOD)
  await setCallLink(POSTS, 'https://cal.com/poster')
  assert.deepEqual((await creatorHome(POSTS))?.call, { on: true, ...GOOD, link: 'https://cal.com/poster' })
  assert.deepEqual(await setFormatsFor(POSTS, ['post', 'video']), { ok: true })
  assert.equal((await row(POSTS)).call_on, true)
})

test('followers show from 1,000 up', db, async () => {
  await goLiveWithCalls(NEW, GOOD)
  for (const [n, shown] of [[999, null], [1000, 1000], [null, null]] as const) {
    await sql`update creators set x_followers = ${n} where x_user_id = ${NEW}`
    assert.equal((await liveCreatorByHandle('new_one'))?.call?.followers, shown)
  }
})

test('creatorByXUserId says where someone is: no calls, on, off, and whether a post format is on', db, async () => {
  const at = async (id: string) => {
    const c = (await creatorByXUserId(id))!
    return [c.live, c.calls, c.posts]
  }
  assert.deepEqual(await at(POSTS), [true, null, true])
  await goLiveWithCalls(NEW, GOOD)
  assert.deepEqual(await at(NEW), [true, 'on', false])
  await setCallsOn(NEW, false)
  assert.deepEqual(await at(NEW), [true, 'off', false])
})

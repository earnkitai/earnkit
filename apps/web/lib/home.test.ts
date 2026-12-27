import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from './db'
import { isTestDb, resetKitForTests } from './test-db'
import { goLiveFor } from './creator'
import { BAD_EMAIL, UPDATED_TODAY, checkEmail, creatorHome, emailState, refreshFor, savePricesFor, setEmailBookingsFor, setEmailFor, setPayoutFor, setTopicsFor, setFormatsFor, setRequestRuleFor, setWontDoFor } from './home'
import { fixtureProvider } from './x/fixture'

const run = isTestDb()
const db = { skip: !run }
const DEAD = '0x000000000000000000000000000000000000dEaD'
const ID = 'fx-maya_builds'

beforeEach(async () => {
  if (!run) return
  await migrate()
  await resetKitForTests()
  await sql`insert into creators (x_user_id, handle, handle_lc, name, avatar_url, live, price_post, price_video, price_podcast, payout_address, topics)
    values (${ID}, 'Maya_Builds', 'maya_builds', 'Old Name', '/old.png', true, 180, 540, 300, ${DEAD}, ${['AI']})`
  await sql`insert into x_profiles (x_user_id, handle_lc, typical_reach, fetched_at)
    values (${ID}, 'maya_builds', 38200, now() - interval '2 days')`
})
after(async () => {
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

test('creatorHome reads prices, topics, email, payout and when numbers were fetched', db, async () => {
  const h = await creatorHome(ID)
  assert.ok(h)
  assert.equal(h.handle, 'Maya_Builds')
  assert.equal(h.live, true)
  assert.deepEqual(h.prices, { post: 180, video: 540, podcast: 300, quote: 90 })
  assert.deepEqual(h.topics, ['AI'])
  assert.equal(h.email, null)
  assert.deepEqual(h.payout, { address: DEAD, name: null })
  assert.ok(h.fetchedAt instanceof Date)
  assert.equal(await creatorHome('nobody'), null)
})

test('creatorHome leaves unset prices unset, whatever the reach', db, async () => {
  await sql`update creators set price_video = null, price_podcast = null where x_user_id = ${ID}`
  const h = await creatorHome(ID)
  assert.deepEqual(h?.prices, { post: 180, quote: 90 })
})

test('savePricesFor clamps and saves; not live changes nothing', db, async () => {
  assert.deepEqual(await savePricesFor(ID, { post: 5, video: 600.4, podcast: 1e9, quote: 4, reply: 3 }), { ok: true })
  const [c] = await sql`select price_post, price_video, price_podcast, price_quote, price_reply from creators where x_user_id = ${ID}`
  assert.deepEqual([c.price_post, c.price_video, c.price_podcast, c.price_quote, c.price_reply], [20, 600, 100000, 10, null])
  await savePricesFor(ID, { post: 180, video: 540, podcast: 300, quote: 12.4 })
  const [r] = await sql`select price_post, price_quote from creators where x_user_id = ${ID}`
  assert.deepEqual([r.price_post, r.price_quote], [180, 12])
  // An absent price keeps the stored one; one never set stays unset.
  await sql`update creators set price_podcast = null where x_user_id = ${ID}`
  assert.deepEqual(await savePricesFor(ID, { post: 200 }), { ok: true })
  const [k] = await sql`select price_post, price_video, price_podcast, price_quote from creators where x_user_id = ${ID}`
  assert.deepEqual([k.price_post, k.price_video, k.price_podcast, k.price_quote], [200, 540, null, 12])
  assert.equal((await creatorHome(ID))?.prices.podcast, undefined)
  await sql`update creators set live = false where x_user_id = ${ID}`
  assert.ok('error' in (await savePricesFor(ID, { post: 99, video: 99, podcast: 99, quote: 99 })))
})

test('setTopicsFor keeps known topics only, no repeats, at most 3', db, async () => {
  assert.deepEqual(await setTopicsFor(ID, ['Design', 'AI', 'Design']), { ok: true })
  const [c] = await sql`select topics from creators where x_user_id = ${ID}`
  assert.deepEqual(c.topics, ['Design', 'AI'])
  assert.deepEqual(await setTopicsFor(ID, []), { ok: true })
  assert.ok('error' in (await setTopicsFor(ID, ['AI', 'Crypto', 'Design', 'Startups'])))
  assert.ok('error' in (await setTopicsFor(ID, ['Cooking'])))
  assert.ok('error' in (await setTopicsFor(ID, 'AI' as unknown as string[])))
  const [d] = await sql`select topics from creators where x_user_id = ${ID}`
  assert.deepEqual(d.topics, [])
})

test('setEmailFor validates, trims, lowercases the domain, and clears', db, async () => {
  assert.deepEqual(await setEmailFor(ID, '  Maya@Example.COM '), { ok: true })
  assert.equal((await creatorHome(ID))?.email, 'Maya@example.com')
  for (const bad of ['maya', 'maya@', '@x.com', 'maya@x', 'a b@x.com', `${'a'.repeat(250)}@x.com`, 'a@b.com\nBcc: c@d.com']) {
    assert.deepEqual(await setEmailFor(ID, bad), { error: BAD_EMAIL }, bad)
  }
  assert.equal((await creatorHome(ID))?.email, 'Maya@example.com')
  assert.deepEqual(await setEmailFor(ID, '   '), { ok: true })
  assert.equal((await creatorHome(ID))?.email, null)
})

test('Task 9: emailBookings shows on home; the first email turns booking emails on, edits keep the state; checkEmail', db, async () => {
  assert.equal((await creatorHome(ID))?.emailBookings, true)
  await sql`update creators set email_bookings = false where x_user_id = ${ID}`
  assert.equal((await creatorHome(ID))?.emailBookings, false)
  assert.deepEqual(await setEmailFor(ID, 'maya@example.com'), { ok: true })
  assert.equal((await creatorHome(ID))?.emailBookings, true)
  assert.deepEqual(await setEmailBookingsFor(ID, false), { ok: true })
  assert.equal((await creatorHome(ID))?.emailBookings, false)
  assert.deepEqual(await setEmailBookingsFor(ID, true), { ok: true })
  assert.equal((await creatorHome(ID))?.emailBookings, true)
  // r1: editing the address keeps the on/off state; only the first address set turns emails on.
  assert.deepEqual(await setEmailBookingsFor(ID, false), { ok: true })
  assert.deepEqual(await setEmailFor(ID, 'maya2@example.com'), { ok: true })
  assert.equal((await creatorHome(ID))?.emailBookings, false)
  assert.deepEqual(await setEmailBookingsFor(ID, true), { ok: true })
  assert.deepEqual(await setEmailFor(ID, 'maya3@example.com'), { ok: true })
  assert.equal((await creatorHome(ID))?.emailBookings, true)
  // A form that promises to write turns them on, also for the address already saved; clearing one there turns nothing on.
  assert.deepEqual(await setEmailBookingsFor(ID, false), { ok: true })
  assert.equal(await emailState(ID), 'off')
  assert.deepEqual(await setEmailFor(ID, '', { turnOn: true }), { ok: true })
  assert.deepEqual([(await creatorHome(ID))?.emailBookings, await emailState(ID)], [false, 'none'])
  await sql`update creators set email = 'maya3@example.com' where x_user_id = ${ID}`
  assert.deepEqual(await setEmailFor(ID, 'nope', { turnOn: true }), { error: BAD_EMAIL })
  assert.equal(await emailState(ID), 'off')
  assert.deepEqual(await setEmailFor(ID, 'maya3@example.com', { turnOn: true }), { ok: true })
  assert.equal(await emailState(ID), 'on')
  assert.equal(checkEmail('nope'), BAD_EMAIL)
  assert.ok('ok' in (await setEmailFor(ID, " Ana.O'Brien@B\u00dcCHER.example ")))
  assert.equal((await creatorHome(ID))?.email, "Ana.O'Brien@xn--bcher-kva.example")
  assert.equal(checkEmail(''), null)
  assert.equal(checkEmail(' a@b.co '), null)
  // Only a bare address: anything a mail header could read as a name or a second address is refused, wherever one is typed.
  for (const ok of ['a.b+c-d_e@sub.example.co', 'jos\u00e9@example.com', "o'brien@example.com", 'ana@b\u00fccher.example']) assert.equal(checkEmail(ok), null, ok)
  const bad = ['<', '>', ',', ';', ':', '"', '\u2019', '`', '(', ')', '[', ']', '{', '}', '\\', ' ', '\t', '\n', '\r', '\0', '\u00a0', '\u200b', '\u202e']
  for (const c of bad) for (const e of [`a${c}b@example.com`, `ab@exa${c}mple.com`, `ab@example.c${c}om`]) assert.equal(checkEmail(e), BAD_EMAIL, JSON.stringify(e))
  for (const e of ['Ana <ana@example.com>', 'a@b.co,c@d.co', 'a@b@c.co', 'a@b', 'a@ex\uff41mple.com', '\uff41@example.com', 'jose\u0301@example.com', 'a@xn--a.com', 'a@evil.com/x', 'a@ex%61mple.com', 'a@0x7f.1', 'a@example.com.', 'a@b..co', 'a@-b.co', `${'a'.repeat(250)}@b.co`]) assert.equal(checkEmail(e), BAD_EMAIL, e)
})

test('setPayoutFor stores a checksummed address and its name; bad addresses change nothing', db, async () => {
  const MAYA = '0x5a5A5a5a5A5a5a5a5a5A5a5A5A5a5a5A5A5A5A5A'
  assert.deepEqual(await setPayoutFor(ID, MAYA.toLowerCase(), 'maya.base.eth'), { ok: true })
  assert.deepEqual((await creatorHome(ID))?.payout, { address: MAYA, name: 'maya.base.eth' })
  assert.deepEqual(await setPayoutFor(ID, DEAD, null), { ok: true })
  assert.deepEqual((await creatorHome(ID))?.payout, { address: DEAD, name: null })
  assert.ok('error' in (await setPayoutFor(ID, '0x123', 'x.eth')))
  assert.deepEqual((await creatorHome(ID))?.payout, { address: DEAD, name: null })
})

test('goLiveFor stores the payout name too', db, async () => {
  await sql`update creators set live = false where x_user_id = ${ID}`
  await goLiveFor(ID, { post: 180, video: 540, podcast: 300, quote: 90 }, DEAD, 'dead.eth')
  assert.deepEqual((await creatorHome(ID))?.payout, { address: DEAD, name: 'dead.eth' })
})

test('refreshFor: once per 24h, through lookupSelf, so name, handle and photo update', db, async () => {
  const r1 = await refreshFor(ID, { provider: fixtureProvider })
  assert.deepEqual(r1, { ok: true })
  const [c] = await sql`select handle, name, avatar_url from creators where x_user_id = ${ID}`
  assert.deepEqual([c.handle, c.name, c.avatar_url], ['maya_builds', 'Maya Chen', '/fixtures/maya_builds.png'])
  const [p] = await sql`select fetched_at > now() - interval '1 minute' as fresh from x_profiles where x_user_id = ${ID}`
  assert.equal(p.fresh, true)
  assert.deepEqual(await refreshFor(ID, { provider: fixtureProvider }), { error: UPDATED_TODAY })
  assert.equal(UPDATED_TODAY, 'Updated today already')
})

test('refreshFor when X fails keeps the old numbers and says try later', db, async () => {
  const down = { ...fixtureProvider, userByHandle: async () => { throw new Error('x down') } }
  const r = await refreshFor(ID, { provider: down })
  assert.ok('error' in r)
  assert.notEqual(r.error, UPDATED_TODAY)
  // A failed attempt still uses up today's refresh.
  assert.deepEqual(await refreshFor(ID, { provider: fixtureProvider }), { error: UPDATED_TODAY })
})

test('two refreshes at once make one X call', db, async () => {
  let calls = 0
  const counting = {
    ...fixtureProvider,
    userByHandle: async (h: string) => {
      calls++
      await new Promise((r) => setTimeout(r, 50))
      return fixtureProvider.userByHandle(h)
    },
  }
  const out = await Promise.all([refreshFor(ID, { provider: counting }), refreshFor(ID, { provider: counting })])
  assert.equal(calls, 1)
  assert.equal(out.filter((r) => 'ok' in r).length, 1)
  assert.equal(out.filter((r) => 'error' in r && r.error === UPDATED_TODAY).length, 1)
})

test('numbers fetched within 24h (e.g. at claim) count as today\'s refresh', db, async () => {
  await sql`update x_profiles set fetched_at = now() - interval '1 hour' where x_user_id = ${ID}`
  let calls = 0
  const counting = { ...fixtureProvider, userByHandle: async (h: string) => (calls++, fixtureProvider.userByHandle(h)) }
  assert.deepEqual(await refreshFor(ID, { provider: counting }), { error: UPDATED_TODAY })
  assert.equal(calls, 0)
})

test('a new creator row has post, video and quote post on, anyone may request', db, async () => {
  const [c] = await sql`select formats_on, request_rule, request_min_followers, wont_do from creators where x_user_id = ${ID}`
  assert.deepEqual(c.formats_on, ['post', 'video', 'quote'])
  assert.equal(c.request_rule, 'anyone')
  assert.equal(c.request_min_followers, null)
  assert.equal(c.wont_do, null)
})

test('setFormatsFor needs one format, saves a valid set, drops unknown ones', db, async () => {
  assert.deepEqual(await setFormatsFor(ID, []), { error: 'Keep at least one format on.' })
  assert.deepEqual(await setFormatsFor(ID, ['nope' as any]), { error: 'Keep at least one format on.' })
  assert.deepEqual(await setFormatsFor(ID, ['post', 'podcast', 'post']), { ok: true })
  const [c] = await sql`select formats_on from creators where x_user_id = ${ID}`
  assert.deepEqual(c.formats_on, ['post', 'podcast'])
  // Reply is not on sale: never stored, and it doesn't count as the one format that stays on.
  assert.deepEqual(await setFormatsFor(ID, ['reply', 'post']), { ok: true })
  assert.deepEqual((await sql`select formats_on from creators where x_user_id = ${ID}`)[0].formats_on, ['post'])
  assert.deepEqual(await setFormatsFor(ID, ['reply']), { error: 'Keep at least one format on.' })
  assert.ok('error' in (await setFormatsFor('nobody', ['post'])))
})

test('setFormatsFor: turning a format on needs its price first; one already on can stay', db, async () => {
  await sql`update creators set price_video = null, price_podcast = null, price_quote = null, formats_on = '{post,quote}' where x_user_id = ${ID}`
  const on = async () => (await sql`select formats_on from creators where x_user_id = ${ID}`)[0].formats_on
  assert.deepEqual(await setFormatsFor(ID, ['post', 'quote', 'video']), { error: 'Set your price for a video first.' })
  assert.deepEqual(await setFormatsFor(ID, ['post', 'podcast']), { error: 'Set your price for a podcast mention first.' })
  assert.deepEqual(await on(), ['post', 'quote'])
  await savePricesFor(ID, { video: 600 })
  // The quote post was on before it had its own price: it stays on.
  assert.deepEqual(await setFormatsFor(ID, ['post', 'quote', 'video']), { ok: true })
  assert.deepEqual(await on(), ['post', 'video', 'quote'])
})

test('setWontDoFor trims, keeps 280, refuses 281, clears on blank', db, async () => {
  assert.deepEqual(await setWontDoFor(ID, '  no gambling  '), { ok: true })
  assert.equal((await sql`select wont_do from creators where x_user_id = ${ID}`)[0].wont_do, 'no gambling')
  assert.deepEqual(await setWontDoFor(ID, 'a'.repeat(280)), { ok: true })
  assert.ok('error' in (await setWontDoFor(ID, 'a'.repeat(281))))
  assert.equal((await sql`select wont_do from creators where x_user_id = ${ID}`)[0].wont_do, 'a'.repeat(280))
  assert.deepEqual(await setWontDoFor(ID, '   '), { ok: true })
  assert.equal((await sql`select wont_do from creators where x_user_id = ${ID}`)[0].wont_do, null)
})

test('setRequestRuleFor saves each rule and checks the follower number', db, async () => {
  assert.deepEqual(await setRequestRuleFor(ID, { kind: 'verified' }), { ok: true })
  assert.equal((await sql`select request_rule from creators where x_user_id = ${ID}`)[0].request_rule, 'verified')
  assert.deepEqual(await setRequestRuleFor(ID, { kind: 'min_followers', min: 2500 }), { ok: true })
  const [a] = await sql`select request_rule, request_min_followers from creators where x_user_id = ${ID}`
  assert.deepEqual({ ...a }, { request_rule: 'min_followers', request_min_followers: 2500 })
  assert.ok('error' in (await setRequestRuleFor(ID, { kind: 'min_followers', min: 0 })))
  assert.ok('error' in (await setRequestRuleFor(ID, { kind: 'min_followers', min: 10_000_001 })))
  assert.ok('error' in (await setRequestRuleFor(ID, { kind: 'min_followers', min: 1.5 })))
  assert.deepEqual(await setRequestRuleFor(ID, { kind: 'anyone' }), { ok: true })
  const [b] = await sql`select request_rule, request_min_followers from creators where x_user_id = ${ID}`
  assert.deepEqual({ ...b }, { request_rule: 'anyone', request_min_followers: null })
})

test('creatorHome returns the rule, the note and the formats', db, async () => {
  await setRequestRuleFor(ID, { kind: 'min_followers', min: 1000 })
  await setWontDoFor(ID, 'no casinos')
  const h = await creatorHome(ID)
  assert.deepEqual(h?.rule, { kind: 'min_followers', min: 1000 })
  assert.equal(h?.wontDo, 'no casinos')
  assert.deepEqual(h?.formats, ['post', 'video', 'quote'])
})

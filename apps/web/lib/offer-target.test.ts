import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from './db'
import { isTestDb, resetKitForTests } from './test-db'
import { ensurePlaceholder, findOffer, offerTarget, REFUSAL } from './offer-target'
import { allowColdLookup } from './rate-limit'
import { upsertCreatorFromX } from './auth/session'
import { fixtureProvider } from './x/fixture'
import { insertRequest } from './booking/store'
import { newCode } from './booking/code'
import type { XProvider, XUserProfile } from './x/provider'

process.env.KIT_FIXTURE_X = '1'
const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const D = 24 * 3600_000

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

const spend = async () => Number((await sql`select coalesce(sum(usd), 0) as usd from x_spend`)[0].usd)
type Tx = Parameters<typeof ensurePlaceholder>[0]
const placeholder = (xUserId: string) => sql.begin((tx) => ensurePlaceholder(tx as unknown as Tx, xUserId)) as Promise<Awaited<ReturnType<typeof ensurePlaceholder>>>

test('REFUSAL lines, word for word', () => {
  assert.equal(REFUSAL.protected('locked_acct'), "@locked_acct's account is private. Offers go to public accounts.")
  assert.equal(REFUSAL.not_found('nobody_here'), "There's no X account called @nobody_here.")
  assert.equal(REFUSAL.invalid('a b'), "That isn't an X handle.")
  assert.equal(REFUSAL.busy('x'), "X isn't answering right now. Try again in a minute.")
  assert.equal(REFUSAL.paused('x'), 'Checking X is paused for now. Try again later.')
})

test('a live creator answers live with no X call', db, async () => {
  await sql`insert into creators (x_user_id, handle, handle_lc, name, live) values ('fx-maya_builds', 'maya_builds', 'maya_builds', 'Maya', true)`
  const before = await spend()
  assert.deepEqual(await offerTarget('@Maya_Builds'), { kind: 'live', handle: 'maya_builds' })
  assert.equal(await spend(), before)
  assert.equal((await sql`select 1 from x_profiles`).length, 0)
})

test('a public account not on EarnKit answers unclaimed, cold or with too few posts', db, async () => {
  assert.deepEqual(await offerTarget('new_voice'), {
    kind: 'unclaimed',
    handle: 'new_voice',
    name: 'New Voice',
    avatarUrl: '/fixtures/new_voice.png',
    xUserId: 'fx-new_voice',
  })
  const few = await offerTarget('few_posts')
  assert.equal(few.kind, 'unclaimed')
  assert.equal(few.kind === 'unclaimed' && few.xUserId, 'fx-few_posts')
})

test('protected, unknown and invalid handles are refused in plain words', db, async () => {
  assert.deepEqual(await offerTarget('locked_acct'), { kind: 'refused', reason: 'protected', message: "@locked_acct's account is private. Offers go to public accounts." })
  assert.deepEqual(await offerTarget('nobody_here'), { kind: 'refused', reason: 'not_found', message: "There's no X account called @nobody_here." })
  assert.deepEqual(await offerTarget('a b'), { kind: 'refused', reason: 'invalid', message: "That isn't an X handle." })
})

test('no X credentials is paused; the caller allowance used up is busy', db, async () => {
  const off: XProvider = { ...fixtureProvider, ready: () => false }
  assert.deepEqual(await offerTarget('new_voice', { provider: off }), { kind: 'refused', reason: 'paused', message: 'Checking X is paused for now. Try again later.' })
  assert.deepEqual(await offerTarget('new_voice', { allowCold: () => false }), { kind: 'refused', reason: 'busy', message: "X isn't answering right now. Try again in a minute." })
  assert.equal(await spend(), 0)
})

// ---- the placeholder ----

const NEW_VOICE = async (): Promise<XUserProfile> => (await fixtureProvider.userByHandle('new_voice')) as XUserProfile

test('placeholder then sign-in by the same x_user_id is one row with the booking', db, async () => {
  assert.equal((await offerTarget('new_voice')).kind, 'unclaimed')
  const p = await placeholder('fx-new_voice')
  assert.ok(!('error' in p))
  assert.equal(p.handle, 'new_voice')
  const [row] = await sql`select live, name, avatar_url from creators where id = ${p.id}`
  assert.equal(row.live, false)
  assert.equal(row.name, 'New Voice')
  const [f] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values ('fx-tom', 'devtom', 'devtom', 'Tom') returning id`
  const now = new Date()
  const b = await insertRequest({
    code: newCode(), creatorId: p.id, founderId: Number(f.id), format: 'post', brief: 'Show it', priceCents: 15000,
    preferredAt: new Date(now.getTime() + 9 * D), link: null, mustTag: null, now, unclaimed: true,
  })
  // The same person signs in with X later.
  const signed = await upsertCreatorFromX(await NEW_VOICE())
  assert.equal(signed.id, p.id)
  const [{ n }] = await sql`select count(*)::int as n from creators where x_user_id = 'fx-new_voice'`
  assert.equal(n, 1)
  const [bk] = await sql`select creator_id from bookings where id = ${b.id}`
  assert.equal(Number(bk.creator_id), p.id)
  const [after] = await sql`select live from creators where id = ${p.id}`
  assert.equal(after.live, false)
})

test('an existing row keeps everything', db, async () => {
  await offerTarget('new_voice')
  await sql`insert into creators (x_user_id, handle, handle_lc, name, price_post) values ('fx-new_voice', 'new_voice', 'new_voice', 'My Name', 250)`
  const p = await placeholder('fx-new_voice')
  assert.ok(!('error' in p))
  const [row] = await sql`select name, price_post, live from creators where x_user_id = 'fx-new_voice'`
  assert.deepEqual({ name: row.name, price: row.price_post, live: row.live }, { name: 'My Name', price: 250, live: false })
})

test('a placeholder row holding the handle is parked', db, async () => {
  await offerTarget('new_voice')
  await sql`insert into creators (x_user_id, handle, handle_lc, name, placeholder) values ('old-id', 'new_voice', 'new_voice', 'Old placeholder', true)`
  const p = await placeholder('fx-new_voice')
  assert.ok(!('error' in p))
  const [old] = await sql`select handle_lc from creators where x_user_id = 'old-id'`
  assert.equal(old.handle_lc, '~old-id')
  const [mine] = await sql`select handle_lc, placeholder, live from creators where x_user_id = 'fx-new_voice'`
  assert.deepEqual({ lc: mine.handle_lc, placeholder: mine.placeholder, live: mine.live }, { lc: 'new_voice', placeholder: true, live: false })
})

test('a signed-in non-live row holding the handle is never parked (refused as busy)', db, async () => {
  await offerTarget('new_voice')
  // Signed in once (placeholder false), never went live.
  await upsertCreatorFromX({ ...(await NEW_VOICE()), id: 'old-id' })
  assert.deepEqual(await placeholder('fx-new_voice'), { error: "X isn't answering right now. Try again in a minute." })
  const [old] = await sql`select handle_lc from creators where x_user_id = 'old-id'`
  assert.equal(old.handle_lc, 'new_voice')
  assert.equal((await sql`select 1 from creators where x_user_id = 'fx-new_voice'`).length, 0)
})

test('sign-in clears placeholder', db, async () => {
  await offerTarget('new_voice')
  const p = await placeholder('fx-new_voice')
  assert.ok(!('error' in p))
  assert.equal((await sql`select placeholder from creators where id = ${p.id}`)[0].placeholder, true)
  await upsertCreatorFromX(await NEW_VOICE())
  const [row] = await sql`select placeholder, live from creators where id = ${p.id}`
  assert.deepEqual({ placeholder: row.placeholder, live: row.live }, { placeholder: false, live: false })
})

test('a stale cache tying the handle to a member: the creators row holding the handle wins', db, async () => {
  // The newest X read says new_voice is fx-member (live under another handle now); a signed-in row holds new_voice.
  await sql`insert into creators (x_user_id, handle, handle_lc, name, live) values ('fx-member', 'renamed', 'renamed', 'Member', true)`
  await sql`insert into creators (x_user_id, handle, handle_lc, name) values ('fx-holder', 'new_voice', 'new_voice', 'Holder')`
  await sql`insert into x_profiles (x_user_id, handle, handle_lc, name, typical_reach, fetched_at) values ('fx-member', 'new_voice', 'new_voice', 'Member', 9000, now())`
  const before = await spend()
  const t = await offerTarget('new_voice')
  assert.equal(t.kind, 'unclaimed')
  assert.equal(t.kind === 'unclaimed' && t.xUserId, 'fx-holder')
  assert.equal(await spend(), before)
})

test('a live row holding the handle is never parked (refused as busy)', db, async () => {
  await offerTarget('new_voice')
  await sql`insert into creators (x_user_id, handle, handle_lc, name, live) values ('old-id', 'new_voice', 'new_voice', 'Live holder', true)`
  assert.deepEqual(await placeholder('fx-new_voice'), { error: "X isn't answering right now. Try again in a minute." })
  const [old] = await sql`select handle_lc from creators where x_user_id = 'old-id'`
  assert.equal(old.handle_lc, 'new_voice')
  assert.equal((await sql`select 1 from creators where x_user_id = 'fx-new_voice'`).length, 0)
})

test('protected profile makes no placeholder', db, async () => {
  await offerTarget('locked_acct')
  assert.deepEqual(await placeholder('fx-locked_acct'), { error: "@locked_acct's account is private. Offers go to public accounts." })
  assert.equal((await sql`select 1 from creators`).length, 0)
})

// ---- the /creators box (findOfferAction) ----

function spy(): XProvider & { users: number; posts: number } {
  const s = {
    ...fixtureProvider,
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
  }
  return s
}

test('findOfferAction cold lookup charges once; the /@handle page view after it charges nothing', db, async () => {
  const p = spy()
  const ip = 'find-offer-ip'
  assert.deepEqual(await findOffer('@New_Voice', ip, { provider: p }), { href: '/@new_voice' })
  const charged = await spend()
  assert.ok(charged > 0)
  const calls = p.users + p.posts
  // The page resolves the same handle with the same per-IP policy: the cache answers.
  const page = await offerTarget('new_voice', { allowCold: () => allowColdLookup(ip), provider: p })
  assert.equal(page.kind, 'unclaimed')
  assert.equal(await spend(), charged)
  assert.equal(p.users + p.posts, calls)
})

test('findOffer: a live creator goes to their page with no X call; refusals come back in plain words', db, async () => {
  await sql`insert into creators (x_user_id, handle, handle_lc, name, live) values ('fx-maya_builds', 'maya_builds', 'maya_builds', 'Maya', true)`
  assert.deepEqual(await findOffer('maya_builds', 'find-ip-2'), { href: '/@maya_builds' })
  assert.equal(await spend(), 0)
  assert.deepEqual(await findOffer('locked_acct', 'find-ip-2'), { error: "@locked_acct's account is private. Offers go to public accounts." })
  assert.deepEqual(await findOffer('nobody_here', 'find-ip-2'), { error: "There's no X account called @nobody_here." })
  assert.deepEqual(await findOffer('not a handle', 'find-ip-2'), { error: "That isn't an X handle." })
})

test('two first offers to the same new handle at once: both succeed, one creators row', db, async () => {
  await offerTarget('new_voice')
  // Several rounds: without the per-handle lock the second insert can trip the handle_lc unique index.
  for (let round = 0; round < 8; round++) {
    await sql`delete from creators where x_user_id = 'fx-new_voice'`
    const [a, b] = await Promise.all([placeholder('fx-new_voice'), placeholder('fx-new_voice')])
    assert.ok(!('error' in a), 'error' in a ? a.error : '')
    assert.ok(!('error' in b), 'error' in b ? b.error : '')
    assert.equal(a.id, b.id)
    const [{ n }] = await sql`select count(*)::int as n from creators where handle_lc = 'new_voice' or x_user_id = 'fx-new_voice'`
    assert.equal(n, 1)
  }
})

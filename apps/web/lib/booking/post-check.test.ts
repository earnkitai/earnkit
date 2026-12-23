import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { act, authorizeAndFund, getBooking, settle } from './store'
import { newCode } from './code'
import { bookingsNeedingOwner } from './admin'
import { seedAccept, seedPayment, seedRequest } from './test-seed'
import type { Booking, Format } from './machine'
import type { XTweet } from '../x/provider'
import { checkPost, hasMustLink, hasMustTag, parsePostUrl, pastePost, rereadPost, verifySubmitted, MAX_POST_CHECKS } from './post-check'
import { FIXTURE_POSTS, fixtureProvider } from '../x/fixture'
import { parseDate } from './request'
import { sweep } from './sweep'
import { chargeX, currentMonth } from '../x/spend'
import { XApiError } from '../x/real'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const MAYA = 'fx-maya'

async function person(xId: string, handle: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, payout_address) values (${xId}, ${handle}, ${handle.toLowerCase()}, ${handle}, ${payout}) returning id`
  return Number(r.id)
}

type FundOpts = { link?: string | null; tag?: string | null; creatorX?: string; payAt?: Date; dueAt?: Date; format?: Format; target?: { postId: string; url: string } }

/**
 * A funded (Locked) Video booking, through the real path: request at t, the creator's yes at t + 1h (due
 * t + 10d), the PaymentInfo built and authorized at `payAt` (default t + 1h). The creator posts after paying.
 */
async function funded(t: Date, ids?: { creatorId: number; founderId: number }, link: string | null = null, o: FundOpts = {}): Promise<Booking> {
  const creatorX = o.creatorX ?? MAYA
  const creatorId = ids?.creatorId ?? (await person(creatorX, 'maya_builds', WALLET))
  const founderId = ids?.founderId ?? (await person('fx-tom', 'devtom'))
  const yes = new Date(t.getTime() + H)
  const payAt = o.payAt ?? yes
  const b = await seedRequest({ creatorId, founderId, link: o.link !== undefined ? o.link : link, mustTag: o.tag ?? null, format: o.format, target: o.target, now: t })
  await seedAccept(b.code, creatorX, WALLET, yes, o.dueAt ?? new Date(t.getTime() + 10 * 24 * H))
  await seedPayment(b.code, payAt, { payer: PAYER })
  const f = await authorizeAndFund(b.code, 'fx-tom', '0x1234', PAYER, payAt)
  assert.ok(!('error' in f), 'error' in f ? f.error : '')
  assert.equal(f.state, 'funded')
  return f
}

/** A provider that serves one post and counts reads. */
function provider(post: XTweet | 'not_found' | null, ready = true) {
  const p = {
    reads: 0,
    ready: () => ready,
    async tweetById(_id: string) {
      p.reads++
      if (post === null) throw new Error('x down')
      return post
    },
  }
  return p
}

const URL_OF = (id = '1870000000000000001') => `https://x.com/maya_builds/status/${id}`

beforeEach(async () => {
  fakeEscrowControl.reset()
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

test('parsePostUrl: x.com and twitter.com status links only', () => {
  assert.deepEqual(parsePostUrl('https://x.com/maya_builds/status/1870000000000000001'), { postId: '1870000000000000001', url: 'https://x.com/maya_builds/status/1870000000000000001' })
  assert.equal(parsePostUrl('https://twitter.com/maya_builds/status/123?s=20')?.postId, '123')
  assert.equal(parsePostUrl('  https://www.x.com/maya_builds/status/123/photo/1 ')?.postId, '123')
  assert.equal(parsePostUrl('https://mobile.twitter.com/maya_builds/status/123')?.postId, '123')
  assert.equal(parsePostUrl('x.com/maya_builds/status/123')?.postId, '123')
  assert.deepEqual(parsePostUrl('https://x.com/i/web/status/1870000000000000001'), { postId: '1870000000000000001', url: 'https://x.com/i/web/status/1870000000000000001' })
  for (const bad of ['', 'hello', 'https://evil.com/maya/status/123', 'https://x.com.evil.com/a/status/1', 'https://x.com/maya_builds', 'https://x.com/maya/status/abc', 'javascript:alert(1)', 'https://user:pw@x.com/a/status/1'])
    assert.equal(parsePostUrl(bad), null, bad)
})

test('checkPost accepts mayaMustHaves on a funded booking with link and tag (the fixture X provider)', db, async () => {
  const t = clockNow()
  const b = await funded(t, undefined, null, { creatorX: 'fx-maya_builds', link: 'https://draftbase.dev', tag: 'devtom' })
  // The fixture post is made at read time (the app clock): read it 2h ahead, after the payment at t + 1h.
  const saved = process.env.KIT_NOW_OFFSET_MS
  process.env.KIT_NOW_OFFSET_MS = String(2 * H)
  let r: Awaited<ReturnType<typeof checkPost>>
  try {
    r = await checkPost(b, `https://x.com/maya_builds/status/${FIXTURE_POSTS.mayaMustHaves}`, { provider: fixtureProvider, now: new Date(t.getTime() + 3 * H) })
  } finally {
    if (saved === undefined) delete process.env.KIT_NOW_OFFSET_MS
    else process.env.KIT_NOW_OFFSET_MS = saved
  }
  assert.ok(!('error' in r) && !('unverified' in r), JSON.stringify(r))
  assert.equal(r.postId, FIXTURE_POSTS.mayaMustHaves)
  assert.match(r.text, /https:\/\/draftbase\.dev/)
  assert.match(r.text, /@devtom/)
  const [s] = await sql`select usd from x_spend`
  assert.equal(Number(s.usd), 0.005)
})

test('checkPost: a booking without must-haves needs no link and no tag', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const p = provider({ authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase is great', impressions: 10, kind: 'post' as const, refs: [], conversationId: null })
  const r = await checkPost(b, URL_OF(), { provider: p, now: new Date(t.getTime() + 3 * H) })
  assert.ok(!('error' in r))
})

test('checkPost rejects each case with one line', db, async () => {
  const t = clockNow()
  const b = await funded(t, undefined, null, { link: 'https://draftbase.dev', tag: 'devtom' })
  const at = new Date(t.getTime() + 3 * H)
  const ok = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Try https://draftbase.dev with @devtom', impressions: 5, kind: 'post' as const, refs: [], conversationId: null }
  const check = (post: XTweet | 'not_found' | null, url = URL_OF()) => checkPost(b, url, { provider: provider(post), now: at })

  assert.ok(!('error' in (await check(ok))))
  assert.deepEqual(await check({ ...ok, authorId: 'fx-someone' }), { error: "That post isn't from @maya_builds." })
  assert.deepEqual(await check({ ...ok, createdAt: new Date(t.getTime() + 30 * 60_000) }), { error: 'That post is from before the payment.' })
  assert.deepEqual(await check({ ...ok, createdAt: new Date(b.dueAt!.getTime() + 1000) }), { error: 'That post is after the due date.' })
  assert.deepEqual(await check({ ...ok, text: 'Try Draftbase with @devtom' }), { error: 'Add your link: draftbase.dev' })
  assert.deepEqual(await check({ ...ok, text: 'Try https://draftbase.dev.evil.com with @devtom' }), { error: 'Add your link: draftbase.dev' })
  assert.deepEqual(await check({ ...ok, text: 'Try https://draftbase.dev with @devtomx' }), { error: 'Tag @devtom in the post.' })
  // The link is checked before the tag.
  assert.deepEqual(await check({ ...ok, text: 'nothing here' }), { error: 'Add your link: draftbase.dev' })
  assert.deepEqual(await check({ ...ok, kind: 'repost' }), { error: "Post it yourself. Reposts don't count." })
  assert.deepEqual(await check({ ...ok, kind: 'reply' }), { error: 'Post it on your timeline, not as a reply.' })
  assert.deepEqual(await check('not_found'), { error: "We can't see that post." })
  assert.deepEqual(await check(ok, 'https://example.com/post/1'), { error: 'Paste a link to your post on X.' })
  // X unreachable is not a refusal: the link is kept for a later check (6a).
  assert.deepEqual(await check(null), { unverified: 'unreachable', postId: '1870000000000000001', url: URL_OF() })
})

test('I-1: due "Dec 29" is the end of Dec 29 UTC: a post at 18:00 UTC that day passes, one after midnight is late', db, async () => {
  const t = clockNow()
  const dayIso = new Date(t.getTime() + 7 * 24 * H).toISOString().slice(0, 10)
  const due = parseDate(dayIso)
  assert.equal(due.toISOString(), `${dayIso}T23:59:59.999Z`)
  const b = await funded(t, undefined, null, { dueAt: due })
  assert.equal(b.dueAt!.toISOString(), `${dayIso}T23:59:59.999Z`)
  const post = (iso: string) => ({ authorId: MAYA, createdAt: new Date(iso), text: 'Draftbase', impressions: 5, kind: 'post' as const, refs: [], conversationId: null })
  const at = new Date(t.getTime() + 3 * H)
  assert.ok(!('error' in (await checkPost(b, URL_OF(), { provider: provider(post(`${dayIso}T18:00:00Z`)), now: at }))))
  assert.ok(!('error' in (await checkPost(b, URL_OF(), { provider: provider(post(`${dayIso}T23:59:59Z`)), now: at }))))
  const next = new Date(due.getTime() + 1).toISOString()
  assert.deepEqual(await checkPost(b, URL_OF(), { provider: provider(post(next)), now: at }), { error: 'That post is after the due date.' })
})

test('checkPost: the must-have link shows without its scheme, www or trailing slash', db, async () => {
  const t = clockNow()
  const b = await funded(t, undefined, null, { link: 'https://www.draftbase.com/launch/' })
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'no link', impressions: 5, kind: 'post' as const, refs: [], conversationId: null }
  assert.deepEqual(await checkPost(b, URL_OF(), { provider: provider(post), now: new Date(t.getTime() + 3 * H) }), { error: 'Add your link: draftbase.com/launch' })
})

test('M5: checkPost counts from funded_at, not the yes: a post between the yes and the payment is refused', db, async () => {
  const t = new Date(Math.floor(clockNow().getTime() / 1000) * 1000 + 400)
  // Yes at t + 1h, paid at t + 5h.
  const b = await funded(t, undefined, null, { payAt: new Date(t.getTime() + 5 * H) })
  assert.ok(b.acceptedAt!.getTime() < b.fundedAt!.getTime())
  const at = new Date(t.getTime() + 6 * H)
  const post = (createdAt: Date) => ({ authorId: MAYA, createdAt, text: '', impressions: 1, kind: 'post' as const, refs: [], conversationId: null })
  assert.deepEqual(await checkPost(b, URL_OF(), { provider: provider(post(new Date(t.getTime() + 2 * H))), now: at }), { error: 'That post is from before the payment.' })
  // X gives created_at to the second: a post in the same second as the payment counts.
  const sec = new Date(Math.floor(b.fundedAt!.getTime() / 1000) * 1000)
  assert.ok(!('error' in (await checkPost(b, URL_OF(), { provider: provider(post(sec)), now: at }))))
  assert.deepEqual(await checkPost(b, URL_OF(), { provider: provider(post(new Date(sec.getTime() - 1000))), now: at }), { error: 'That post is from before the payment.' })
})

test('checkPost refuses an accepted (unpaid) request, with no X read', db, async () => {
  const t = clockNow()
  const creatorId = await person(MAYA, 'maya_builds', WALLET)
  const founderId = await person('fx-tom', 'devtom')
  const r = await seedRequest({ creatorId, founderId, now: t })
  const yes = await seedAccept(r.code, MAYA, WALLET, new Date(t.getTime() + H))
  assert.equal(yes.state, 'accepted')
  const p = provider({ authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 0, kind: 'post' as const, refs: [], conversationId: null })
  assert.deepEqual(await checkPost(yes, URL_OF(), { provider: p, now: new Date(t.getTime() + 3 * H) }), { error: "This booking can't do that now." })
  assert.deepEqual(await pastePost(yes, { xUserId: MAYA }, URL_OF(), { provider: p, now: new Date(t.getTime() + 3 * H) }), { error: "This booking can't do that now." })
  assert.equal(p.reads, 0)
  assert.equal((await getBooking(yes.code))!.state, 'accepted')
})

test('checkPost: a non-X link, a booking not funded (an unpaid yes), or a post used elsewhere costs no X read', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const p = provider({ authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 0, kind: 'post' as const, refs: [], conversationId: null })
  assert.deepEqual(await checkPost(b, 'nope', { provider: p, now: new Date(t.getTime() + 3 * H) }), { error: 'Paste a link to your post on X.' })
  assert.deepEqual(await checkPost({ ...b, state: 'accepted' }, URL_OF(), { provider: p, now: new Date(t.getTime() + 3 * H) }), { error: "This booking can't do that now." })
  const [other] = await sql`insert into bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, state, salt, post_id, created_at, updated_at)
    values (84532, ${newCode()}, ${b.creatorId}, ${b.founderId}, 'post', 'x', 100, 10, 110, 'released', '1', '999', now(), now()) returning id`
  assert.ok(other)
  assert.deepEqual(await checkPost(b, URL_OF('999'), { provider: p, now: new Date(t.getTime() + 3 * H) }), { error: 'That post is already used for another booking.' })
  assert.equal(p.reads, 0)
})

test('checkPost: reposts and replies are refused, quotes count', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const at = new Date(t.getTime() + 3 * H)
  const post = (kind: XTweet['kind']) => ({ authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase', impressions: 9, kind, refs: [], conversationId: null })
  assert.deepEqual(await checkPost(b, URL_OF(), { provider: provider(post('repost')), now: at }), { error: "Post it yourself. Reposts don't count." })
  assert.deepEqual(await checkPost(b, URL_OF(), { provider: provider(post('reply')), now: at }), { error: 'Post it on your timeline, not as a reply.' })
  assert.ok(!('error' in (await checkPost(b, URL_OF(), { provider: provider(post('quote')), now: at }))))
})

// ---- v7.4: a reply or a quote post is checked against the founder's post ----

const TARGET = { postId: '1860000000000000001', url: 'https://x.com/devtom/status/1860000000000000001' }
const OTHER_ID = '1860000000000000099'
const NOT_REPLY = "That isn't a reply to the post they asked for."
const NOT_QUOTE = "That isn't a quote of the post they asked for."
const repliedTo = (id: string) => ({ type: 'replied_to' as const, id })
const quoted = (id: string) => ({ type: 'quoted' as const, id })
const tweet = (t: Date, kind: XTweet['kind'], refs: XTweet['refs'], conversationId: string | null = '1870000000000000001'): XTweet => ({
  authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase', impressions: 9, kind, refs, conversationId,
})
/** One line per post: null when it counts, else the refusal. */
async function verdicts(b: Booking, t: Date, posts: XTweet[]): Promise<(string | null)[]> {
  const out: (string | null)[] = []
  for (const p of posts) {
    const r = await checkPost(b, URL_OF(), { provider: provider(p), now: new Date(t.getTime() + 3 * H) })
    out.push('error' in r ? r.error : null)
  }
  return out
}

test('checkPost, reply: a reply to the target or deeper in its conversation counts, anything else is refused', db, async () => {
  const t = clockNow()
  const b = await funded(t, undefined, null, { format: 'reply', target: TARGET })
  const got = await verdicts(b, t, [
    tweet(t, 'reply', [repliedTo(TARGET.postId)], OTHER_ID),
    tweet(t, 'reply', [repliedTo(OTHER_ID)], TARGET.postId),
    tweet(t, 'reply', [repliedTo(TARGET.postId), quoted(OTHER_ID)], TARGET.postId),
    tweet(t, 'post', []),
    tweet(t, 'reply', [repliedTo(OTHER_ID)], OTHER_ID),
    tweet(t, 'quote', [quoted(TARGET.postId)]),
    tweet(t, 'repost', [{ type: 'retweeted', id: TARGET.postId }]),
  ])
  assert.deepEqual(got, [null, null, null, NOT_REPLY, NOT_REPLY, NOT_REPLY, NOT_REPLY])
})

test('checkPost, quote: a quote of the target counts, even inside a reply; anything else is refused', db, async () => {
  const t = clockNow()
  const b = await funded(t, undefined, null, { format: 'quote', target: TARGET })
  const got = await verdicts(b, t, [
    tweet(t, 'quote', [quoted(TARGET.postId)]),
    tweet(t, 'reply', [repliedTo(OTHER_ID), quoted(TARGET.postId)], OTHER_ID),
    tweet(t, 'reply', [repliedTo(TARGET.postId)], TARGET.postId),
    tweet(t, 'quote', [quoted(OTHER_ID)]),
    tweet(t, 'post', []),
    tweet(t, 'repost', [{ type: 'retweeted', id: TARGET.postId }]),
  ])
  assert.deepEqual(got, [null, null, NOT_QUOTE, NOT_QUOTE, NOT_QUOTE, NOT_QUOTE])
})

test('the fixture reply and quote of tomPost pass for a booking that asks for them, and not for each other', db, async () => {
  const t = clockNow()
  const target = { postId: FIXTURE_POSTS.tomPost, url: `https://x.com/devtom/status/${FIXTURE_POSTS.tomPost}` }
  const reply = await funded(t, undefined, null, { format: 'reply', target, creatorX: 'fx-maya_builds' })
  const quote = await funded(t, { creatorId: reply.creatorId, founderId: reply.founderId }, null, { format: 'quote', target, creatorX: 'fx-maya_builds' })
  const check = async (b: Booking, id: string) => {
    const r = await checkPost(b, URL_OF(id), { provider: fixtureProvider, now: new Date(t.getTime() + 3 * H) })
    return 'error' in r ? r.error : 'postId' in r ? r.postId : null
  }
  // The fixture posts are made at read time: the booking was paid before that.
  await sql`update bookings set funded_at = ${new Date(t.getTime() - H)}`
  const at = async (code: string) => (await getBooking(code))!
  assert.equal(await check(await at(reply.code), FIXTURE_POSTS.mayaReply), FIXTURE_POSTS.mayaReply)
  assert.equal(await check(await at(quote.code), FIXTURE_POSTS.mayaQuote), FIXTURE_POSTS.mayaQuote)
  assert.equal(await check(await at(reply.code), FIXTURE_POSTS.mayaQuote), NOT_REPLY)
  assert.equal(await check(await at(quote.code), FIXTURE_POSTS.mayaReply), NOT_QUOTE)
})

test('checkPost: a reply booking with no target stored never passes', db, async () => {
  const t = clockNow()
  const b = await funded(t, undefined, null, { format: 'reply' })
  assert.deepEqual(await verdicts(b, t, [tweet(t, 'post', [], null)]), [NOT_REPLY])
})

test('verifySubmitted (the sweep) refuses a waiting link that is not a reply to the target', db, async () => {
  const t = clockNow()
  const b = await funded(t, undefined, null, { format: 'reply', target: TARGET })
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  assert.equal(await verifySubmitted(b.code, { provider: provider(tweet(t, 'post', [])), now: new Date(t.getTime() + 4 * H) }), 'rejected')
  assert.equal((await getBooking(b.code))!.postRejectReason, NOT_REPLY)
})

test('checkPost: an /i/web/status link is checked by author_id alone', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const at = new Date(t.getTime() + 3 * H)
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 3, kind: 'post' as const, refs: [], conversationId: null }
  const r = await checkPost(b, 'https://x.com/i/web/status/1870000000000000001', { provider: provider(post), now: at })
  assert.ok(!('error' in r) && !('unverified' in r))
  assert.deepEqual({ postId: r.postId, impressions: r.impressions, url: r.url }, { postId: '1870000000000000001', impressions: 3, url: 'https://x.com/i/web/status/1870000000000000001' })
  assert.deepEqual(await checkPost(b, 'https://x.com/i/web/status/1', { provider: provider({ ...post, authorId: 'fx-other' }), now: at }), { error: "That post isn't from @maya_builds." })
})

test('checkPost: 30 checks per booking, counted in the DB before the charge; the 31st reads nothing', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const at = new Date(t.getTime() + 3 * H)
  const p = provider('not_found')
  for (let i = 0; i < MAX_POST_CHECKS; i++) assert.deepEqual(await checkPost(b, URL_OF(), { provider: p, now: at }), { error: "We can't see that post." })
  assert.equal(p.reads, 30)
  assert.deepEqual(await checkPost(b, URL_OF(), { provider: p, now: at }), { error: 'Too many tries. Contact EarnKit.' })
  assert.equal(p.reads, 30)
  const [r] = await sql`select post_checks from bookings where id = ${b.id}`
  assert.equal(r.post_checks, 30)
  const [s] = await sql`select usd from x_spend`
  assert.equal(Number(s.usd), 0.15)
})

test('two pastes of the same post on two bookings at once: exactly one goes live, the other is told why', db, async () => {
  const t = clockNow()
  const first = await funded(t)
  // A second funded booking for the same creator and founder.
  const second = await funded(t, { creatorId: first.creatorId, founderId: first.founderId })
  const at = new Date(t.getTime() + 3 * H)
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 1, kind: 'post' as const, refs: [], conversationId: null }
  // Both checks pass before either goes live (the read-time check can't see the other).
  const paste = async (b: Booking) => {
    const r = await checkPost(b, URL_OF(), { provider: provider(post), now: at })
    if ('error' in r) return r
    return act(b.code, { xUserId: MAYA }, 'live', { liveUrl: r.url, postId: r.postId }, at)
  }
  const [c1, c2] = await Promise.all([checkPost(first, URL_OF(), { provider: provider(post), now: at }), checkPost(second, URL_OF(), { provider: provider(post), now: at })])
  assert.ok(!('error' in c1) && !('error' in c2))
  const results = await Promise.all([
    act(first.code, { xUserId: MAYA }, 'live', { liveUrl: URL_OF(), postId: '1870000000000000001' }, at),
    act(second.code, { xUserId: MAYA }, 'live', { liveUrl: URL_OF(), postId: '1870000000000000001' }, at),
  ])
  const errors = results.filter((r) => 'error' in r)
  assert.equal(errors.length, 1)
  assert.deepEqual(errors[0], { error: 'That post is already used for another booking.' })
  const states = (await sql`select state from bookings where id in (${first.id}, ${second.id}) order by state`).map((r) => r.state)
  assert.deepEqual(states, ['funded', 'live'])
  // And a later paste of it is refused before any X read.
  const loser = (results[0] as { error?: string }).error ? first : second
  assert.deepEqual(await paste(loser), { error: 'That post is already used for another booking.' })
})

// ---- Task 6a: post checks are never starved by the X cap ----

const D = 24 * H
const GOT_IT = { ok: true, note: "Got it. We'll confirm your post shortly." }
const withCap = async (cap: string, f: () => Promise<void>) => {
  const saved = process.env.KIT_X_MONTHLY_CAP_USD
  process.env.KIT_X_MONTHLY_CAP_USD = cap
  try {
    await f()
  } finally {
    if (saved === undefined) delete process.env.KIT_X_MONTHLY_CAP_USD
    else process.env.KIT_X_MONTHLY_CAP_USD = saved
  }
}
const checks = async (id: number) => (await sql`select post_checks from bookings where id = ${id}`)[0].post_checks as number

test('6a: post checks have a reserved lane: with members and public at their limits, a post check still reads X', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const at = new Date(t.getTime() + 3 * H)
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 5, kind: 'post' as const, refs: [], conversationId: null }
  await sql`insert into x_spend (month, usd) values (${currentMonth(at)}, 18)` // $20 cap: $2 left, all of it reserved
  assert.equal(await chargeX(0.01, 'public', at), false)
  assert.equal(await chargeX(0.01, 'member', at), false)
  const p = provider(post)
  const r = await checkPost(b, URL_OF(), { provider: p, now: at })
  assert.ok(!('error' in r) && 'postId' in r && !('unverified' in r))
  assert.equal(p.reads, 1)
})

test('6a: the cap refuses, X is down, or X is not set up: the link is kept as submitted, no refusal, each submission counted', db, async () => {
  const t = clockNow()
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 0, kind: 'post' as const, refs: [], conversationId: null }
  const at = new Date(t.getTime() + 3 * H)
  const b = await funded(t)
  // Cap refused: nothing read, but every submission counts toward the 30 (round 1).
  await withCap('0', async () => {
    const p = provider(post)
    assert.deepEqual(await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: p, now: at }), GOT_IT)
    assert.equal(p.reads, 0)
  })
  assert.equal(await checks(b.id), 1)
  let s = (await getBooking(b.code))!
  assert.equal(s.state, 'funded')
  assert.equal(s.postSubmittedUrl, URL_OF())
  assert.equal(s.postSubmittedAt?.getTime(), at.getTime())
  assert.equal(s.postId, null)
  // X unreachable: the read was paid for, so it counts.
  const at2 = new Date(at.getTime() + H)
  assert.deepEqual(await pastePost(s, { xUserId: MAYA }, URL_OF('1870000000000000002'), { provider: provider(null), now: at2 }), GOT_IT)
  assert.equal(await checks(b.id), 2)
  s = (await getBooking(b.code))!
  assert.equal(s.postSubmittedUrl, URL_OF('1870000000000000002'))
  // Not configured: no read.
  const off = provider(post, false)
  assert.deepEqual(await pastePost(s, { xUserId: MAYA }, URL_OF(), { provider: off, now: at2 }), GOT_IT)
  assert.equal(off.reads, 0)
  assert.equal(await checks(b.id), 3)
  // A link that is not X is still refused at once.
  assert.deepEqual(await pastePost(s, { xUserId: MAYA }, 'nope', { provider: off, now: at2 }), { error: 'Paste a link to your post on X.' })
})

test('6a: a submission made before the due date holds the missed clock until it is verified', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const at = new Date(t.getTime() + 3 * H)
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: at })
  const late = new Date(b.dueAt!.getTime() + 2 * D)
  assert.equal((await settle(b.code, late)).state, 'funded')
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 0)
})

test('6a: verifySubmitted takes a waiting submission live with the post', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  const late = new Date(b.dueAt!.getTime() + D) // the sweep runs after the due date
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase in one minute', impressions: 900, kind: 'post' as const, refs: [], conversationId: null }
  assert.equal(await verifySubmitted(b.code, { provider: provider(null), now: late }), 'waiting') // still down: left as is
  assert.equal(await verifySubmitted(b.code, { provider: provider(post), now: late }), 'live')
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'live')
  assert.equal(s.postId, '1870000000000000001')
  assert.equal(s.liveUrl, URL_OF())
  assert.equal(s.impressions, 900)
  assert.equal(s.postText, 'Draftbase in one minute')
  assert.equal(s.postSubmittedUrl, null)
  assert.equal(await verifySubmitted(b.code, { provider: provider(post), now: late }), 'none')
})

test('6a: verifySubmitted on a definite rejection clears the submission, keeps the reason, and gives 24h when past due', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  // Before the due date: the due date stays.
  const early = new Date(t.getTime() + 4 * H)
  assert.equal(await verifySubmitted(b.code, { provider: provider('not_found'), now: early }), 'rejected')
  let s = (await getBooking(b.code))!
  assert.equal(s.postSubmittedUrl, null)
  assert.equal(s.postRejectReason, "We can't see that post.")
  assert.equal(s.dueAt?.getTime(), b.dueAt!.getTime())
  // Past the due date: 24h from the rejection, never past the original due + 24h (round 1); then the clock runs again.
  await pastePost(s, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: early })
  const late = new Date(b.dueAt!.getTime() - 2 * H + 3 * H) // 1h past due
  const other = { authorId: 'fx-other', createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 1, kind: 'post' as const, refs: [], conversationId: null }
  assert.equal(await verifySubmitted(b.code, { provider: provider(other), now: late }), 'rejected')
  s = (await getBooking(b.code))!
  assert.equal(s.postRejectReason, "That post isn't from @maya_builds.")
  assert.equal(s.dueAt?.getTime(), b.dueAt!.getTime() + D) // min(rejection + 24h, original due + 24h)
  assert.equal((await settle(b.code, new Date(b.dueAt!.getTime() + D - 1000))).state, 'funded')
  assert.equal((await settle(b.code, new Date(b.dueAt!.getTime() + D))).state, 'missed')
})

// ---- Task 6a fix round 1 ----

test('6a r1: post ids: at most 19 digits, within int64, no leading zero', () => {
  assert.equal(parsePostUrl('https://x.com/a/status/12345678901234567890'), null) // 20 digits
  assert.equal(parsePostUrl('https://x.com/a/status/9223372036854775808'), null) // int64 max + 1
  assert.equal(parsePostUrl('https://x.com/a/status/0123'), null)
  assert.equal(parsePostUrl('https://x.com/a/status/0'), null)
  assert.equal(parsePostUrl('https://x.com/a/status/9223372036854775807')?.postId, '9223372036854775807')
  assert.equal(parsePostUrl('https://x.com/a/status/1')?.postId, '1')
})

/** A provider whose read throws `e`. */
function failing(e: unknown) {
  return { ready: () => true, async tweetById(_id: string): Promise<XTweet> { throw e } }
}

test('6a r1: an X 400 or 404 is a definite "can\'t see"; 401, 403, 429, 5xx, timeouts and network errors are unreachable', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const at = new Date(t.getTime() + 3 * H)
  for (const status of [400, 404]) assert.deepEqual(await checkPost(b, URL_OF(), { provider: failing(new XApiError(status)), now: at }), { error: "We can't see that post." }, String(status))
  const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' })
  for (const e of [new XApiError(401), new XApiError(403), new XApiError(429), new XApiError(500), new XApiError(503), timeout, new TypeError('fetch failed')])
    assert.equal((await checkPost(b, URL_OF(), { provider: failing(e), now: at }) as { unverified?: string }).unverified, 'unreachable', String(e))
})

test('6a r1: a submission holds the due clock only until due + 24h; then submission_expired, missed, void', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  const due = b.dueAt!.getTime()
  assert.equal((await settle(b.code, new Date(due + 24 * H - 1000), { expireSubmissions: true })).state, 'funded')
  // Task 6: a page view never expires a waiting link (only the sweep does, after checking X first).
  assert.equal((await settle(b.code, new Date(due + 24 * H))).state, 'funded')
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 0)
  const s = await settle(b.code, new Date(due + 24 * H), { expireSubmissions: true })
  assert.equal(s.state, 'missed')
  assert.ok(s.voidTx)
  const kinds = (await sql`select kind from booking_events where booking_id = ${b.id} order by id`).map((e) => e.kind)
  assert.ok(kinds.indexOf('submission_expired') >= 0 && kinds.indexOf('submission_expired') < kinds.lastIndexOf('clock'))
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 1)
})

test('6a r1: the 24h rejection grace is given once, never past the original due + 24h', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const due = b.dueAt!.getTime()
  const other = { authorId: 'fx-other', createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 1, kind: 'post' as const, refs: [], conversationId: null }
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  // Rejected 2h past due: min(rejection + 24h, original due + 24h) = original due + 24h.
  const r1 = new Date(due + 2 * H)
  assert.equal(await verifySubmitted(b.code, { provider: provider(other), now: r1 }), 'rejected')
  let s = (await getBooking(b.code))!
  assert.equal(s.dueAt?.getTime(), due + 24 * H)
  assert.equal(s.dueBeforeGrace?.getTime(), due)
  // A new submission within the grace, rejected again: no new grace.
  await pastePost(s, { xUserId: MAYA }, URL_OF('1870000000000000002'), { provider: provider(null), now: new Date(due + 3 * H) })
  assert.equal(await verifySubmitted(b.code, { provider: provider(other), now: new Date(due + 20 * H) }), 'rejected')
  s = (await getBooking(b.code))!
  assert.equal(s.dueAt?.getTime(), due + 24 * H)
  assert.equal((await settle(b.code, new Date(due + 24 * H))).state, 'missed')
})

test('6a r1 / Task 6: a rejection past the original due + 24h grants no grace, so none is recorded', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const due = b.dueAt!.getTime()
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  assert.equal(await verifySubmitted(b.code, { provider: provider('not_found'), now: new Date(due + 60 * H) }), 'rejected')
  const s = (await getBooking(b.code))!
  assert.equal(s.dueAt?.getTime(), due) // due + 24h is already past: nothing granted
  assert.equal(s.dueBeforeGrace, null)
  const [ev] = await sql`select data from booking_events where booking_id = ${b.id} and kind = 'post_rejected'`
  assert.equal(ev.data.grace, false)
  assert.equal((await settle(b.code, new Date(due + 60 * H))).state, 'missed')
})

// ---- Task 6 (v7.2): must-haves ----

test('hasMustLink: the expanded URL, any scheme, www, one trailing slash and any query; never another host or a path prefix', () => {
  const link = 'https://draftbase.dev/pricing'
  const yes = [
    'See https://draftbase.dev/pricing',
    'See http://draftbase.dev/pricing',
    'See https://www.draftbase.dev/pricing',
    'See https://WWW.DraftBase.dev/pricing/',
    'See https://draftbase.dev/pricing?utm_source=x&ref=maya',
    'See https://draftbase.dev/pricing#plans',
    'See https://draftbase.dev/pricing.',
    '(https://draftbase.dev/pricing)',
    'one https://example.com then https://draftbase.dev/pricing',
  ]
  const no = [
    'See draftbase.dev pricing',
    'See https://draftbase.dev',
    'See https://draftbase.dev/pricing-old',
    'See https://draftbase.dev/pricing/annual',
    'See https://draftbase.dev/Pricing',
    'See https://draftbase.dev.evil.com/pricing',
    'See https://evil.com/draftbase.dev/pricing',
    'See https://evil.com/?u=https://draftbase.dev/pricing',
    'See https://app.draftbase.dev/pricing',
    'See https://draftbase.dev/pricing//',
    '',
  ]
  for (const t of yes) assert.equal(hasMustLink(t, link), true, t)
  for (const t of no) assert.equal(hasMustLink(t, link), false, t)
  // A root link matches the root with or without its slash, and a query.
  for (const t of ['https://draftbase.dev', 'https://draftbase.dev/', 'https://www.draftbase.dev/?ref=x']) assert.equal(hasMustLink(`Try ${t}`, 'https://draftbase.dev'), true, t)
  assert.equal(hasMustLink('Try https://draftbase.dev/blog', 'https://draftbase.dev'), false)
  // The stored link's own www, slash and query are ignored too.
  assert.equal(hasMustLink('Try https://draftbase.dev/launch', 'https://www.draftbase.dev/launch/?ref=founder'), true)
  // A bad stored link never matches.
  assert.equal(hasMustLink('Try https://draftbase.dev', 'not a url'), false)
})

test('hasMustLink (fix round 1): text touching the link never hides it; lookalikes still refuse', () => {
  const root = 'https://draftbase.dev'
  const yes = [
    'Try https://draftbase.dev🚀',
    '试试https://draftbase.dev。',
    'Try https://draftbase.dev—now',
    'Try https://draftbase.dev.',
    '(see https://draftbase.dev)',
    'جرب https://draftbase.dev، الآن',
    'Try https://draftbase.dev!',
    'Try https://draftbase.dev?',
    'Try https://draftbase.dev, now',
    '"https://draftbase.dev"',
    'Try https://draftbase.dev/🔥 now',
    'Try https://draftbase.dev…',
  ]
  const no = [
    'Try https://draftbase.dev.evil.com🚀',
    'Try https://draftbase.dev@evil.com',
    'Try https://evil.com/https://draftbase.dev',
    'Try https://evil.com#https://draftbase.dev',
    'Try https://app.draftbase.dev🚀',
    'Try https://draftbase.devx',
    'Try https://draftbase.dev/blog🚀',
  ]
  for (const t of yes) assert.equal(hasMustLink(t, root), true, t)
  for (const t of no) assert.equal(hasMustLink(t, root), false, t)
  // Paths: an emoji after the path ends it; a longer path or a prefix still refuses.
  assert.equal(hasMustLink('See https://draftbase.dev/pricing🚀', 'https://draftbase.dev/pricing'), true)
  assert.equal(hasMustLink('See https://draftbase.dev/pricing。', 'https://draftbase.dev/pricing'), true)
  assert.equal(hasMustLink('See https://draftbase.dev/pricing-old🚀', 'https://draftbase.dev/pricing'), false)
  assert.equal(hasMustLink('See https://draftbase.dev/pricing/annual—', 'https://draftbase.dev/pricing'), false)
})

test('hasMustLink: X URL entities decide alone when present; the text is read only when the post has none', () => {
  const root = 'https://draftbase.dev'
  // The text holds a t.co link X did not expand, but the entity has the real URL.
  assert.equal(hasMustLink('Try https://t.co/abc🚀', root, ['https://draftbase.dev']), true)
  assert.equal(hasMustLink('Try it', 'https://draftbase.dev/pricing', ['http://www.draftbase.dev/pricing/?utm=x']), true)
  // Entities without the link refuse, whatever the text says (no text fallback).
  assert.equal(hasMustLink('Try https://draftbase.dev', root, ['https://example.com']), false)
  // The ideographic-dot lookalike in the text with an entity list that lacks the link: refused.
  assert.equal(hasMustLink('Try https://draftbase.dev\u3002evil.com', root, ['https://draftbase.dev\u3002evil.com']), false)
  assert.equal(hasMustLink('Try draftbase.dev\u3002evil.com', root, ['https://evil.com']), false)
  // No entities at all: the text decides.
  assert.equal(hasMustLink('Try https://draftbase.dev', root, []), true)
  assert.equal(hasMustLink('Try https://draftbase.dev', root), true)
  assert.equal(hasMustLink('Try https://t.co/abc', root, ['https://draftbase.dev.evil.com', 'https://evil.com/draftbase.dev']), false)
  assert.equal(hasMustLink('Try https://t.co/abc', root, []), false)
})

test('hasMustTag: case-insensitive, whole handle only, never inside another handle or an email', () => {
  const yes = ['Thanks @devtom', '@devtom!', 'with @DevTom.', '(@devtom)', 'hi @devtom, and you', '@devtom\nnext line', 'go @devtom-ish']
  const no = ['Thanks @devtomx', 'mail a@devtom.com', 'Thanks devtom', 'Thanks @dev_tom', 'x@devtom', '@@devtom', '.@devtom', '_@devtom', '@devtom_', '']
  for (const t of yes) assert.equal(hasMustTag(t, 'devtom'), true, t)
  for (const t of no) assert.equal(hasMustTag(t, 'devtom'), false, t)
  assert.equal(hasMustTag('Thanks @devtom', '@devtom'), true)
  assert.equal(hasMustTag('Thanks @devtom', '@DEVTOM'), true)
})

// ---- Task 6 (v7.2): the payout re-read at live + 24h ----

const M = 60_000
/** Funded, then live at t + 3h with the post: payout (flag_by) at t + 27h. A second one in a test passes `other`. */
async function liveBooking(t: Date, other?: Booking): Promise<Booking> {
  const b = await funded(t, other ? { creatorId: other.creatorId, founderId: other.founderId } : undefined)
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase', impressions: 10, kind: 'post' as const, refs: [], conversationId: null }
  const r = await pastePost(b, { xUserId: MAYA }, URL_OF(other ? '1870000000000000002' : undefined), { provider: provider(post), now: new Date(t.getTime() + 3 * H) })
  assert.deepEqual(r, { ok: true })
  const l = (await getBooking(b.code))!
  assert.equal(l.state, 'live')
  assert.equal(l.flagBy!.getTime(), t.getTime() + 27 * H)
  return l
}
const PRESENT_POST = (t: Date) => ({ authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase', impressions: 10, kind: 'post' as const, refs: [], conversationId: null })
const escrowOps = (op: string) => fakeEscrowControl.calls.filter((c) => c.op === op).length
const spent = async () => Number((await sql`select coalesce(sum(usd), 0) as usd from x_spend`)[0].usd)

test('re-read unknown (unreachable, cap, not ready) leaves live', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t)
  const pay = b.flagBy!
  // Unreachable: a 500, a 429 and a network error say nothing about the post.
  for (const [i, e] of [new XApiError(500), new XApiError(429), new TypeError('fetch failed')].entries()) {
    const at = new Date(pay.getTime() + i * 10 * M)
    assert.equal((await settle(b.code, at, { provider: failing(e) })).state, 'live', String(e))
  }
  // The cap refuses the charge: no read at all.
  const capped = provider(PRESENT_POST(t))
  await withCap('0', async () => {
    assert.equal((await settle(b.code, new Date(pay.getTime() + 30 * M), { provider: capped })).state, 'live')
  })
  assert.equal(capped.reads, 0)
  // X not set up: no read, no charge.
  const off = provider(PRESENT_POST(t), false)
  const before = await spent()
  assert.equal((await settle(b.code, new Date(pay.getTime() + 40 * M), { provider: off })).state, 'live')
  assert.equal(off.reads, 0)
  assert.equal(await spent(), before)
  const s = (await getBooking(b.code))!
  assert.equal(s.postGoneAt, null)
  assert.equal(escrowOps('capture') + escrowOps('void'), 0)
})

test('re-read: one not_found sets post_gone_at, no move', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t)
  const p = provider('not_found')
  const s = await settle(b.code, b.flagBy!, { provider: p })
  assert.equal(s.state, 'live')
  assert.equal(s.postGoneAt?.getTime(), b.flagBy!.getTime())
  assert.equal(s.postRecheckedAt?.getTime(), b.flagBy!.getTime())
  assert.equal(p.reads, 1)
  assert.equal(escrowOps('void'), 0)
  // A definite X 404 is the same as not_found.
  const c = await liveBooking(new Date(t.getTime() + 1000), b)
  assert.equal((await settle(c.code, c.flagBy!, { provider: failing(new XApiError(404)) })).postGoneAt?.getTime(), c.flagBy!.getTime())
  assert.equal((await getBooking(c.code))!.state, 'live')
})

test('re-read: second not_found 10+ min later refunds (void)', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t)
  const p = provider('not_found')
  await settle(b.code, b.flagBy!, { provider: p })
  const s = await settle(b.code, new Date(b.flagBy!.getTime() + 10 * M), { provider: p })
  assert.equal(s.state, 'refunded')
  assert.ok(s.voidTx)
  assert.equal(p.reads, 2)
  assert.equal(escrowOps('void'), 1)
  assert.equal(escrowOps('capture'), 0)
})

test('re-read: present after a not_found captures and clears post_gone_at', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t)
  await settle(b.code, b.flagBy!, { provider: provider('not_found') })
  assert.ok((await getBooking(b.code))!.postGoneAt)
  const s = await settle(b.code, new Date(b.flagBy!.getTime() + 15 * M), { provider: provider(PRESENT_POST(t)) })
  assert.equal(s.state, 'released')
  assert.equal(s.postGoneAt, null)
  assert.ok(s.captureTx)
  assert.equal(escrowOps('capture'), 1)
  assert.equal(escrowOps('void'), 0)
})

test('re-read: present with nothing gone captures at flag_by, not a second before', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t)
  const p = provider(PRESENT_POST(t))
  assert.equal((await settle(b.code, new Date(b.flagBy!.getTime() - 1000), { provider: p })).state, 'live')
  assert.equal(p.reads, 0)
  assert.equal((await settle(b.code, b.flagBy!, { provider: p })).state, 'released')
  assert.equal(p.reads, 1)
})

test('re-read: flagged before the re-read is never moved, and a flag raised during the read wins', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t)
  const f = await act(b.code, { xUserId: 'fx-tom' }, 'flag', { flagReason: 'deleted' }, new Date(t.getTime() + 4 * H))
  assert.ok(!('error' in f) && f.state === 'flagged')
  const p = provider('not_found')
  for (const at of [b.flagBy!, new Date(b.flagBy!.getTime() + 20 * M), new Date(b.flagBy!.getTime() + 3 * 24 * H)]) assert.equal((await settle(b.code, at, { provider: p })).state, 'flagged')
  assert.equal(p.reads, 0)

  // The flag lands while X is being read: the row is locked after the read, so it stays flagged.
  const c = await liveBooking(new Date(t.getTime() + 1000), b)
  const racing = {
    reads: 0,
    ready: () => true,
    async tweetById(_id: string) {
      racing.reads++
      await sql`update bookings set state = 'flagged', flag_reason = 'deleted' where id = ${c.id}`
      return PRESENT_POST(t)
    },
  }
  assert.equal((await settle(c.code, c.flagBy!, { provider: racing })).state, 'flagged')
  assert.equal(racing.reads, 1)
  assert.equal(escrowOps('capture') + escrowOps('void'), 0)
})

test('re-read: a read under 10 minutes old is not charged again', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t)
  const p = provider('not_found')
  await settle(b.code, b.flagBy!, { provider: p })
  const after1 = await spent()
  for (const m of [1, 5, 9]) assert.equal((await settle(b.code, new Date(b.flagBy!.getTime() + m * M), { provider: p })).state, 'live')
  assert.equal(p.reads, 1)
  assert.equal(await spent(), after1)
  // rereadPost itself answers unknown without a charge.
  assert.equal(await rereadPost((await getBooking(b.code))!, { provider: p, now: new Date(b.flagBy!.getTime() + 9 * M) }), 'unknown')
  assert.equal(p.reads, 1)
  // Two settles at the same moment read X once.
  const c = await liveBooking(new Date(t.getTime() + 1000), b)
  const q = provider('not_found')
  await Promise.all([settle(c.code, c.flagBy!, { provider: q }), settle(c.code, c.flagBy!, { provider: q })])
  assert.equal(q.reads, 1)
})

test('rereadPost: present only for the creator’s tweet; never reads a booking that is not live', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t)
  assert.equal(await rereadPost(b, { provider: provider({ ...PRESENT_POST(t), authorId: 'fx-other' }), now: b.flagBy! }), 'unknown')
  assert.equal(await rereadPost(b, { provider: provider(PRESENT_POST(t)), now: new Date(b.flagBy!.getTime() + 10 * M) }), 'present')
  const f = await funded(new Date(t.getTime() + 1000), { creatorId: b.creatorId, founderId: b.founderId })
  const p = provider(PRESENT_POST(t))
  assert.equal(await rereadPost(f, { provider: p, now: new Date(t.getTime() + 30 * H) }), 'unknown')
  assert.equal(p.reads, 0)
})

test('r1 M-2: a present read clears post_gone_at itself, even when the settle after it finds the row busy', db, async () => {
  const t = clockNow()
  const b = await liveBooking(t)
  await settle(b.code, b.flagBy!, { provider: provider('not_found') })
  assert.ok((await getBooking(b.code))!.postGoneAt)
  assert.equal(await rereadPost((await getBooking(b.code))!, { provider: provider(PRESENT_POST(t)), now: new Date(b.flagBy!.getTime() + 10 * M) }), 'present')
  const s = (await getBooking(b.code))!
  assert.equal(s.postGoneAt, null)
  assert.equal(s.state, 'live')
})

test('re-read (v7.4): a quote or reply that still matches pays; one that no longer does moves no money', db, async () => {
  const t = clockNow()
  const good = { reply: tweet(t, 'reply', [repliedTo(OTHER_ID)], TARGET.postId), quote: tweet(t, 'reply', [repliedTo(OTHER_ID), quoted(TARGET.postId)], OTHER_ID) }
  let ids: { creatorId: number; founderId: number } | undefined
  let n = 0
  for (const format of ['reply', 'quote'] as const) {
    const b = await funded(t, ids, null, { format, target: TARGET })
    ids = { creatorId: b.creatorId, founderId: b.founderId }
    assert.deepEqual(await pastePost(b, { xUserId: MAYA }, URL_OF(`187000000000000001${n++}`), { provider: provider(good[format]), now: new Date(t.getTime() + 3 * H) }), { ok: true })
    const pay = (await getBooking(b.code))!.flagBy!
    const plain = await settle(b.code, pay, { provider: provider(tweet(t, 'post', [])) })
    assert.equal(plain.state, 'live')
    assert.equal(plain.postGoneAt, null)
    assert.equal(escrowOps('capture'), n - 1)
    assert.equal((await settle(b.code, new Date(pay.getTime() + 10 * M), { provider: provider(good[format]) })).state, 'released')
  }
  assert.equal(escrowOps('void'), 0)
})

test('re-read (v7.4): the wrong format clears an earlier not_found, so one later not_found never refunds; the owner sees why', db, async () => {
  const t = clockNow()
  const b = await funded(t, undefined, null, { format: 'quote', target: TARGET })
  const good = tweet(t, 'quote', [quoted(TARGET.postId)])
  assert.deepEqual(await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(good), now: new Date(t.getTime() + 3 * H) }), { ok: true })
  const pay = (await getBooking(b.code))!.flagBy!
  const at = (m: number) => new Date(pay.getTime() + m * M)
  const read = async (m: number, post: XTweet | 'not_found') => (await settle(b.code, at(m), { provider: provider(post) })).state
  const note = async () => (await bookingsNeedingOwner(new Date(pay.getTime() + 7 * H))).map((i) => i.note)

  assert.equal(await read(0, 'not_found'), 'live')
  assert.ok((await getBooking(b.code))!.postGoneAt)
  assert.deepEqual(await note(), ['Payout waiting on X'])
  assert.equal(await read(10, tweet(t, 'post', [])), 'live')
  assert.equal((await getBooking(b.code))!.postGoneAt, null)
  assert.deepEqual(await note(), [`Payout waiting. ${NOT_QUOTE}`])
  // The next not_found is a first one again: no refund, and the old reason is gone.
  assert.equal(await read(20, 'not_found'), 'live')
  assert.deepEqual(await note(), ['Payout waiting on X'])
  assert.equal(escrowOps('void') + escrowOps('capture'), 0)
  // Right again: paid.
  assert.equal(await read(30, good), 'released')
  const s = (await getBooking(b.code))!
  assert.deepEqual([s.postGoneAt, s.postRejectReason], [null, null])
})

test('re-read mismatch: one needs_owner event and one owner alert with the reason across hourly sweeps, no money moves, and a later match pays', db, async () => {
  const saved = { owners: process.env.KIT_OWNER_X_IDS, email: process.env.KIT_OWNER_EMAIL }
  process.env.KIT_OWNER_X_IDS = 'fx-owner'
  process.env.KIT_OWNER_EMAIL = 'owner@example.com'
  try {
    const t = clockNow()
    const good = tweet(t, 'quote', [quoted(TARGET.postId)])
    const cases: [XTweet, string][] = [
      [tweet(t, 'post', []), NOT_QUOTE],
      [{ ...good, authorId: 'fx-other' }, "That post isn't from @maya_builds."],
    ]
    let ids: { creatorId: number; founderId: number } | undefined
    for (const [i, [bad, reason]] of cases.entries()) {
      const b = await funded(t, ids, null, { format: 'quote', target: TARGET })
      ids = { creatorId: b.creatorId, founderId: b.founderId }
      assert.deepEqual(await pastePost(b, { xUserId: MAYA }, URL_OF(`187000000000000002${i}`), { provider: provider(good), now: new Date(t.getTime() + 3 * H) }), { ok: true })
      const pay = (await getBooking(b.code))!.flagBy!
      const captures = escrowOps('capture')
      for (let h = 0; h < 4; h++) await sweep(new Date(pay.getTime() + h * H), { provider: provider(bad) })
      const s = (await getBooking(b.code))!
      assert.deepEqual([s.state, s.postRejectReason, s.postGoneAt, s.pendingTx], ['live', reason, null, null])
      assert.equal(escrowOps('capture'), captures)
      const events = await sql`select data from booking_events where booking_id = ${b.id} and kind = 'needs_owner'`
      assert.deepEqual(events.map((e) => e.data), [{ payoutReread: true, reason }])
      const alerts = await sql`select user_x_id, email from notifications where booking_code = ${b.code} and kind = 'owner_alert' order by user_x_id`
      assert.deepEqual(alerts.map((a) => a.user_x_id).sort(), ['fx-owner', '~owner'])

      // A stuck chain write on the same booking is a different problem: it still gets its own alert, once.
      await sql`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'needs_owner', ${pay}, '{}')`
      await sweep(new Date(pay.getTime() + 4 * H), { provider: provider(bad) })
      await sweep(new Date(pay.getTime() + 5 * H), { provider: provider(bad) })
      assert.equal((await sql`select 1 from notifications where booking_code = ${b.code} and kind = 'owner_alert' and user_x_id = 'fx-owner'`).length, 2)

      // Right again: the sweep pays by itself, and nothing more is sent to the owner.
      await sweep(new Date(pay.getTime() + 6 * H), { provider: provider(good) })
      assert.equal((await getBooking(b.code))!.state, 'released')
      assert.equal(escrowOps('capture'), captures + 1)
      assert.equal((await sql`select 1 from notifications where booking_code = ${b.code} and kind = 'owner_alert' and user_x_id = 'fx-owner'`).length, 2)
    }
    assert.equal(escrowOps('void'), 0)
  } finally {
    for (const [k, v] of [['KIT_OWNER_X_IDS', saved.owners], ['KIT_OWNER_EMAIL', saved.email]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})

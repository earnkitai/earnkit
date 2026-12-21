import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { buildPaymentInfo } from '../chain/payment-info'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { act, authorizeAndFund, getBooking, insertBooking, settle } from './store'
import { newCode, newSalt } from './code'
import type { Booking } from './machine'
import type { XTweet } from '../x/provider'
import { checkPost, parsePostUrl, pastePost, verifySubmitted, MAX_POST_CHECKS } from './post-check'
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

/** An accepted Video booking, through the real path (pending, authorizeAndFund, accept). */
async function accepted(t: Date, goCode: string | null = null): Promise<Booking> {
  const creatorId = await person(MAYA, 'maya_builds', WALLET)
  const founderId = await person('fx-tom', 'devtom')
  const salt = newSalt()
  const pi = buildPaymentInfo({ payer: PAYER, receiver: WALLET, totalCents: 59400, salt, now: t })
  const b = await insertBooking({ code: newCode(), creatorId, founderId, format: 'video', brief: 'Show the app', link: goCode ? 'https://draftbase.app' : null, goCode, priceCents: 54000, salt: salt.toString(), paymentInfo: pi, payer: PAYER, now: t })
  const f = await authorizeAndFund(b.code, 'fx-tom', '0x1234', PAYER, t)
  assert.ok(!('error' in f))
  const a = await act(b.code, { xUserId: MAYA }, 'accept', {}, new Date(t.getTime() + H))
  assert.ok(!('error' in a), 'error' in a ? a.error : '')
  return a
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

test('checkPost accepts the creator’s post made after accepting, before the due date, with the go link', db, async () => {
  const t = clockNow()
  const b = await accepted(t, 'abcdefgh23')
  const p = provider({ authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Try Draftbase https://earnkit.com/go/abcdefgh23', impressions: 1200, kind: 'post' as const })
  const r = await checkPost(b, URL_OF(), { provider: p, now: new Date(t.getTime() + 3 * H) })
  assert.ok(!('error' in r) && !('unverified' in r))
  assert.deepEqual({ ...r, createdAt: undefined }, { postId: '1870000000000000001', impressions: 1200, url: URL_OF(), text: r.text, createdAt: undefined })
  assert.match(r.text, /earnkit\.com\/go\//)
  assert.ok(r.createdAt instanceof Date)
  assert.equal(p.reads, 1)
  const [s] = await sql`select usd from x_spend`
  assert.equal(Number(s.usd), 0.005)
})

test('checkPost: a booking without a link needs no go link', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  const p = provider({ authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase is great', impressions: 10, kind: 'post' as const })
  const r = await checkPost(b, URL_OF(), { provider: p, now: new Date(t.getTime() + 3 * H) })
  assert.ok(!('error' in r))
})

test('checkPost rejects each case with one line', db, async () => {
  const t = clockNow()
  const b = await accepted(t, 'abcdefgh23')
  const at = new Date(t.getTime() + 3 * H)
  const ok = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'earnkit.com/go/abcdefgh23', impressions: 5, kind: 'post' as const }
  const check = (post: XTweet | 'not_found' | null, url = URL_OF()) => checkPost(b, url, { provider: provider(post), now: at })

  assert.deepEqual(await check({ ...ok, authorId: 'fx-someone' }), { error: "That post isn't from @maya_builds." })
  assert.deepEqual(await check({ ...ok, createdAt: new Date(t.getTime() + 30 * 60_000) }), { error: 'That post is from before you accepted.' })
  assert.deepEqual(await check({ ...ok, createdAt: new Date(b.dueAt!.getTime() + 1000) }), { error: 'That post is after the due date.' })
  assert.deepEqual(await check('not_found'), { error: "We can't see that post." })
  assert.deepEqual(await check({ ...ok, text: 'no link here, earnkit.com/go/abcdefgh2' }), { error: 'Add your link: earnkit.com/go/abcdefgh23' })
  assert.deepEqual(await check({ ...ok, text: 'earnkit.com/go/abcdefgh234' }), { error: 'Add your link: earnkit.com/go/abcdefgh23' })
  assert.deepEqual(await check(ok, 'https://example.com/post/1'), { error: 'Paste a link to your post on X.' })
  // X unreachable is not a refusal: the link is kept for a later check (6a).
  assert.deepEqual(await check(null), { unverified: 'unreachable', postId: '1870000000000000001', url: URL_OF() })
})

test('checkPost: a non-X link, a booking not accepted, or a post used elsewhere costs no X read', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  const p = provider({ authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 0, kind: 'post' as const })
  assert.deepEqual(await checkPost(b, 'nope', { provider: p, now: new Date(t.getTime() + 3 * H) }), { error: 'Paste a link to your post on X.' })
  assert.deepEqual(await checkPost({ ...b, state: 'funded' }, URL_OF(), { provider: p, now: new Date(t.getTime() + 3 * H) }), { error: "This booking can't do that now." })
  const [other] = await sql`insert into bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, state, salt, post_id, created_at, updated_at)
    values (84532, ${newCode()}, ${b.creatorId}, ${b.founderId}, 'post', 'x', 100, 10, 110, 'released', '1', '999', now(), now()) returning id`
  assert.ok(other)
  assert.deepEqual(await checkPost(b, URL_OF('999'), { provider: p, now: new Date(t.getTime() + 3 * H) }), { error: 'That post is already used for another booking.' })
  assert.equal(p.reads, 0)
})

test('checkPost: a post made in the same second as the accept counts', db, async () => {
  const t = new Date(Math.floor(clockNow().getTime() / 1000) * 1000 + 400)
  const b = await accepted(t)
  // X gives created_at to the second.
  const sec = new Date(Math.floor(b.acceptedAt!.getTime() / 1000) * 1000)
  const r = await checkPost(b, URL_OF(), { provider: provider({ authorId: MAYA, createdAt: sec, text: '', impressions: 1, kind: 'post' as const }), now: new Date(t.getTime() + 2 * H) })
  assert.ok(!('error' in r), JSON.stringify(r))
})

test('checkPost: reposts and replies are refused, quotes count', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  const at = new Date(t.getTime() + 3 * H)
  const post = (kind: XTweet['kind']) => ({ authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase', impressions: 9, kind })
  assert.deepEqual(await checkPost(b, URL_OF(), { provider: provider(post('repost')), now: at }), { error: "Post it yourself. Reposts don't count." })
  assert.deepEqual(await checkPost(b, URL_OF(), { provider: provider(post('reply')), now: at }), { error: 'Post it on your timeline, not as a reply.' })
  assert.ok(!('error' in (await checkPost(b, URL_OF(), { provider: provider(post('quote')), now: at }))))
})

test('checkPost: an /i/web/status link is checked by author_id alone', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  const at = new Date(t.getTime() + 3 * H)
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 3, kind: 'post' as const }
  const r = await checkPost(b, 'https://x.com/i/web/status/1870000000000000001', { provider: provider(post), now: at })
  assert.ok(!('error' in r) && !('unverified' in r))
  assert.deepEqual({ postId: r.postId, impressions: r.impressions, url: r.url }, { postId: '1870000000000000001', impressions: 3, url: 'https://x.com/i/web/status/1870000000000000001' })
  assert.deepEqual(await checkPost(b, 'https://x.com/i/web/status/1', { provider: provider({ ...post, authorId: 'fx-other' }), now: at }), { error: "That post isn't from @maya_builds." })
})

test('checkPost: 30 checks per booking, counted in the DB before the charge; the 31st reads nothing', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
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
  const first = await accepted(t)
  // A second accepted booking for the same creator and founder.
  const salt = newSalt()
  const pi = buildPaymentInfo({ payer: PAYER, receiver: WALLET, totalCents: 59400, salt, now: t })
  const b2 = await insertBooking({ code: newCode(), creatorId: first.creatorId, founderId: first.founderId, format: 'video', brief: 'Again', link: null, goCode: null, priceCents: 54000, salt: salt.toString(), paymentInfo: pi, payer: PAYER, now: t })
  assert.ok(!('error' in (await authorizeAndFund(b2.code, 'fx-tom', '0x1234', PAYER, t))))
  const second = await act(b2.code, { xUserId: MAYA }, 'accept', {}, new Date(t.getTime() + H))
  assert.ok(!('error' in second))
  const at = new Date(t.getTime() + 3 * H)
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 1, kind: 'post' as const }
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
  assert.deepEqual(states, ['accepted', 'live'])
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
  const b = await accepted(t)
  const at = new Date(t.getTime() + 3 * H)
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 5, kind: 'post' as const }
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
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 0, kind: 'post' as const }
  const at = new Date(t.getTime() + 3 * H)
  const b = await accepted(t)
  // Cap refused: nothing read, but every submission counts toward the 30 (round 1).
  await withCap('0', async () => {
    const p = provider(post)
    assert.deepEqual(await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: p, now: at }), GOT_IT)
    assert.equal(p.reads, 0)
  })
  assert.equal(await checks(b.id), 1)
  let s = (await getBooking(b.code))!
  assert.equal(s.state, 'accepted')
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
  const b = await accepted(t)
  const at = new Date(t.getTime() + 3 * H)
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: at })
  const late = new Date(b.dueAt!.getTime() + 2 * D)
  assert.equal((await settle(b.code, late)).state, 'accepted')
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 0)
})

test('6a: verifySubmitted takes a waiting submission live with the post', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  const late = new Date(b.dueAt!.getTime() + D) // the sweep runs after the due date
  const post = { authorId: MAYA, createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase in one minute', impressions: 900, kind: 'post' as const }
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
  const b = await accepted(t)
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
  const other = { authorId: 'fx-other', createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 1, kind: 'post' as const }
  assert.equal(await verifySubmitted(b.code, { provider: provider(other), now: late }), 'rejected')
  s = (await getBooking(b.code))!
  assert.equal(s.postRejectReason, "That post isn't from @maya_builds.")
  assert.equal(s.dueAt?.getTime(), b.dueAt!.getTime() + D) // min(rejection + 24h, original due + 24h)
  assert.equal((await settle(b.code, new Date(b.dueAt!.getTime() + D - 1000))).state, 'accepted')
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
  const b = await accepted(t)
  const at = new Date(t.getTime() + 3 * H)
  for (const status of [400, 404]) assert.deepEqual(await checkPost(b, URL_OF(), { provider: failing(new XApiError(status)), now: at }), { error: "We can't see that post." }, String(status))
  const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' })
  for (const e of [new XApiError(401), new XApiError(403), new XApiError(429), new XApiError(500), new XApiError(503), timeout, new TypeError('fetch failed')])
    assert.equal((await checkPost(b, URL_OF(), { provider: failing(e), now: at }) as { unverified?: string }).unverified, 'unreachable', String(e))
})

test('6a r1: a submission holds the due clock only until due + 72h; then submission_expired, missed, void', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  await pastePost(b, { xUserId: MAYA }, URL_OF(), { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  const due = b.dueAt!.getTime()
  assert.equal((await settle(b.code, new Date(due + 72 * H - 1000), { expireSubmissions: true })).state, 'accepted')
  // Task 6: a page view never expires a waiting link (only the sweep does, after checking X first).
  assert.equal((await settle(b.code, new Date(due + 72 * H))).state, 'accepted')
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 0)
  const s = await settle(b.code, new Date(due + 72 * H), { expireSubmissions: true })
  assert.equal(s.state, 'missed')
  assert.ok(s.voidTx)
  const kinds = (await sql`select kind from booking_events where booking_id = ${b.id} order by id`).map((e) => e.kind)
  assert.ok(kinds.indexOf('submission_expired') >= 0 && kinds.indexOf('submission_expired') < kinds.lastIndexOf('clock'))
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 1)
})

test('6a r1: the 24h rejection grace is given once, never past the original due + 24h', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  const due = b.dueAt!.getTime()
  const other = { authorId: 'fx-other', createdAt: new Date(t.getTime() + 2 * H), text: '', impressions: 1, kind: 'post' as const }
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
  const b = await accepted(t)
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

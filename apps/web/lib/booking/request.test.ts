import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { act, getBooking, settle } from './store'
import { acceptRequest, bookPerMinute, cleanTag, counterRequest, createRequest, declineRequest, MAX_BRIEF, refuseCounter, requestAgain, takeCounter, withdrawRequest } from './request'
import { creatorNeedsYou } from '../home'
import { allowColdLookup } from '../rate-limit'
import { COUNTER_DUE_LEAD_MS, dueDayBounds, MIN_DUE_LEAD_MS } from './machine'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const MAYA = 'fx-maya'
const TOM = 'fx-tom'
const D = 24 * 3600_000
const NOW = new Date('2026-12-21T10:00:00Z')
const DAY = (n: number) => new Date(NOW.getTime() + n * D).toISOString().slice(0, 10)

async function person(xId: string, handle: string, o: { live?: boolean; followers?: number | null; verified?: boolean | null; rule?: string; min?: number; formats?: string[]; wontDo?: string } = {}) {
  await sql`
    insert into creators (x_user_id, handle, handle_lc, name, live, price_post, price_video, price_podcast, x_followers, x_verified, request_rule, request_min_followers, formats_on)
    values (${xId}, ${handle}, ${handle.toLowerCase()}, ${handle}, ${o.live ?? false}, 180, 540, 300, ${o.followers === undefined ? 5000 : o.followers},
      ${o.verified === undefined ? false : o.verified}, ${o.rule ?? 'anyone'}, ${o.min ?? null}, ${o.formats ?? ['post', 'video', 'podcast']})`
}

const good = { handle: 'maya_builds', format: 'video', brief: 'Show Draftbase', offerCents: 54000, preferredAt: DAY(10) }
const req = (o: Record<string, unknown> = {}) => createRequest(TOM, { ...good, ...o } as never, NOW)
const refused = async (o: Record<string, unknown>, line: string) => assert.deepEqual(await req(o), { error: line })

beforeEach(async () => {
  // Offers to people not on EarnKit read X (the fixture): room for more than a day's public share.
  process.env.KIT_X_MONTHLY_CAP_USD = '1000'
  if (!run) return
  await migrate()
  await resetKitForTests()
  fakeEscrowControl.reset()
  await person(MAYA, 'maya_builds', { live: true })
  await person(TOM, 'devtom')
})

after(async () => {
  await sql.end()
})

test('cleanTag strips @ and takes 1 to 15 of A-Za-z0-9_', () => {
  assert.equal(cleanTag('@draftbase'), 'draftbase')
  assert.equal(cleanTag('  Draftbase '), 'Draftbase')
  assert.equal(cleanTag(''), null)
  assert.equal(cleanTag(undefined), null)
  assert.deepEqual(cleanTag('has space'), { error: 'Use an X handle, like @draftbase.' })
  assert.deepEqual(cleanTag('a'.repeat(16)), { error: 'Use an X handle, like @draftbase.' })
})

test('the row: requested, offer, link, tag, date, reply_by +72h, no payment info, no escrow call', db, async () => {
  const r = await req({ mustLink: 'https://draftbase.com/launch', mustTag: '@draftbase', offerCents: 50000 })
  assert.ok('code' in r)
  const b = (await getBooking((r as { code: string }).code))!
  assert.equal(b.state, 'requested')
  assert.equal(b.priceCents, 50000)
  assert.equal(b.link, 'https://draftbase.com/launch')
  assert.equal(b.mustTag, 'draftbase')
  assert.equal(b.preferredAt?.toISOString().slice(0, 10), DAY(10))
  assert.equal(b.replyBy?.getTime(), NOW.getTime() + 72 * 3600_000)
  const [row] = await sql`select payment_info, salt from bookings where code = ${(r as { code: string }).code}`
  assert.equal(row.payment_info, null)
  assert.equal(fakeEscrowControl.calls.length, 0)
})

test('refusals, one line each', db, async () => {
  await refused({ format: 'nope' }, "@maya_builds doesn't take that.")
  await sql`update creators set formats_on = '{post,video}' where handle_lc = 'maya_builds'`
  await refused({ format: 'podcast' }, "@maya_builds doesn't take podcasts.")
  await refused({ brief: '   ' }, 'Add a brief.')
  await refused({ brief: 'x'.repeat(MAX_BRIEF + 1) }, 'Keep the brief under 1,000 characters.')
  await refused({ offerCents: 99 }, 'Offer at least $1.')
  await refused({ offerCents: 150.5 }, 'Offer at least $1.')
  await refused({ offerCents: undefined }, 'Offer at least $1.')
  await refused({ offerCents: '54000' }, 'Offer at least $1.')
  await refused({ preferredAt: DAY(0) }, 'Pick a date at least 3 days out.')
  await refused({ preferredAt: 'soon' }, 'Pick a date.')
  await refused({ mustLink: 'http://x.com' }, 'Use an https link.')
  await refused({ mustTag: 'no way' }, 'Use an X handle, like @draftbase.')
  assert.deepEqual(await createRequest('nobody', good, NOW), { error: 'Sign in again.' })
  assert.deepEqual(await createRequest(MAYA, good, NOW), { error: "You can't request yourself." })
  assert.equal((await sql`select 1 from bookings`).length, 0)
})

const TARGET_URL = 'https://x.com/devtom/status/123?s=20'

test('a quote post needs the post it is for; other formats take none (v7.4)', db, async () => {
  await sql`update creators set formats_on = '{post,video,podcast,reply,quote}' where handle_lc = 'maya_builds'`
  for (const targetUrl of [undefined, '', '  ', 'https://example.com/devtom/status/123', 'https://x.com/devtom', 123]) await refused({ format: 'quote', targetUrl }, 'Paste the link to the post you want them to quote.')
  for (const format of ['post', 'video', 'podcast']) await refused({ format, targetUrl: TARGET_URL }, 'Only a quote post is for another post.')
  assert.equal((await sql`select 1 from bookings`).length, 0)

  const r = await req({ format: 'quote', targetUrl: TARGET_URL })
  assert.ok('code' in r, err(r) ?? '')
  const b = (await getBooking(r.code))!
  assert.deepEqual([b.format, b.targetPostId, b.targetUrl], ['quote', '123', 'https://x.com/devtom/status/123'])
  const plain = await req({ targetUrl: ' ' })
  assert.ok('code' in plain)
  const p = (await getBooking(plain.code))!
  assert.deepEqual([p.targetPostId, p.targetUrl], [null, null])
})

test('a reply is not on sale: refused for a live creator, even one with it stored, and for anyone else', db, async () => {
  await sql`update creators set formats_on = '{post,reply}' where handle_lc = 'maya_builds'`
  await refused({ format: 'reply', targetUrl: TARGET_URL }, "@maya_builds doesn't take that.")
  assert.deepEqual(await offer('new_voice', { format: 'reply', targetUrl: TARGET_URL }), { error: "@new_voice doesn't take that." })
  assert.equal((await sql`select 1 from bookings`).length, 0)
  assert.equal(await spend(), 0)
})

test("request again carries the brief, must-haves and target of the founder's own paid booking only", db, async () => {
  await sql`update creators set formats_on = '{post,quote}' where handle_lc = 'maya_builds'`
  const r = await req({ format: 'quote', targetUrl: TARGET_URL, mustTag: '@draftbase' })
  assert.ok('code' in r)
  const again = (o: { x?: string; handle?: string; format?: 'quote' | 'post' } = {}) => requestAgain(r.code, o.x ?? TOM, o.handle ?? 'Maya_Builds', o.format ?? 'quote')
  assert.equal(await again(), null)
  await sql`update bookings set state = 'released' where code = ${r.code}`
  assert.deepEqual(await again(), { brief: 'Show Draftbase', link: null, tag: 'draftbase', targetUrl: 'https://x.com/devtom/status/123' })
  assert.equal(await again({ x: MAYA }), null)
  assert.equal(await again({ handle: 'devtom' }), null)
  assert.equal(await again({ format: 'post' }), null)
  assert.equal(await requestAgain('bad code', TOM, 'maya_builds', 'quote'), null)
  await sql`update bookings set chain_id = 1 where code = ${r.code}`
  assert.equal(await again(), null)
})

test('a missing or bad offer never falls back to a client price', db, async () => {
  for (const offerCents of [undefined, null, NaN, 0, -5000, Infinity]) assert.deepEqual(await req({ offerCents }), { error: 'Offer at least $1.' })
  assert.equal((await sql`select 1 from bookings`).length, 0)
})

test('the creator rule is checked on the server', db, async () => {
  await sql`update creators set request_rule = 'min_followers', request_min_followers = 1000 where handle_lc = 'maya_builds'`
  await sql`update creators set x_followers = 500 where x_user_id = ${TOM}`
  await refused({}, '@maya_builds takes requests from accounts with 1,000+ followers.')
  await sql`update creators set x_followers = null where x_user_id = ${TOM}`
  await refused({}, 'Sign in with X again so we can check your account.')
  await sql`update creators set x_followers = 1000 where x_user_id = ${TOM}`
  assert.ok('code' in (await req()))
})

test('verified rule refuses an unverified founder', db, async () => {
  await sql`update creators set request_rule = 'verified' where handle_lc = 'maya_builds'`
  await refused({}, 'Only verified X accounts can request @maya_builds.')
  await sql`update creators set x_verified = true where x_user_id = ${TOM}`
  assert.ok('code' in (await req()))
})

test('a format the creator turned off is refused even when the sheet is bypassed', db, async () => {
  await sql`update creators set formats_on = '{post}' where handle_lc = 'maya_builds'`
  await refused({ format: 'video' }, "@maya_builds doesn't take videos.")
  assert.ok('code' in (await req({ format: 'post', preferredAt: DAY(8) })))
})

test('a 4th open request is refused; after a decline a new one is accepted', db, async () => {
  const codes: string[] = []
  for (let i = 0; i < 3; i++) {
    const r = await req()
    assert.ok('code' in r)
    codes.push((r as { code: string }).code)
  }
  await refused({}, 'You have 3 open requests to @maya_builds. Wait for an answer.')
  assert.deepEqual(await act(codes[0], { xUserId: MAYA }, 'decline', { reason: 'Not now' }, NOW).then((x) => ('error' in x ? x : { ok: true })), { ok: true })
  assert.ok('code' in (await req()))
})

test('the founder email is saved when given', db, async () => {
  await req({ email: 'tom@example.com' })
  const [t] = await sql`select email from creators where x_user_id = ${TOM}`
  assert.equal(t.email, 'tom@example.com')
})

test('five concurrent sends from one founder: exactly 3 rows, 2 refused with the cap error', db, async () => {
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => req()))
  const ok = rs.filter((r) => 'code' in r)
  const no = rs.filter((r) => 'error' in r)
  assert.equal(ok.length, 3)
  assert.equal(no.length, 2)
  for (const r of no) assert.deepEqual(r, { error: 'You have 3 open requests to @maya_builds. Wait for an answer.' })
  assert.equal((await sql`select 1 from bookings`).length, 3)
})

// ---- answers (Task 4) ----

const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const MAYA_BASE = '0x5a5A5a5a5A5a5a5a5a5A5a5A5A5a5a5A5A5A5A5A'
const code = async (o: Record<string, unknown> = {}) => ((await req(o)) as { code: string }).code
const err = (r: unknown) => ('error' in (r as object) ? (r as { error: string }).error : null)

test('accept without a saved wallet is refused unless one is given; the receiver is stored', db, async () => {
  const c = await code()
  assert.deepEqual(await acceptRequest(c, MAYA, { dueAt: DAY(10) }, NOW), { error: 'Add where we send your money.' })
  assert.equal((await getBooking(c))!.state, 'requested')
  const r = await acceptRequest(c, MAYA, { dueAt: DAY(10), payout: WALLET, via: 'wallet' }, NOW)
  assert.ok(!('error' in r), err(r) ?? '')
  const b = (await getBooking(c))!
  assert.equal(b.state, 'accepted')
  assert.equal(b.receiver, WALLET)
  assert.equal(b.replyBy?.getTime(), NOW.getTime() + 48 * 3600_000)
  assert.equal(b.dueAt?.toISOString().slice(0, 10), DAY(10))
  const [m] = await sql`select payout_address, payout_via from creators where x_user_id = ${MAYA}`
  assert.equal(m.payout_address, WALLET)
})

test('accept with a basename saves the resolved address on the creator and the booking', db, async () => {
  const c = await code()
  const r = await acceptRequest(c, MAYA, { dueAt: DAY(10), payout: 'maya.base.eth', via: 'wallet' }, NOW)
  assert.ok(!('error' in r), err(r) ?? '')
  assert.equal((await getBooking(c))!.receiver, MAYA_BASE)
  const [m] = await sql`select payout_address, payout_name from creators where x_user_id = ${MAYA}`
  assert.equal(m.payout_address, MAYA_BASE)
  assert.equal(m.payout_name, 'maya.base.eth')
})

test('accept uses the saved wallet; a later wallet change never moves the receiver', db, async () => {
  await sql`update creators set payout_address = ${WALLET} where x_user_id = ${MAYA}`
  const c = await code()
  assert.ok(!('error' in (await acceptRequest(c, MAYA, { dueAt: DAY(10) }, NOW))))
  await sql`update creators set payout_address = ${MAYA_BASE} where x_user_id = ${MAYA}`
  assert.equal((await getBooking(c))!.receiver, WALLET)
})

test('accept date checks: 72h to 30 days; a bad date saves no wallet', db, async () => {
  const c = await code()
  assert.equal(err(await acceptRequest(c, MAYA, { dueAt: DAY(1), payout: WALLET }, NOW)), 'Pick a date at least 3 days out.')
  assert.equal(err(await acceptRequest(c, MAYA, { dueAt: DAY(40), payout: WALLET }, NOW)), 'Pick a date within 30 days.')
  assert.equal(err(await acceptRequest(c, MAYA, { dueAt: 'soon', payout: WALLET }, NOW)), 'Pick a date.')
  const [m] = await sql`select payout_address from creators where x_user_id = ${MAYA}`
  assert.equal(m.payout_address, null)
  assert.equal(err(await acceptRequest(c, MAYA, { dueAt: DAY(10), payout: 'not a wallet' }, NOW)), "That isn't a Base address.")
})

test('the founder cannot accept, decline or counter; the creator cannot take a counter or withdraw', db, async () => {
  const c = await code()
  const no = "You can't do that on this booking."
  assert.equal(err(await acceptRequest(c, TOM, { dueAt: DAY(10), payout: WALLET }, NOW)), no)
  assert.equal(err(await declineRequest(c, TOM, { reason: 'not_a_fit' }, NOW)), no)
  assert.equal(err(await counterRequest(c, TOM, { priceCents: 45000, payout: WALLET }, NOW)), no)
  assert.equal(err(await withdrawRequest(c, MAYA, NOW)), no)
  assert.equal((await sql`select payout_address from creators where x_user_id = ${TOM}`)[0].payout_address, null)
  assert.ok(!('error' in (await counterRequest(c, MAYA, { priceCents: 45000, payout: WALLET }, NOW))))
  assert.equal(err(await takeCounter(c, MAYA, NOW)), no)
  assert.equal(err(await refuseCounter(c, MAYA, NOW)), no)
})

test('counter: price floor, one only, needs a change, date lead 120h', db, async () => {
  const c = await code()
  assert.equal(err(await counterRequest(c, MAYA, { priceCents: 99, payout: WALLET }, NOW)), 'Pick a price of $1 or more.')
  // M-5: the same $100,000 cap as the offer (a bigger number would overflow the int column).
  assert.equal(err(await counterRequest(c, MAYA, { priceCents: 100_000_01, payout: WALLET }, NOW)), 'Pick a price of $100,000 or less.')
  assert.equal(err(await counterRequest(c, MAYA, { priceCents: 2 ** 31, payout: WALLET }, NOW)), 'Pick a price of $100,000 or less.')
  assert.equal(err(await counterRequest(c, MAYA, { payout: WALLET }, NOW)), 'Change the price or the date.')
  assert.equal(err(await counterRequest(c, MAYA, { dueAt: DAY(4), payout: WALLET }, NOW)), 'Pick a date at least 5 days out.')
  assert.equal(err(await counterRequest(c, MAYA, { priceCents: 45000 }, NOW)), 'Add where we send your money.')
  const r = await counterRequest(c, MAYA, { priceCents: 45000, dueAt: DAY(12), note: 'Away first', payout: WALLET }, NOW)
  assert.ok(!('error' in r), err(r) ?? '')
  const b = (await getBooking(c))!
  assert.equal(b.state, 'countered')
  assert.equal(b.receiver, WALLET)
  assert.equal(b.counter?.priceCents, 45000)
  assert.equal(b.replyBy?.getTime(), NOW.getTime() + 48 * 3600_000)
  assert.equal(err(await counterRequest(c, MAYA, { priceCents: 40000 }, NOW)), "This booking can't do that now.")
})

test('counter without a date when the preferred date is inside 120h says "Pick a date too."', db, async () => {
  const c = await code({ preferredAt: DAY(4) })
  assert.equal(err(await counterRequest(c, MAYA, { priceCents: 45000, payout: WALLET }, NOW)), 'Pick a date too.')
  assert.ok(!('error' in (await counterRequest(c, MAYA, { priceCents: 45000, dueAt: DAY(9), payout: WALLET }, NOW))))
})

test('decline needs a reason and stores the words', db, async () => {
  const a = await code()
  assert.equal(err(await declineRequest(a, MAYA, { reason: 'nope' as never }, NOW)), 'Add a reason.')
  assert.equal(err(await declineRequest(a, MAYA, { reason: 'note' }, NOW)), 'Add a reason.')
  assert.equal(err(await declineRequest(a, MAYA, { reason: 'note', note: 'x'.repeat(501) }, NOW)), 'Keep the reason under 500 characters.')
  assert.ok(!('error' in (await declineRequest(a, MAYA, { reason: 'too_much' }, NOW))))
  assert.equal((await getBooking(a))!.declineReason, 'Ask is too much')
  const b = await code()
  await declineRequest(b, MAYA, { reason: 'not_a_fit' }, NOW)
  assert.equal((await getBooking(b))!.declineReason, 'Not a fit')
  const c = await code()
  await declineRequest(c, MAYA, { reason: 'note', note: ' Booked out until March ' }, NOW)
  assert.equal((await getBooking(c))!.declineReason, 'Booked out until March')
})

test('takeCounter applies the counter: accepted, reply_by +48h, receiver from the counter; refuse cancels', db, async () => {
  const c = await code()
  await counterRequest(c, MAYA, { priceCents: 45000, dueAt: DAY(12), payout: WALLET }, NOW)
  await sql`update creators set payout_address = ${MAYA_BASE} where x_user_id = ${MAYA}`
  const later = new Date(NOW.getTime() + 3600_000)
  const r = await takeCounter(c, TOM, later)
  assert.ok(!('error' in r), err(r) ?? '')
  const b = (await getBooking(c))!
  assert.equal(b.state, 'accepted')
  assert.equal(b.priceCents, 45000)
  assert.equal(b.receiver, WALLET)
  assert.equal(b.dueAt?.toISOString().slice(0, 10), DAY(12))
  assert.equal(b.replyBy?.getTime(), later.getTime() + 48 * 3600_000)
  const d = await code()
  await counterRequest(d, MAYA, { priceCents: 45000, payout: WALLET, dueAt: DAY(12) }, NOW)
  assert.ok(!('error' in (await refuseCounter(d, TOM, NOW))))
  assert.equal((await getBooking(d))!.state, 'cancelled')
})

test('withdraw works from requested, countered and accepted, not from funded', db, async () => {
  const a = await code()
  assert.ok(!('error' in (await withdrawRequest(a, TOM, NOW))))
  assert.equal((await getBooking(a))!.state, 'cancelled')
  const b = await code()
  await counterRequest(b, MAYA, { priceCents: 45000, dueAt: DAY(12), payout: WALLET }, NOW)
  assert.ok(!('error' in (await withdrawRequest(b, TOM, NOW))))
  const c = await code()
  await acceptRequest(c, MAYA, { dueAt: DAY(10), payout: WALLET }, NOW)
  assert.ok(!('error' in (await withdrawRequest(c, TOM, NOW))))
  assert.equal((await getBooking(c))!.state, 'cancelled')
  const d = await code()
  await acceptRequest(d, MAYA, { dueAt: DAY(10), payout: WALLET }, NOW)
  await sql`update bookings set state = 'funded' where code = ${d}`
  assert.equal(err(await withdrawRequest(d, TOM, NOW)), "This booking can't do that now.")
})

test('creatorNeedsYou lists a requested row as reply, a funded one as post, never an accepted one', db, async () => {
  const q = await code()
  const a = await code()
  await acceptRequest(a, MAYA, { dueAt: DAY(10), payout: WALLET }, NOW)
  const f = await code()
  await acceptRequest(f, MAYA, { dueAt: DAY(11), payout: WALLET }, NOW)
  await sql`update bookings set state = 'funded', funded_at = ${NOW}, reply_by = null where code = ${f}`
  const items = await creatorNeedsYou(MAYA, new Date(NOW.getTime() + 3600_000))
  assert.deepEqual(items.map((i) => [i.code, i.what]).sort(), [[q, 'reply'], [f, 'post']].sort())
})

test('KIT_BOOK_PER_MINUTE is honoured outside production only', () => {
  assert.equal(bookPerMinute({ KIT_BOOK_PER_MINUTE: '100', NODE_ENV: 'test' }), 100)
  assert.equal(bookPerMinute({ KIT_BOOK_PER_MINUTE: '100', NODE_ENV: 'production' }), 10)
  assert.equal(bookPerMinute({ NODE_ENV: 'development' }), 10)
  for (const bad of ['0', '-3', '2.5', 'abc', '']) assert.equal(bookPerMinute({ KIT_BOOK_PER_MINUTE: bad, NODE_ENV: 'test' }), 10, bad)
})

test('I-1: at 15:00 UTC the lowest and highest days the sheets offer are taken, stored as the end of that day', db, async () => {
  const at3 = new Date('2026-12-21T15:00:00Z')
  const send = dueDayBounds(at3)
  // The founder's sheet: the first day (Dec 24) and the last (Jan 20); the days outside are refused.
  const lo = await createRequest(TOM, { ...good, preferredAt: send.min } as never, at3)
  assert.ok('code' in lo, err(lo) ?? '')
  assert.equal((await getBooking(lo.code))!.preferredAt?.toISOString(), '2026-12-24T23:59:59.999Z')
  const hi = await createRequest(TOM, { ...good, preferredAt: send.max } as never, at3)
  assert.ok('code' in hi, err(hi) ?? '')
  assert.equal(err(await createRequest(TOM, { ...good, preferredAt: '2026-12-23' } as never, at3)), 'Pick a date at least 3 days out.')
  assert.equal(err(await createRequest(TOM, { ...good, preferredAt: '2027-01-21' } as never, at3)), 'Pick a date within 30 days.')
  assert.equal(err(await createRequest(TOM, { ...good, preferredAt: '2027-02-31' } as never, at3)), 'Pick a date.')

  // The creator answers a day later at 15:00: Accept's first day and the counter's first day are taken.
  const later = new Date(at3.getTime() + 24 * 3600_000)
  const accept = dueDayBounds(later, MIN_DUE_LEAD_MS)
  const counter = dueDayBounds(later, COUNTER_DUE_LEAD_MS)
  assert.equal(err(await acceptRequest(lo.code, MAYA, { dueAt: '2026-12-24', payout: WALLET }, later)), 'Pick a date at least 3 days out.')
  const yes = await acceptRequest(lo.code, MAYA, { dueAt: accept.min, payout: WALLET }, later)
  assert.ok(!('error' in yes), err(yes) ?? '')
  assert.equal((yes as { dueAt: Date }).dueAt.toISOString(), '2026-12-25T23:59:59.999Z')
  assert.equal(err(await counterRequest(hi.code, MAYA, { dueAt: '2026-12-26', payout: WALLET }, later)), 'Pick a date at least 5 days out.')
  const ctr = await counterRequest(hi.code, MAYA, { dueAt: counter.min, payout: WALLET }, later)
  assert.ok(!('error' in ctr), err(ctr) ?? '')
  assert.equal((await getBooking(hi.code))!.counter?.dueAt, '2026-12-27T23:59:59.999Z')
})

test('I-1: Accept takes the last day offered and refuses the day after', db, async () => {
  const at3 = new Date('2026-12-21T15:00:00Z')
  const c = (await createRequest(TOM, good as never, at3)) as { code: string }
  const { max } = dueDayBounds(at3)
  assert.equal(err(await acceptRequest(c.code, MAYA, { dueAt: '2027-01-21', payout: WALLET }, at3)), 'Pick a date within 30 days.')
  const r = await acceptRequest(c.code, MAYA, { dueAt: max, payout: WALLET }, at3)
  assert.ok(!('error' in r), err(r) ?? '')
  assert.equal((r as { dueAt: Date }).dueAt.toISOString(), '2027-01-20T23:59:59.999Z')
})

// ---- offers to people not on EarnKit (v7.3 Task 2) ----

const SMALL = 'fx-small'
const offer = (handle: string, o: Record<string, unknown> = {}, founder = TOM, at = NOW) =>
  createRequest(founder, { ...good, handle, format: 'post', ...o } as never, at)
const spend = async () => Number((await sql`select coalesce(sum(usd), 0) as usd from x_spend`)[0].usd)
const CAP_LINE = 'You have 5 open offers to people not on EarnKit yet. Wait for an answer.'

test('unclaimed request gets reply_by = now + 7d and keeps it after the creator goes live', db, async () => {
  const r = await offer('new_voice')
  assert.ok('code' in r, err(r) ?? '')
  const b = (await getBooking(r.code))!
  assert.equal(b.unclaimed, true)
  assert.equal(b.replyBy?.getTime(), NOW.getTime() + 7 * D)
  const [c] = await sql`select x_user_id, live from creators where id = ${b.creatorId}`
  assert.deepEqual({ x: c.x_user_id, live: c.live }, { x: 'fx-new_voice', live: false })
  await sql`update creators set live = true where x_user_id = 'fx-new_voice'`
  const mid = await settle(r.code, new Date(NOW.getTime() + 4 * D))
  assert.equal(mid.state, 'requested')
  assert.equal(mid.replyBy?.getTime(), NOW.getTime() + 7 * D)
  assert.equal((await settle(r.code, new Date(NOW.getTime() + 7 * D + 1000))).state, 'expired')
})

test("a live creator's request still gets 72h", db, async () => {
  const r = await req()
  assert.ok('code' in r)
  const b = (await getBooking(r.code))!
  assert.equal(b.unclaimed, false)
  assert.equal(b.replyBy?.getTime(), NOW.getTime() + 72 * 3600_000)
})

test('an offer to someone not on EarnKit: every format but a podcast', db, async () => {
  assert.deepEqual(await offer('new_voice', { format: 'podcast' }), { error: 'Offers to @new_voice are for a post, a video or a quote post.' })
  assert.equal((await sql`select 1 from creators where x_user_id = 'fx-new_voice'`).length, 0)
  assert.ok('code' in (await offer('new_voice', { format: 'video' })))
  assert.ok('code' in (await offer('new_voice', { format: 'quote', targetUrl: TARGET_URL })))
})

test('no rule or wont_do for unclaimed', db, async () => {
  await person(SMALL, 'small_founder', { followers: 500, verified: false })
  assert.ok('code' in (await offer('new_voice')))
  await sql`update creators set request_rule = 'verified', wont_do = 'No crypto', formats_on = '{video}' where x_user_id = 'fx-new_voice'`
  const r = await offer('new_voice', {}, SMALL)
  assert.ok('code' in r, err(r) ?? '')
})

test("can't request yourself by handle when not live", db, async () => {
  await person('fx-new_voice', 'new_voice')
  assert.deepEqual(await offer('new_voice', {}, 'fx-new_voice'), { error: "You can't request yourself." })
})

test("the 5-cap counts unclaimed bookings, not the creator's current live flag", db, async () => {
  const codes: string[] = []
  for (const h of ['new_voice', 'ana_ships', 'samokoro', 'leapark', 'ravi_ai']) {
    const r = await offer(h)
    assert.ok('code' in r, `${h}: ${err(r)}`)
    codes.push(r.code)
  }
  assert.deepEqual(await offer('few_posts'), { error: CAP_LINE })
  await sql`update creators set live = true where x_user_id = 'fx-ana_ships'`
  assert.deepEqual(await offer('few_posts'), { error: CAP_LINE })
  assert.ok(!('error' in (await withdrawRequest(codes[0], TOM, NOW))))
  const r = await offer('few_posts')
  assert.ok('code' in r, err(r) ?? '')
  // Requests to live creators never count toward it.
  assert.ok('code' in (await req()))
})

test('3 per creator still applies to an unclaimed creator', db, async () => {
  for (let i = 0; i < 3; i++) assert.ok('code' in (await offer('new_voice')))
  assert.deepEqual(await offer('new_voice'), { error: 'You have 3 open requests to @new_voice. Wait for an answer.' })
})

test('createRequest to a cached unclaimed handle charges X nothing', db, async () => {
  assert.ok('code' in (await offer('new_voice')))
  const before = await spend()
  assert.ok(before > 0)
  assert.ok('code' in (await offer('new_voice')))
  assert.equal(await spend(), before)
})

test('lookup busy or paused: no placeholder, no booking', db, async () => {
  assert.deepEqual(await createRequest(TOM, { ...good, handle: 'new_voice', format: 'post' } as never, NOW, { allowCold: () => false }), {
    error: "X isn't answering right now. Try again in a minute.",
  })
  assert.deepEqual(await offer('locked_acct'), { error: "@locked_acct's account is private. Offers go to public accounts." })
  assert.deepEqual(await offer('nobody_here'), { error: "There's no X account called @nobody_here." })
  assert.equal((await sql`select 1 from bookings`).length, 0)
  process.env.KIT_X_MONTHLY_CAP_USD = '0'
  assert.deepEqual(await offer('new_voice'), { error: "X isn't answering right now. Try again in a minute." })
  assert.equal((await sql`select 1 from creators where x_user_id = 'fx-new_voice'`).length, 0)
  assert.equal((await sql`select 1 from bookings`).length, 0)
})

test('accept by the placeholder does not set live', db, async () => {
  const r = await offer('new_voice')
  assert.ok('code' in r)
  const yes = await acceptRequest(r.code, 'fx-new_voice', { dueAt: DAY(10), payout: WALLET }, NOW)
  assert.ok(!('error' in yes), err(yes) ?? '')
  assert.equal((await getBooking(r.code))!.state, 'accepted')
  const [c] = await sql`select payout_address, live from creators where x_user_id = 'fx-new_voice'`
  assert.deepEqual({ payout: c.payout_address, live: c.live }, { payout: WALLET, live: false })
})

test("requestAction's per-IP policy: a used-up allowance makes no placeholder and no booking", db, async () => {
  // requestAction passes { allowCold: () => allowColdLookup(clientIp(headers())) }; it needs a session and
  // request headers, so the same policy is driven here at the lib level.
  const ip = 'test-ip-used-up'
  for (let n = 0; n < 1000 && allowColdLookup(ip); n++);
  assert.deepEqual(await createRequest(TOM, { ...good, handle: 'new_voice', format: 'post' } as never, NOW, { allowCold: () => allowColdLookup(ip) }), {
    error: "X isn't answering right now. Try again in a minute.",
  })
  assert.equal((await sql`select 1 from creators where x_user_id = 'fx-new_voice'`).length, 0)
  assert.equal((await sql`select 1 from bookings`).length, 0)
  assert.equal((await sql`select 1 from x_spend`).length, 0)
  // A cached handle is free: a fresh IP pays for the read once, then the used-up IP can still send to it.
  assert.ok('code' in (await createRequest(TOM, { ...good, handle: 'new_voice', format: 'post' } as never, NOW, { allowCold: () => allowColdLookup('fresh-ip') })))
  assert.ok('code' in (await createRequest(TOM, { ...good, handle: 'new_voice', format: 'post' } as never, NOW, { allowCold: () => allowColdLookup(ip) })))
})

// ---- final review fixes ----

test('an offer to a signed-in person who is not live writes their bell row; a placeholder gets none', db, async () => {
  await sql`
    insert into creators (x_user_id, handle, handle_lc, name, email, live)
    values ('fx-new_voice', 'new_voice', 'new_voice', 'New Voice', 'nv@example.com', false)`
  const r = await offer('new_voice')
  assert.ok('code' in r, err(r) ?? '')
  assert.equal((await getBooking(r.code))!.unclaimed, true)
  const bell = await sql`select kind, email_error from notifications where user_x_id = 'fx-new_voice' and booking_code = ${r.code}`
  assert.equal(bell.length, 1)
  assert.equal(bell[0].kind, 'requested')
  assert.notEqual(bell[0].email_error, 'no email')
  const p = await offer('ana_ships')
  assert.ok('code' in p, err(p) ?? '')
  const [c] = await sql`select placeholder from creators where x_user_id = 'fx-ana_ships'`
  assert.equal(c.placeholder, true)
  assert.equal((await sql`select 1 from notifications where booking_code = ${p.code}`).length, 0)
})

test('a founder at the 5-cap sending to a cold handle charges X nothing', db, async () => {
  for (const h of ['new_voice', 'ana_ships', 'samokoro', 'leapark', 'ravi_ai']) assert.ok('code' in (await offer(h)))
  const before = await spend()
  assert.deepEqual(await offer('few_posts'), { error: CAP_LINE })
  assert.equal(await spend(), before)
})

test('a podcast offer to a cold handle charges X nothing', db, async () => {
  assert.deepEqual(await offer('new_voice', { format: 'podcast' }), { error: 'Offers to @new_voice are for a post, a video or a quote post.' })
  assert.equal(await spend(), 0)
  assert.equal((await sql`select 1 from x_spend`).length, 0)
})

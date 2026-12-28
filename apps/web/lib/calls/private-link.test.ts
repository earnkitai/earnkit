import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import sitemap from '../../app/sitemap'
import { GET as creatorsApi } from '../../app/api/creators/route'
import * as bookingList from '../booking/list'
import * as bookingPublic from '../booking/public'
import { seedPayment, seedRequest } from '../booking/test-seed'
import * as bookingView from '../booking/view'
import * as creator from '../creator'
import * as creatorPage from '../creator-page'
import { migrate, sql } from '../db'
import * as lookups from '../lookup'
import * as mcp from '../mcp/tools'
import * as offers from '../offer-target'
import * as search from '../search'
import { isTestDb, resetKitForTests } from '../test-db'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { authorizeAndFund } from '../booking/store'
import { listNotifications, notificationsIdle, unsentCallNotices } from '../notify'
import * as list from './list'
import * as profile from './profile'
import * as request from './request'
import * as view from './view'
import * as wants from './wants'

/**
 * A person's booking link is for them and a founder who has paid. The main guard: a marked link is saved, then every
 * function a public page, the API, the MCP server or an unpaid founder reads is called, and its real output searched. Every
 * function these modules export must be called here or named below with why it can't leak, so a new one can't be missed.
 */

const run = isTestDb()
const root = join(__dirname, '../..')
const ID = 'x-linked'
const MARK = 'private-marker-4711'
const LINK = `https://cal.com/${MARK}`

/** Not called: pure text and number helpers, and writes that answer only ok or an error. */
const NOT_READERS = new Set([
  'creator.normalisePayout', 'creator.payoutVia', 'creator.goLiveFor', 'creator.orderedFormats', 'creator.syncCreatorFromX',
  'creatorPage.creatorRoute', 'creatorPage.formatEngagement', 'creatorPage.bioLine', 'creatorPage.bookFormat', 'creatorPage.pageKind', 'creatorPage.offered',
  'search.escapeLike', 'offers.ensurePlaceholder', 'mcp.registerTools', 'mcp.getIntroTool', 'mcp.serverInfo', 'bookingList.byDate', 'bookingList.liveCreatorCount', 'bookingView.finishingLine',
  'profile.goLiveWithCalls', 'profile.editCalls', 'profile.setCallsOn', 'profile.cleanCallLink', 'profile.callLinkHost', 'profile.setCallLink',
  'profile.hasCallLink',
  // Each answers with the booking row or an error, exactly as acceptCall does, which is called below.
  'request.counterCall', 'request.declineCall', 'request.takeCallPrice', 'request.refuseCallPrice', 'request.withdrawCall', 'request.setCallTime', 'request.agreeCallTime',
  'request.callOff', 'request.hadCall', 'request.callWentFine', 'request.reportCall', 'request.answerCallReport', 'request.addCallNote',
  'wants.saveWant', 'wants.savedWants', 'wants.deleteWantEmail',
  // What is left to do and whose turn it is, from a booking alone: every part of callView, which is called below.
  'view.callScreen', 'view.callCan', 'view.yourTurn', 'view.firstName', 'bookingList.byDeadline',
  // The owner's own view, which has the link on purpose. The file check below says who may use it.
  'profile.myCallProfile',
])

beforeEach(async () => {
  if (!run) return
  await migrate()
  await resetKitForTests()
  await sql`insert into creators (x_user_id, handle, handle_lc, name, live, price_post, formats_on) values (${ID}, 'linked', 'linked', 'Linked', true, 100, '{post}')`
  await sql`insert into creators (x_user_id, handle, handle_lc, name) values ('x-founder', 'asker', 'asker', 'Asker')`
  await sql`insert into x_profiles (x_user_id, handle, handle_lc, name, typical_reach, engagement, fetched_at) values (${ID}, 'linked', 'linked', 'Linked', 10000, 0.01, now())`
  await profile.goLiveWithCalls(ID, { roles: ['founder'], for: ['advice'], price: 100 })
  await profile.setCallLink(ID, LINK)
})
after(async () => {
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

test('nothing the public or an unpaid founder reads has the booking link', { skip: !run }, async () => {
  assert.equal((await profile.myCallProfile(ID))?.link, LINK, 'the link is there to leak')
  const ids = await sql`select id, x_user_id from creators`
  const id = (x: string) => Number(ids.find((r) => r.x_user_id === x)!.id)
  const now = new Date()
  const ask = { creatorId: id(ID), founderId: id('x-founder'), now }
  const call = await seedRequest({ ...ask, format: 'call', priceCents: 10_000 })
  const post = await seedRequest({ ...ask, format: 'post', priceCents: 10_000 })
  await sql`update bookings set state = 'released' where id = ${post.id}`
  const founder = { xUserId: 'x-founder' }
  const page = await creator.liveCreatorByHandle('linked')
  const [whole] = await sql`select * from creators where x_user_id = ${ID}`

  const out: Record<string, unknown> = {
    'creator.liveCreatorByHandle': page,
    'creator.creatorByXUserId': await creator.creatorByXUserId(ID),
    'creatorPage.creatorJsonLd': creatorPage.creatorJsonLd(page!, 'https://example.com'),
    'search.searchCreators': await search.searchCreators(),
    'lookups.lookup': await lookups.lookup('linked'),
    'lookups.lookupSelf': await lookups.lookupSelf(ID),
    'offers.offerTarget': await offers.offerTarget('linked'),
    'offers.findOffer': await offers.findOffer('linked', '10.9.9.9'),
    'list.listCallPeople': await list.listCallPeople(),
    'wants.findCallPeople': await wants.findCallPeople({ q: 'linked' }, { ip: '10.9.9.9' }),
    // Even handed a whole row, it copies only named fields.
    'profile.publicCall': { handle: 'linked', call: profile.publicCall(whole) },
    'mcp.findCreatorsTool': await mcp.findCreatorsTool({}),
    'bookingView.viewFor': await bookingView.viewFor(call.code, founder, now),
    // What the page of a call hands to each side's screen.
    'view.callView': [
      view.callView((await bookingView.viewFor(call.code, founder, now))!, 'founder', now),
      view.callView((await bookingView.viewFor(call.code, { xUserId: ID }, now))!, 'creator', now),
    ],
    'bookingList.yourRequests': await bookingList.yourRequests('x-founder', now),
    'bookingList.requestsToYou': await bookingList.requestsToYou(ID, now),
    'bookingList.callsNeedingYou': await bookingList.callsNeedingYou(ID, now),
    'bookingPublic.publicViewFor': await bookingPublic.publicViewFor(post.code, now),
    'bookingPublic.receiptFor': await bookingPublic.receiptFor(post.code),
    'request.askForCall': { handle: 'linked', ...(await request.askForCall('x-founder', { handle: 'linked', topic: 'advice', note: 'Hi' }, now)) },
    // The answer of the very yes that saves the link.
    'request.acceptCall': { handle: 'linked', booking: await request.acceptCall(call.code, ID, { payout: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', link: LINK }, now) },
    'profile.paidCallLink': { founder: 'asker', link: await profile.paidCallLink(call.code, 'x-founder', now) },
    bell: [await listNotifications(ID), await listNotifications('x-founder'), 'linked'],
    sitemap: await sitemap(),
    creatorsApi: await (await creatorsApi(new Request('https://example.com/api/creators'))).json(),
  }
  const modules = { creator, creatorPage, search, lookups, offers, list, wants, profile, request, mcp, bookingView, bookingList, bookingPublic, view }
  for (const [m, exports] of Object.entries(modules))
    for (const [name, v] of Object.entries(exports)) {
      const key = `${m}.${name}`
      if (typeof v === 'function') assert.ok(key in out || NOT_READERS.has(key), `call ${key} in this test, or say why it can't leak the booking link`)
    }
  for (const [f, v] of Object.entries(out)) {
    const s = JSON.stringify(v)
    assert.match(s, /linked|asker/i, `${f} read something`)
    assert.ok(!s.includes(MARK), `${f} leaks the booking link`)
  }
})

test('paid: the founder reads the link in one place, and nobody else anywhere', { skip: !run || process.env.KIT_FAKE_ESCROW !== '1' }, async () => {
  const now = new Date()
  const asked = await request.askForCall('x-founder', { handle: 'linked', topic: 'advice', note: 'Hi' }, now)
  assert.ok('code' in asked)
  const { code } = asked
  const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
  assert.ok(!('error' in (await request.acceptCall(code, ID, { payout: WALLET }, now))))
  await seedPayment(code, now, { payer: WALLET })
  fakeEscrowControl.setClock(() => now)
  assert.ok(!('error' in (await authorizeAndFund(code, 'x-founder', '0x1234', WALLET, now))))
  assert.equal(await profile.paidCallLink(code, 'x-founder', now), LINK)
  assert.equal(await profile.paidCallLink(code, ID, now), null)
  assert.equal(await profile.paidCallLink(code, 'x-stranger', now), null)
  await notificationsIdle()
  const owner = process.env.KIT_OWNER_X_IDS
  process.env.KIT_OWNER_X_IDS = 'x-owner'
  const read = JSON.stringify(
    [
      await bookingView.viewFor(code, { xUserId: 'x-founder' }, now),
      await bookingView.viewFor(code, { xUserId: 'x-owner' }, now),
      await bookingList.yourRequests('x-founder', now),
      await sql`select title, body, email from notifications`,
      await unsentCallNotices('x-owner', new Date(now.getTime() + 60_000)),
      await request.setCallTime(code, 'x-founder', new Date(now.getTime() + 72 * 3600_000).toISOString(), now),
    ],
    (_k, v) => (typeof v === 'bigint' ? String(v) : v),
  )
  if (owner === undefined) delete process.env.KIT_OWNER_X_IDS
  else process.env.KIT_OWNER_X_IDS = owner
  assert.match(read, /call_|asker/)
  assert.ok(!read.includes(MARK))
  assert.ok(!('error' in (await request.callOff(code, ID, now))))
  assert.equal(await profile.paidCallLink(code, 'x-founder', now), null)
  fakeEscrowControl.reset()
})

/** Every place a paid call can be, as the page hands it to each side: never the link, a wallet, an email or a note for EarnKit. */
test('a call page gives each side only what is theirs', { skip: !run || process.env.KIT_FAKE_ESCROW !== '1' }, async () => {
  const now = new Date()
  const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
  const PAYER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
  await sql`update creators set email = 'linked-mail@example.com' where x_user_id = ${ID}`
  await sql`update creators set email = 'asker-mail@example.com' where x_user_id = 'x-founder'`
  const seen: string[] = []
  const check = async (code: string, at: Date, place: string, secret: { founder?: string; creator?: string } = {}) => {
    for (const [side, xUserId] of [['founder', 'x-founder'], ['creator', ID]] as const) {
      const v = view.callView((await bookingView.viewFor(code, { xUserId }, at))!, side, at)
      if (side === 'founder') seen.push(v.screen.is)
      const s = JSON.stringify(v).toLowerCase()
      const never = [MARK, WALLET, PAYER, 'linked-mail', 'asker-mail', secret[side === 'founder' ? 'creator' : 'founder']]
      for (const x of never) if (x) assert.ok(!s.includes(x.toLowerCase()), `${place}: the ${side}'s page has ${x}`)
      // The person is never shown what the founder pays on top.
      // The same for their rows on /home and /bookings.
      const rows = JSON.stringify([...(await bookingList.callsNeedingYou(xUserId, at)), ...(await bookingList[side === 'founder' ? 'yourRequests' : 'requestsToYou'](xUserId, at))]).toLowerCase()
      assert.match(rows, /linked|asker/)
      for (const x of never) if (x) assert.ok(!rows.includes(x.toLowerCase()), `${place}: the ${side}'s list has ${x}`)
      if (side === 'creator') assert.ok(!s.includes('12500') && !rows.includes('12500'), `${place}: the person's page has the founder's total`)
    }
  }
  const ok = <T,>(r: T): T => {
    assert.ok(!(r && typeof r === 'object' && 'error' in r), JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? String(v) : v)))
    return r
  }
  const asked = await request.askForCall('x-founder', { handle: 'linked', topic: 'advice', note: 'Hi' }, now)
  assert.ok('code' in asked)
  const { code } = asked
  await check(code, now, 'asked')
  ok(await request.acceptCall(code, ID, { payout: WALLET }, now))
  await check(code, now, 'said yes')
  await seedPayment(code, now, { payer: PAYER })
  fakeEscrowControl.setClock(() => now)
  ok(await authorizeAndFund(code, 'x-founder', '0x1234', PAYER, now))
  await check(code, now, 'paid')
  const start = new Date(now.getTime() + 72 * 3600_000)
  ok(await request.setCallTime(code, 'x-founder', start.toISOString(), now))
  await check(code, now, 'booked')
  const after = new Date(start.getTime() + 3600_000)
  fakeEscrowControl.setClock(() => after)
  await check(code, after, 'after')
  ok(await request.reportCall(code, 'x-founder', { what: 'no_show', note: 'Nobody came' }, after))
  await check(code, after, 'reported')
  ok(await request.answerCallReport(code, ID, { answer: 'disagree', note: 'I was there' }, after))
  ok(await request.addCallNote(code, ID, 'only-for-earnkit-1', after))
  ok(await request.addCallNote(code, 'x-founder', 'only-for-earnkit-2', after))
  await check(code, after, 'review', { creator: 'only-for-earnkit-1', founder: 'only-for-earnkit-2' })
  assert.deepEqual(seen, ['asked', 'pay', 'pick', 'booked', 'after', 'waiting', 'review'])
  fakeEscrowControl.reset()
})

function sources(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(n) && !/\.test\.ts$/.test(n)) out.push(p)
  }
  return out
}

/** A query that would carry the link without naming it: any alias.*, select *, returning * or a row turned into json, with creators in it. */
function wholeRow(query: string): boolean {
  if (!/\bcreators\b/i.test(query)) return false
  // Bookings alone, with creators only in a condition.
  const q = query.replace(/select \* from bookings\s+where/gi, '')
  return /\b\w+\.\*|\b(select|returning)\s+\*|\b(to_jsonb?|row_to_json|jsonb?_agg|jsonb?_build_object)\s*\(/i.test(q)
}

test('the whole-row check knows the ways to select one', () => {
  for (const q of [
    'select * from creators', 'select c.* from kit.creators c', 'select b.id, cr.* from bookings b join creators cr on true', 'select * from bookings b join creators c on true',
    'select to_jsonb(c) from creators c', 'select row_to_json(p) from creators p', 'select json_agg(c) from creators c', 'update creators set live = true returning *',
  ]) assert.ok(wholeRow(q), q)
  for (const q of ['select count(*) from creators', 'select c.handle from creators c', 'select * from bookings where exists (select 1 from creators c)', 'select * from bookings']) assert.ok(!wholeRow(q), q)
})

test('only these files may name the link, and none selects a whole creators row', () => {
  const files = [...sources(join(root, 'app')), ...sources(join(root, 'lib'))].map((p) => ({ f: relative(root, p), src: readFileSync(p, 'utf8') }))
  const using = (re: RegExp) => files.filter((x) => re.test(x.src)).map((x) => x.f).sort()
  // Adding a file here means it gives the link to its owner or to a founder who has paid, and nobody else.
  assert.deepEqual(using(/\bcall_link\b/), ['lib/calls/profile.ts'])
  // The page of a booking asks for it, only for its founder: nothing else may.
  assert.deepEqual(using(/\bpaidCallLink\b/), ['app/b/[code]/page.tsx', 'lib/calls/profile.ts'])
  assert.deepEqual(using(/\bmyCallProfile\b/), ['lib/calls/profile.ts', 'lib/home.ts'])
  // The shape with the link in it: only the owner's own panel on /home may be handed one.
  assert.deepEqual(using(/\bMyCallProfile\b/), ['app/home/CallsPanel.tsx', 'lib/calls/profile.ts', 'lib/home.ts'])
  assert.deepEqual(using(/\bCallsPanel\b/), ['app/home/CallsPanel.tsx', 'app/home/page.tsx'])
  assert.deepEqual(using(/\bcreatorHome\b/), ['app/home/page.tsx', 'lib/home.ts'])
  const queries = files.flatMap(({ f, src }) => [...src.matchAll(/\b(?:sql|operatorSql|tx|db|lock)(?:<[^>`]*>)?`([^`]*)`/g)].map((m) => ({ f, q: m[1] })))
  assert.ok(queries.length > 100, 'the queries were found')
  assert.deepEqual(queries.filter((x) => wholeRow(x.q)), [])
})

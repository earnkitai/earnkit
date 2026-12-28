import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { signSession } from '../auth/session'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { acceptRequest, counterRequest } from '../booking/request'
import { authorizeAndFund, getBooking, settle } from '../booking/store'
import { seedPayment, seedRequest } from '../booking/test-seed'
import type { Booking } from '../booking/machine'
import { REFUND_CHANGED } from '../booking/call-rules'
import { callsNeedingYou } from '../booking/list'
import { viewFor } from '../booking/view'
import { turnLine } from './says'
import { callView } from './view'
import { notificationsIdle, setEmailSender, type OutgoingEmail } from '../notify'
import { goLiveWithCalls, hasCallLink, paidCallLink, setCallLink, setCallsOn } from './profile'
import {
  acceptCall, addCallNote, agreeCallTime, answerCallReport, askForCall, callOff, callWentFine, counterCall, declineCall, hadCall, NOT_FOUND, refuseCallPrice,
  reportCall, setCallTime, takeCallPrice, withdrawCall, type AskInput,
} from './request'

// One person asks far more often here than anyone may in a minute.
process.env.KIT_BOOK_PER_MINUTE = '100000'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const M = 60_000
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const LINK = 'https://cal.com/private-marker-88'
const [ANA, BEN, EVE] = ['fx-ana', 'fx-ben', 'fx-eve']
const GONE = { error: NOT_FOUND }
const plus = (t: Date, ms: number) => new Date(t.getTime() + ms)
/** Times are kept to the minute. */
const minute = (t: Date) => new Date(Math.floor(t.getTime() / M) * M)
const iso = (t: Date) => minute(t).toISOString()
const good = <T extends object>(r: T | { error: string }): T => {
  assert.ok(!('error' in r), 'error' in r ? String(r.error) : '')
  return r as T
}

let sent: OutgoingEmail[] = []
async function person(xId: string, handle: string, o: { followers?: number | null; verified?: boolean | null } = {}) {
  await sql`insert into creators (x_user_id, handle, handle_lc, name, email, x_followers, x_verified)
    values (${xId}, ${handle}, ${handle}, ${handle}, ${`${handle}@example.com`}, ${o.followers === undefined ? 5000 : o.followers}, ${o.verified ?? false})`
}
beforeEach(async () => {
  sent = []
  setEmailSender(async (m) => void sent.push(m))
  if (!run) return
  fakeEscrowControl.reset()
  await migrate()
  await resetKitForTests()
  await person(ANA, 'ana')
  await person(BEN, 'ben')
  await person(EVE, 'eve')
  good(await goLiveWithCalls(ANA, { roles: ['founder'], for: ['advice', 'pitch'], price: 200 }))
})
after(async () => {
  setEmailSender(null)
  if (run) {
    await notificationsIdle()
    await resetKitForTests()
  }
  await sql.end()
})

const ASK: AskInput = { handle: 'ana', topic: 'advice', note: 'How do you price an API?' }
const ask = async (t: Date, o: Partial<AskInput> = {}, who = BEN) => askForCall(who, { ...ASK, ...o }, t)
const asked = async (t: Date): Promise<string> => good(await ask(t)).code
async function accepted(t: Date): Promise<string> {
  const code = await asked(t)
  good(await acceptCall(code, ANA, { payout: WALLET, link: LINK }, t))
  return code
}
async function paid(t: Date): Promise<string> {
  const code = await accepted(t)
  await seedPayment(code, t, { payer: PAYER })
  fakeEscrowControl.setClock(() => t)
  assert.equal(good(await authorizeAndFund(code, BEN, '0x1234', PAYER, t)).state, 'funded')
  return code
}
const get = async (code: string): Promise<Booking> => (await getBooking(code))!

// ---- asking ----

test('ask: free, at the price on their row, with the topic and the note', db, async () => {
  const t = clockNow()
  const code = good(await ask(t, { priceCents: 100, price: 1 } as never)).code
  const b = await get(code)
  assert.deepEqual([b.format, b.state, b.priceCents, b.totalCents, b.callTopic, b.brief, b.paymentInfo], ['call', 'requested', 20000, 25000, 'advice', ASK.note, null])
  assert.equal(b.replyBy!.getTime(), t.getTime() + 72 * H)
})

test('ask: every refusal, and nothing is saved', db, async () => {
  const t = clockNow()
  for (const [o, why] of [
    [{ handle: 'nobody' }, /isn't taking calls/],
    [{ handle: 'eve' }, /isn't taking calls/],
    [{ topic: 'hiring' }, /Pick what the call is about/],
    [{ topic: 'constructor' }, /Pick what the call is about/],
    [{ note: '  ' }, /line about/],
    [{ note: 'x'.repeat(281) }, /280/],
    [{ note: 5 as never }, /line about/],
    [{ email: 'nope' }, /email/],
  ] as const) {
    const r = await ask(t, o)
    assert.ok('error' in r && why.test(r.error), JSON.stringify([o, r]))
  }
  assert.match((await ask(t, {}, ANA) as { error: string }).error, /yourself/)
  assert.deepEqual(await ask(t, {}, 'fx-nobody'), { error: 'Sign in again.' })
  good(await setCallsOn(ANA, false))
  assert.match((await ask(t) as { error: string }).error, /isn't taking calls/)
  assert.equal((await sql`select 1 from bookings`).length, 0)
  assert.equal(good(await setCallsOn(ANA, true)).ok, true)
  assert.ok('code' in (await ask(t, { note: 'x'.repeat(280) })))
})

test('ask: their request rule and the three open requests hold, also when sent at once and mixed with posts', db, async () => {
  const t = clockNow()
  await sql`update creators set request_rule = 'min_followers', request_min_followers = 9000 where x_user_id = ${ANA}`
  assert.match((await ask(t) as { error: string }).error, /9,000\+ followers/)
  await sql`update creators set request_rule = 'anyone' where x_user_id = ${ANA}`
  const ids = await sql`select id, x_user_id from creators`
  const id = (x: string) => Number(ids.find((r) => r.x_user_id === x)!.id)
  await seedRequest({ creatorId: id(ANA), founderId: id(BEN), format: 'post', now: t })
  const all = await Promise.all([1, 2, 3, 4].map(() => ask(t)))
  assert.equal(all.filter((r) => 'code' in r).length, 2)
  assert.match((all.find((r) => 'error' in r) as { error: string }).error, /3 open requests to @ana/)
})

test('ask: a few times a day to one person and in all, counting the closed ones', db, async () => {
  const t = clockNow()
  for (let i = 0; i < 3; i++) good(await withdrawCall(await asked(t), BEN, t))
  assert.match((await ask(plus(t, H)) as { error: string }).error, /3 times in the last day/)
  assert.equal((await sql`select 1 from bookings`).length, 3)
  assert.ok('code' in (await ask(t, {}, EVE)), 'only for this founder')
  const late = plus(t, D + M)
  // At once: still no more than three.
  const all = await Promise.all([1, 2, 3, 4, 5].map(() => ask(late)))
  assert.equal(all.filter((r) => 'code' in r).length, 3)

  for (let i = 0; i < 4; i++) {
    await person(`fx-p${i}`, `p${i}`)
    good(await goLiveWithCalls(`fx-p${i}`, { roles: ['founder'], for: ['advice'], price: 200 }))
  }
  for (const [i, n] of [[0, 3], [1, 3], [2, 1]]) for (let k = 0; k < n; k++) good(await ask(late, { handle: `p${i}` }))
  assert.match((await ask(late, { handle: 'p3' }) as { error: string }).error, /10 people|10 calls/)
  assert.ok('code' in (await ask(plus(late, D + M), { handle: 'p3' })))
})

test('ask: an email is saved, and control characters never reach the database', db, async () => {
  const t = clockNow()
  const code = good(await ask(t, { note: 'Hi\u0000 there\nline two', email: 'new@Example.com' })).code
  assert.equal((await get(code)).brief, 'Hi there\nline two')
  assert.equal((await sql`select email from creators where x_user_id = ${BEN}`)[0].email, 'new@example.com')
})

// ---- answering ----

test('the first yes needs a wallet and a booking link; the next one needs neither', db, async () => {
  const t = clockNow()
  const code = await asked(t)
  assert.match((await acceptCall(code, ANA, { payout: WALLET }, t) as { error: string }).error, /booking link/)
  assert.match((await acceptCall(code, ANA, { payout: WALLET, link: 'https://cal.com.evil.example/x' }, t) as { error: string }).error, /https link/)
  assert.match((await acceptCall(code, ANA, { link: LINK }, t) as { error: string }).error, /where we send your money/)
  const [row] = await sql`select payout_address, call_link from creators where x_user_id = ${ANA}`
  assert.deepEqual([row.payout_address, row.call_link], [null, null], 'a refused yes saves nothing')
  const b = good(await acceptCall(code, ANA, { payout: WALLET, link: LINK }, t))
  assert.deepEqual([b.state, b.receiver], ['accepted', WALLET])
  assert.equal(await hasCallLink(ANA), true)
  assert.equal(good(await acceptCall(await asked(t), ANA, {}, t)).state, 'accepted')
  // Answered already: the link sent along is not saved.
  assert.ok('error' in (await acceptCall(code, ANA, { link: 'https://cal.com/other' }, t)))
  assert.equal((await sql`select call_link from creators where x_user_id = ${ANA}`)[0].call_link, LINK)
})

test('another price: whole dollars from $50, once, with the wallet and link, and the founder takes or refuses it', db, async () => {
  const t = clockNow()
  const code = await asked(t)
  const all = { payout: WALLET, link: LINK }
  assert.match((await counterCall(code, ANA, { price: 300 }, t) as { error: string }).error, /booking link|where we send/)
  for (const price of [49, 200, 300.5, 100_001, NaN, '300' as never]) assert.ok('error' in (await counterCall(code, ANA, { price, ...all }, t)), String(price))
  const c = good(await counterCall(code, ANA, { price: 300, note: 'Longer prep', ...all }, t))
  assert.deepEqual([c.state, c.counter!.priceCents, c.counter!.note], ['countered', 30000, 'Longer prep'])
  const y = good(await takeCallPrice(code, BEN, t))
  assert.deepEqual([y.state, y.priceCents, y.totalCents], ['accepted', 30000, 37500])
  const other = await asked(t)
  good(await counterCall(other, ANA, { price: 100 }, t))
  assert.equal(good(await refuseCallPrice(other, BEN, t)).state, 'cancelled')
})

test('the older answers for posts refuse a call, so its yes always has a booking link', db, async () => {
  const t = clockNow()
  const code = await asked(t)
  const before = await get(code)
  for (const r of [await acceptRequest(code, ANA, { dueAt: '', payout: WALLET }, t), await counterRequest(code, ANA, { priceCents: 30000, payout: WALLET }, t)]) assert.ok('error' in r && /call/.test(r.error), JSON.stringify(r))
  assert.deepEqual(await get(code), before)
  assert.equal((await sql`select payout_address from creators where x_user_id = ${ANA}`)[0].payout_address, null)
  const stranger = await acceptRequest(code, EVE, { dueAt: '', payout: WALLET }, t)
  assert.deepEqual(stranger, await acceptRequest('aaaaaaaaaa', EVE, { dueAt: '', payout: WALLET }, t))
})

test('no, with a reason; and the founder can take a request back', db, async () => {
  const t = clockNow()
  const code = await asked(t)
  assert.ok('error' in (await declineCall(code, ANA, { reason: 'nope' as never }, t)))
  assert.ok('error' in (await declineCall(code, ANA, { reason: 'note', note: ' ' }, t)))
  assert.equal(good(await declineCall(code, ANA, { reason: 'no_time' }, t)).declineReason, 'No time right now')
  assert.equal(good(await declineCall(await asked(t), ANA, { reason: 'note', note: 'Ask me in May' }, t)).declineReason, 'Ask me in May')
  assert.equal(good(await withdrawCall(await asked(t), BEN, t)).state, 'cancelled')
})

// ---- the time and after ----

test('the time: a full time with a zone, kept to the minute; the founder agrees only to the one they were shown', db, async () => {
  const t = clockNow()
  const code = await paid(t)
  const at = minute(plus(t, 3 * D))
  for (const bad of ['', 'tomorrow', '2027-01-05', '2027-01-05T10:00', '2027-02-31T10:00:00Z', '2027-01-05T25:00:00Z', undefined as never]) assert.deepEqual(await setCallTime(code, BEN, bad, t), { error: 'Pick a time.' }, String(bad))
  const b = good(await setCallTime(code, ANA, new Date(at.getTime() + 25_000).toISOString(), t))
  assert.deepEqual([b.state, b.callAt!.getTime(), b.callAgreed], ['live', at.getTime(), false])
  assert.match((await agreeCallTime(code, BEN, iso(plus(at, H)), t) as { error: string }).error, /time changed/)
  assert.equal(good(await agreeCallTime(code, BEN, at.toISOString(), t)).callAgreed, true)
  // The same moment, written in another zone.
  const local = new Date(at.getTime() + 5 * D + 5.5 * H).toISOString().replace('Z', '+05:30')
  assert.equal(good(await setCallTime(code, ANA, local, t)).callAt!.getTime(), at.getTime() + 5 * D)
})

test('called off, already had it, went fine, reported, answered, a note', db, async () => {
  const t = clockNow()
  const a = await paid(t)
  assert.equal(good(await callOff(a, BEN, t)).callDecision!.to, 'refunded')
  const claimed = good(await hadCall(a, ANA, { note: 'On Tuesday' }, plus(t, H)))
  assert.deepEqual([claimed.state, claimed.callReport!.reason, claimed.callDecision], ['flagged', 'had_call', null])
  assert.equal(good(await answerCallReport(a, BEN, { answer: 'agree' }, plus(t, 2 * H))).state, 'released')

  const at = minute(plus(t, 3 * D))
  const b = await paid(t)
  good(await setCallTime(b, BEN, at.toISOString(), t))
  assert.equal(good(await callWentFine(b, BEN, plus(at, H))).state, 'released')

  const c = await paid(t)
  good(await setCallTime(c, BEN, at.toISOString(), t))
  good(await reportCall(c, BEN, { what: 'no_show', note: 'Waited' }, plus(at, H)))
  good(await answerCallReport(c, ANA, { answer: 'disagree', note: 'I was there' }, plus(at, 2 * H)))
  assert.equal(good(await addCallNote(c, BEN, 'I have a screenshot', plus(at, 3 * H))).callNotes!.founder!.note, 'I have a screenshot')
})

test('a stranger, a wrong code and a post all get the same "not found" from every function, and nothing moves', db, async () => {
  const t = clockNow()
  const code = await paid(t)
  const ids = await sql`select id, x_user_id from creators`
  const id = (x: string) => Number(ids.find((r) => r.x_user_id === x)!.id)
  const post = await seedRequest({ creatorId: id(ANA), founderId: id(BEN), format: 'post', now: t })
  const before = await get(code)
  const late = plus(t, 20 * D)
  const at = iso(plus(t, 3 * D))
  const each: ((c: string, x: string) => Promise<object>)[] = [
    (c, x) => acceptCall(c, x, { payout: WALLET, link: LINK }, late),
    (c, x) => counterCall(c, x, { price: 300 }, late),
    (c, x) => declineCall(c, x, { reason: 'no_time' }, late),
    (c, x) => takeCallPrice(c, x, late),
    (c, x) => refuseCallPrice(c, x, late),
    (c, x) => withdrawCall(c, x, late),
    (c, x) => setCallTime(c, x, at, late),
    (c, x) => agreeCallTime(c, x, at, late),
    (c, x) => callOff(c, x, late),
    (c, x) => hadCall(c, x, {}, late),
    (c, x) => callWentFine(c, x, late),
    (c, x) => reportCall(c, x, { what: 'no_show' }, late),
    (c, x) => answerCallReport(c, x, { answer: 'agree' }, late),
    (c, x) => addCallNote(c, x, 'Hi', late),
  ]
  for (const f of each) {
    assert.deepEqual(await f(code, EVE), GONE, `${f}`)
    assert.deepEqual(await f(code, 'fx-nobody'), GONE, `${f}`)
    assert.deepEqual(await f('aaaaaaaaaa', BEN), GONE, `${f}`)
    assert.deepEqual(await f("' or 1=1", BEN), GONE, `${f}`)
    assert.deepEqual(await f(undefined as never, BEN), GONE, `${f}`)
    assert.deepEqual(await f(post.code, BEN), GONE, `${f}`)
  }
  // 20 days on, a settle would have refunded it: a stranger's try never runs one.
  assert.deepEqual(await get(code), before)
})

test('each side can only do its own part', db, async () => {
  const t = clockNow()
  const code = await asked(t)
  for (const r of [await acceptCall(code, BEN, { payout: WALLET, link: LINK }, t), await counterCall(code, BEN, { price: 60 }, t), await declineCall(code, BEN, { reason: 'no_time' }, t), await withdrawCall(code, ANA, t)])
    assert.deepEqual(r, { error: "You can't do that on this booking." })
  assert.equal(await hasCallLink(BEN), false)
  assert.equal((await get(code)).state, 'requested')
})

// ---- the booking link ----

test('the booking link: only the founder who paid, only while the call can still happen', db, async () => {
  const t = clockNow()
  const link = (code: string, x = BEN, at = t) => paidCallLink(code, x, at)
  const code = await asked(t)
  assert.equal(await link(code), null)
  good(await acceptCall(code, ANA, { payout: WALLET, link: LINK }, t))
  assert.equal(await link(code), null, 'a yes is not a payment')
  await seedPayment(code, t, { payer: PAYER })
  assert.equal(await link(code), null)
  fakeEscrowControl.setClock(() => t)
  good(await authorizeAndFund(code, BEN, '0x1234', PAYER, t))
  assert.equal(await link(code), LINK)
  for (const x of [ANA, EVE, 'fx-nobody', '']) assert.equal(await link(code, x), null, x)
  assert.equal(await link('aaaaaaaaaa'), null)
  assert.equal(await link(undefined as never), null)
  assert.equal(await link(await accepted(t)), null, 'another booking of theirs, unpaid')
  assert.equal(await link(code, BEN, plus(t, 14 * D)), null, 'the refund is due, even before anything ran')
  // A newer link replaces it; calls off for others changes nothing for someone who paid.
  good(await setCallLink(ANA, 'https://calendly.com/ana'))
  good(await setCallsOn(ANA, false))
  assert.equal(await link(code), 'https://calendly.com/ana')
  good(await setCallTime(code, BEN, iso(plus(t, 5 * D)), t))
  assert.equal(await link(code), 'https://calendly.com/ana')
  await sql`update bookings set chain_id = 1 where code = ${code}`
  assert.equal(await link(code), null, 'another chain')
  await sql`update bookings set chain_id = (select chain_id from bookings where code <> ${code} limit 1) where code = ${code}`
  // Saved as called off: gone at once, though the refund comes a day later.
  good(await callOff(code, BEN, t))
  assert.equal((await get(code)).state, 'live')
  assert.equal(await link(code), null)
  await settle(code, plus(t, 6 * D))
  assert.equal(await link(code), null)
  await sql`update creators set call_link = 'https://evil.example/x' where x_user_id = ${ANA}`
  await setCallsOn(ANA, true)
  assert.equal(await hasCallLink(ANA), false, 'a stored link we would not open counts as none')
})

test('calling off on a refund time that is no longer true does nothing, and says so', db, async () => {
  const t = clockNow()
  const code = await paid(t)
  good(await setCallTime(code, BEN, iso(plus(t, 4 * D)), t))
  const shown = async (at: Date) => {
    const o = callView((await viewFor(code, { xUserId: BEN }, at))!, 'founder', at).can.off
    assert.ok(o && 'refunds' in o)
    return o.refunds
  }
  const [read, pressed] = [plus(t, 47 * H), plus(t, 49 * H)]
  const old = await shown(read)
  assert.deepEqual(await callOff(code, BEN, pressed, old), { error: REFUND_CHANGED })
  assert.equal((await get(code)).callDecision, null)
  const now = await shown(pressed)
  assert.notEqual(now, old)
  assert.equal(good(await callOff(code, BEN, pressed, now)).callDecision!.dueAt, now)
})

test('what waits on each side: a report with its deadline and outcome, soonest first', db, async () => {
  const t = clockNow()
  const code = await paid(t)
  good(await setCallTime(code, BEN, iso(plus(t, 5 * D)), t))
  const after = plus(t, 5 * D + 30 * M)
  fakeEscrowControl.setClock(() => after)
  assert.deepEqual((await callsNeedingYou(ANA, after)).map((b) => b.call!.screen.is), ['after'])
  good(await reportCall(code, BEN, { what: 'no_show' }, after))
  // Asked later, and its answer is due later than the report's.
  const second = await asked(after)
  const until = plus(after, D).toISOString()
  const list = await callsNeedingYou(ANA, after)
  assert.deepEqual(list.map((b) => [b.code, b.by!.toISOString()]), [[code, until], [second, plus(after, 72 * H).toISOString()]])
  assert.deepEqual(turnLine(list[0].call!), { what: "ben says the call didn't happen", line: ['Answer by ', { at: until }, ', or ben gets the money back.'] })
  assert.deepEqual(await callsNeedingYou(BEN, after), [])
  assert.deepEqual(await callsNeedingYou(EVE, after), [])
  // The founder's side is there too, with what they pay.
  const third = await accepted(after)
  const mine = await callsNeedingYou(BEN, after)
  assert.deepEqual(mine.map((b) => [b.code, b.call!.total]), [[third, 25000]])
  assert.deepEqual((await callsNeedingYou(ANA, after)).map((b) => b.call!.total), [null, null])
  // And silence does what the row said.
  assert.equal((await settle(code, plus(after, D + M)))!.state, 'refunded')
})

test('where it was paid is the wallet of this booking, whatever they use today', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await sql`update creators set payout_via = 'base' where x_user_id = ${ANA}`
  const via = async () => (await viewFor(code, { xUserId: ANA }, t))!.paidVia
  assert.equal(await via(), 'base')
  await sql`update creators set payout_address = ${PAYER} where x_user_id = ${ANA}`
  assert.equal(await via(), 'wallet')
})

test('no email, bell row or log ever has the booking link', db, async () => {
  const t = clockNow()
  const logs: string[] = []
  const was = { log: console.log, error: console.error }
  console.log = console.error = (...a: unknown[]) => void logs.push(a.join(' '))
  try {
    const code = await paid(t)
    good(await setCallTime(code, BEN, iso(plus(t, 3 * D)), t))
    good(await setCallTime(code, ANA, iso(plus(t, 4 * D)), t))
    good(await callOff(code, ANA, t))
    await notificationsIdle()
  } finally {
    Object.assign(console, was)
  }
  assert.ok(sent.length >= 6)
  const rows = await sql`select title, body, email from notifications`
  assert.ok(!JSON.stringify([sent, rows, logs]).includes('private-marker'))
})

// ---- the server actions ----

test('the actions: signed out, a stranger, the wrong side and the right person', db, async () => {
  const jar = { value: null as string | null }
  // Next's request store doesn't exist here: only the cookie is stood in for.
  const next = require('next/headers') as { cookies: unknown }
  const real = next.cookies
  next.cookies = async () => ({ get: () => (jar.value ? { value: jar.value } : undefined) })
  const as = (x: string | null) => void (jar.value = x && signSession({ xUserId: x, handle: x }))
  const a = require('../../app/b/[code]/actions') as typeof import('../../app/b/[code]/actions')
  try {
    process.env.KIT_INTROS = '0'
    as(null)
    assert.deepEqual(await a.askCallAction(ASK), { error: 'Sign in again.' })
    as(BEN)
    const made = good(await a.askCallAction(ASK)) as { code: string }
    // With intros on nobody asks for a new call, and one that was asked for goes on.
    delete process.env.KIT_INTROS
    assert.deepEqual(await a.askCallAction(ASK), { error: 'New calls can’t be booked any more.' })
    assert.equal((await sql`select 1 from bookings`).length, 1)
    const code = made.code
    const at = iso(plus(clockNow(), 3 * D))
    const each: [string, () => Promise<object>][] = [
      ['accept', () => a.acceptCallAction(code, { payout: WALLET, link: LINK })],
      ['counter', () => a.counterCallAction(code, { price: 300 })],
      ['decline', () => a.declineCallAction(code, { reason: 'no_time' })],
      ['take', () => a.takeCallPriceAction(code)],
      ['refuse', () => a.refuseCallPriceAction(code)],
      ['withdraw', () => a.withdrawCallAction(code)],
      ['time', () => a.setCallTimeAction(code, at)],
      ['agree', () => a.agreeCallTimeAction(code, at)],
      ['off', () => a.callOffAction(code, 'now')],
      ['had', () => a.hadCallAction(code, 'x')],
      ['fine', () => a.callWentFineAction(code)],
      ['report', () => a.reportCallAction(code, { what: 'no_show' })],
      ['answer', () => a.answerCallReportAction(code, { answer: 'agree' })],
      ['note', () => a.addCallNoteAction(code, 'x')],
    ]
    for (const [name, f] of each) {
      as(null)
      assert.deepEqual(await f(), { error: 'Sign in again.' }, name)
      as(EVE)
      assert.deepEqual(await f(), GONE, name)
    }
    assert.equal((await get(code)).state, 'requested')
    as(ANA)
    // Only ok comes back: never the booking, its payment or the link.
    assert.deepEqual(await a.acceptCallAction(code, { payout: WALLET, link: LINK }), { ok: true })
    assert.deepEqual(await a.acceptCallAction(null as never, null as never), GONE)
    as(BEN)
    assert.deepEqual(await a.withdrawCallAction(code), { ok: true })
  } finally {
    delete process.env.KIT_INTROS
    next.cookies = real
  }
})

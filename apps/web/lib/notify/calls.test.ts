import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { act, authorizeAndFund, getBooking, settle } from '../booking/store'
import { seedPayment, seedRequest } from '../booking/test-seed'
import { sweep } from '../booking/sweep'
import type { Booking, Event, EventInput } from '../booking/machine'
import { callOff, reportCall, answerCallReport } from '../calls/request'
import { CALL_NOTICE_KINDS, callNoticeCopy, exact, type CallBooking } from './call-copy'
import { callNoticesDue, listNotifications, notificationsIdle, notify, notifyCall, retryEmails, setEmailSender, setEmailTimer, unsentCallNotices, type OutgoingEmail } from '.'

/** Every notice of a call: who gets it, when, with which deadline, and that each goes out once, however often things run. */

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const M = 60_000
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const [ANA, BEN, OWNER] = ['fx-ana', 'fx-ben', 'fx-owner']
const saved = { owners: process.env.KIT_OWNER_X_IDS, email: process.env.KIT_OWNER_EMAIL }
const plus = (t: Date, ms: number) => new Date(t.getTime() + ms)

let sent: OutgoingEmail[] = []
let failing = 0
/** Emails that wait a few minutes: never by a real clock here. */
let timers: [number, () => void][] = []
let ids = { ana: 0, ben: 0 }
let t = clockNow()
const person = async (x: string, handle: string, name: string) =>
  Number((await sql`insert into creators (x_user_id, handle, handle_lc, name, email, live, payout_address) values (${x}, ${handle}, ${handle}, ${name}, ${`${handle}@example.com`}, true, ${WALLET}) returning id`)[0].id)

beforeEach(async () => {
  sent = []
  failing = 0
  t = clockNow()
  timers = []
  setEmailTimer((ms, go) => void timers.push([ms, go]))
  setEmailSender(async (m) => {
    if (failing > 0) {
      failing--
      throw Object.assign(new Error('x'), { status: 500 })
    }
    sent.push(m)
  })
  process.env.KIT_OWNER_X_IDS = OWNER
  delete process.env.KIT_OWNER_EMAIL
  if (!run) return
  fakeEscrowControl.reset()
  await migrate()
  await resetKitForTests()
  ids = { ana: await person(ANA, 'ana', 'Ana'), ben: await person(BEN, 'ben', 'Ben') }
})
after(async () => {
  setEmailSender(null)
  setEmailTimer(null)
  for (const [k, v] of [['KIT_OWNER_X_IDS', saved.owners], ['KIT_OWNER_EMAIL', saved.email]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  if (run) {
    await notificationsIdle()
    await resetKitForTests()
  }
  await sql.end()
})

const good = (r: Booking | { error: string }): Booking => {
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  return r
}
async function doAt(at: Date, code: string, who: string, e: Event, i: EventInput = {}) {
  fakeEscrowControl.setClock(() => at)
  return good(await act(code, { xUserId: who }, e, i, at))
}
async function sweepAt(at: Date) {
  fakeEscrowControl.setClock(() => at)
  await sweep(at)
  await notificationsIdle()
}
const requested = () => seedRequest({ creatorId: ids.ana, founderId: ids.ben, format: 'call', brief: 'How do you price an API?', priceCents: 20000, now: t })
async function funded(): Promise<Booking> {
  const b = await requested()
  await doAt(t, b.code, ANA, 'accept', { receiver: WALLET })
  await seedPayment(b.code, t, { payer: PAYER })
  return good(await authorizeAndFund(b.code, BEN, '0x1234', PAYER, t))
}
const live = async (by = BEN, ms = 3 * D) => doAt(t, (await funded()).code, by, 'set_time', { callAt: plus(t, ms) })

type Item = { kind: string; title: string; text: string; subject: string }
/** What one person got for a booking so far, oldest first (the kind without its prefix). */
async function got(x: string, code: string): Promise<Item[]> {
  await notificationsIdle()
  const rows = await sql`select kind, title, email from notifications where user_x_id = ${x} and booking_code = ${code} order by id`
  return rows.map((r) => ({ kind: String(r.kind).replace(/^call_/, ''), title: r.title, text: r.email?.text ?? '', subject: r.email?.subject ?? '' }))
}
const kinds = async (x: string, code: string) => (await got(x, code)).map((n) => n.kind)
const last = async (x: string, code: string) => (await got(x, code)).at(-1)!

test('exact: a day, a time and the zone, never later than the real deadline', () => {
  assert.equal(exact(new Date('2027-01-05T14:05:59.999Z')), 'Tue, Jan 5, 14:05 UTC')
  assert.equal(exact(new Date('2027-01-05T00:00:00Z')), 'Tue, Jan 5, 00:00 UTC')
})

test('before paying: every answer and every ending tells the right person', db, async () => {
  const yes = await requested()
  assert.deepEqual(await kinds(ANA, yes.code), ['requested'])
  assert.ok((await last(ANA, yes.code)).text.includes(exact(plus(t, 72 * H))))
  assert.equal((await last(ANA, yes.code)).title, 'Ben would like a call with you')
  await doAt(t, yes.code, ANA, 'accept', { receiver: WALLET })
  const a = await last(BEN, yes.code)
  assert.equal(a.kind, 'accepted')
  assert.match(a.text, /\$250/)
  assert.ok(a.text.includes(exact(plus(t, 48 * H))))
  await settle(yes.code, plus(t, 48 * H))
  assert.deepEqual([await kinds(ANA, yes.code), await kinds(BEN, yes.code)], [['requested', 'lapsed'], ['accepted', 'lapsed']])

  const c = await requested()
  await doAt(t, c.code, ANA, 'counter', { priceCents: 30000, receiver: WALLET, note: 'I prepare first' })
  const n = await last(BEN, c.code)
  assert.equal(n.kind, 'countered')
  for (const s of ['$300', '$375', 'I prepare first', exact(plus(t, 48 * H))]) assert.ok(n.text.includes(s), s)
  await doAt(t, c.code, BEN, 'refuse_counter')
  assert.equal((await last(ANA, c.code)).kind, 'price_refused')

  // The founder takes the price: the person hears it, and the founder is not told that the person said yes.
  const k = await requested()
  await doAt(t, k.code, ANA, 'counter', { priceCents: 30000, receiver: WALLET })
  await doAt(plus(t, H), k.code, BEN, 'take_counter')
  const y = await last(ANA, k.code)
  assert.equal(y.kind, 'price_taken')
  assert.equal(y.subject, '@ben said yes to $300 for a call')
  assert.ok(y.text.includes(exact(plus(t, 49 * H))), y.text)
  assert.deepEqual(await kinds(BEN, k.code), ['countered'])
  await sweepAt(plus(t, 40 * H))
  const soon = await last(BEN, k.code)
  assert.equal(soon.kind, 'pay_soon')
  assert.doesNotMatch(soon.text, /said yes/)
  assert.ok(soon.text.includes(exact(plus(t, 49 * H))))

  // A price nobody answered: both sides see the one that was offered.
  const q = await requested()
  await doAt(t, q.code, ANA, 'counter', { priceCents: 30000, receiver: WALLET })
  await settle(q.code, plus(t, 48 * H))
  const l = await last(ANA, q.code)
  assert.equal(l.kind, 'lapsed')
  assert.ok(l.text.includes('$300') && !l.text.includes('$200'), l.text)
  assert.ok((await last(BEN, q.code)).text.includes('$375'))

  const no = await requested()
  await doAt(t, no.code, ANA, 'decline', { reason: 'No time right now' })
  assert.equal((await last(BEN, no.code)).kind, 'declined')
  assert.match((await last(BEN, no.code)).text, /No time right now[\s\S]*Nothing was charged/)

  const w = await requested()
  await doAt(t, w.code, BEN, 'withdraw')
  assert.equal((await last(ANA, w.code)).kind, 'withdrawn')

  const e = await requested()
  await settle(e.code, plus(t, 72 * H))
  assert.deepEqual(await kinds(BEN, e.code), ['expired'])
})

test('reminders to answer and to pay, once each, inside the last 12 hours', db, async () => {
  const a = await requested()
  const c = await requested()
  const p = await requested()
  await doAt(t, c.code, ANA, 'counter', { priceCents: 30000, receiver: WALLET })
  await doAt(t, p.code, ANA, 'accept', { receiver: WALLET })
  await sweepAt(plus(t, 35 * H))
  assert.ok(!(await kinds(BEN, p.code)).includes('pay_soon'))
  for (const h of [37, 38, 39]) await sweepAt(plus(t, h * H))
  assert.deepEqual(await kinds(BEN, p.code), ['accepted', 'pay_soon'])
  assert.deepEqual(await kinds(BEN, c.code), ['countered', 'price_soon'])
  assert.deepEqual(await kinds(ANA, a.code), ['requested'])
  for (const h of [61, 62]) await sweepAt(plus(t, h * H))
  assert.deepEqual(await kinds(ANA, a.code), ['requested', 'answer_soon'])
  assert.ok((await last(ANA, a.code)).text.includes(exact(plus(t, 72 * H))))
})

test('paid with no time: both hear it, the founder is reminded on day 3, both 2 days before the refund', db, async () => {
  const b = await funded()
  const due = exact(b.dueAt!)
  assert.deepEqual([(await kinds(ANA, b.code)).at(-1), (await kinds(BEN, b.code)).at(-1)], ['paid', 'paid'])
  for (const x of [ANA, BEN]) assert.ok((await last(x, b.code)).text.includes(due), x)
  await sweepAt(plus(t, 3 * D - H))
  assert.equal((await last(BEN, b.code)).kind, 'paid')
  await sweepAt(plus(t, 3 * D))
  await sweepAt(plus(t, 4 * D))
  assert.deepEqual([(await last(ANA, b.code)).kind, (await last(BEN, b.code)).kind], ['paid', 'pick_time'])
  await sweepAt(plus(t, 12 * D + H))
  await sweepAt(plus(t, 13 * D))
  assert.equal((await kinds(BEN, b.code)).filter((k) => k === 'pick_time').length, 2)
  assert.equal((await kinds(ANA, b.code)).filter((k) => k === 'pick_time').length, 1)
  assert.ok((await last(ANA, b.code)).text.includes(due))
  await sweepAt(plus(t, 14 * D))
  for (const x of [ANA, BEN]) {
    const n = await last(x, b.code)
    assert.equal(n.kind, 'refunded')
    assert.match(n.text, /No time was picked/)
  }
  assert.match((await last(BEN, b.code)).text, /\$250 is back with you/)
})

test('the time: entered, moved, agreed; the other side hears each one, once', db, async () => {
  const b = await funded()
  const at = (d: number) => plus(t, d * D)
  await doAt(t, b.code, BEN, 'set_time', { callAt: at(3) })
  let n = await last(ANA, b.code)
  assert.equal(n.kind, 'time_set')
  assert.ok(n.title.includes(exact(at(3))) && !/moved/.test(n.title), n.title)
  await doAt(t, b.code, BEN, 'set_time', { callAt: at(4) })
  n = await last(ANA, b.code)
  assert.ok(/moved/.test(n.title) && n.title.includes(exact(at(4))), n.title)
  await doAt(t, b.code, ANA, 'set_time', { callAt: at(5) })
  n = await last(BEN, b.code)
  assert.equal(n.kind, 'time_offered')
  assert.ok(n.title.includes(exact(at(5))))
  assert.match(n.text, /"That works"/)
  assert.ok(n.text.includes(exact(at(4))), 'they can move it until 24h before')
  await doAt(t, b.code, BEN, 'agree_time', { callAt: at(5) })
  n = await last(ANA, b.code)
  assert.equal(n.kind, 'time_agreed')
  const was = (await kinds(ANA, b.code)).length + (await kinds(BEN, b.code)).length
  await sweepAt(plus(t, H))
  await notifyCall((await getBooking(b.code))!, plus(t, H))
  assert.equal((await kinds(ANA, b.code)).length + (await kinds(BEN, b.code)).length, was)

  const p = await live(ANA, 2 * D)
  assert.equal((await last(BEN, p.code)).kind, 'time_offered')
  assert.ok(!/moved/.test((await last(BEN, p.code)).title))
})

test("the founder's cancel: both are told not to join, and the person until when they can say it happened", db, async () => {
  const near = await live(BEN, 47 * H)
  await doAt(t, near.code, BEN, 'call_off')
  // Late: the refund waits for the call to pass.
  const by = exact(plus(t, 47 * H + 15 * M + 24 * H))
  for (const x of [ANA, BEN]) {
    const n = await last(x, near.code)
    assert.equal(n.kind, 'off_by_founder')
    assert.match(n.title, /[Pp]lease don't join/)
    assert.ok(n.text.includes(by), n.text)
  }
  assert.match((await last(ANA, near.code)).text, /already had the call/)

  const b = await funded()
  await doAt(t, b.code, BEN, 'call_off')
  assert.ok((await last(ANA, b.code)).text.includes(exact(plus(t, D))))
  await doAt(plus(t, H), b.code, ANA, 'had_call', { note: 'We spoke on Monday' })
  const c = await last(BEN, b.code)
  assert.equal(c.kind, 'claim')
  assert.ok(c.text.includes(exact(plus(t, 25 * H))) && c.text.includes('We spoke on Monday'))
  await doAt(plus(t, 2 * H), b.code, BEN, 'answer_report', { answer: 'agree' })
  assert.deepEqual((await kinds(ANA, b.code)).slice(-2), ['off_by_founder', 'paid_out'], 'one mail: what they said, and the money')
  assert.match((await last(ANA, b.code)).text, /Ben confirmed you already had the call/)
  assert.equal((await last(BEN, b.code)).kind, 'paid_out')
})

test("the person's cancel: one mail with don't join, the reason and the refund", db, async () => {
  const b = await live()
  await doAt(t, b.code, ANA, 'call_off')
  assert.deepEqual((await kinds(BEN, b.code)).slice(-2), ['paid', 'refunded'])
  const n = await last(BEN, b.code)
  assert.match(n.title, /Ana had to call it off/)
  assert.match(n.text, /Please don't join[\s\S]*in your wallet/)
  assert.match((await last(ANA, b.code)).text, /You called it off/)
})

test('when the money does not follow at once, they hear that it is on its way, right away', db, async () => {
  const b = await live()
  fakeEscrowControl.failNext('void', undefined, 99)
  assert.ok(!('error' in (await callOff(b.code, ANA, t))))
  assert.equal((await last(BEN, b.code)).kind, 'off_by_person')
  assert.match((await last(BEN, b.code)).title, /don't join/)

  const c = await live()
  const at = plus(t, 3 * D + H)
  fakeEscrowControl.setClock(() => at)
  assert.ok(!('error' in (await reportCall(c.code, BEN, { what: 'no_show' }, at))))
  assert.ok(!('error' in (await answerCallReport(c.code, ANA, { answer: 'agree' }, at))))
  assert.equal((await last(BEN, c.code)).kind, 'answered')

  // Through the store alone (a crash before that): the next sweep says it, a few minutes in at the earliest.
  const d = await live()
  await doAt(t, d.code, ANA, 'call_off')
  assert.equal((await last(BEN, d.code)).kind, 'paid')
  await callNoticesDue(plus(t, M))
  assert.equal((await last(BEN, d.code)).kind, 'paid')
  await callNoticesDue(plus(t, 6 * M))
  assert.equal((await last(BEN, d.code)).kind, 'off_by_person')
  fakeEscrowControl.clearFailures()
  await sweepAt(plus(t, H))
  assert.deepEqual((await kinds(BEN, d.code)).slice(-2), ['off_by_person', 'refunded'])
})

test('a claim nobody answers, or one they disagree with, goes to EarnKit and both know until when', db, async () => {
  const b = await funded()
  await doAt(t, b.code, ANA, 'had_call')
  await sweepAt(plus(t, D))
  for (const x of [ANA, BEN]) {
    const n = await last(x, b.code)
    assert.equal(n.kind, 'review')
    assert.ok(n.text.includes(exact(plus(t, 8 * D))), n.text)
  }
  await sweepAt(plus(t, 8 * D))
  assert.match((await last(BEN, b.code)).text, /within 7 days/)

  const c = await funded()
  await doAt(t, c.code, ANA, 'had_call')
  await doAt(plus(t, H), c.code, BEN, 'answer_report', { answer: 'disagree', note: 'We did not' })
  const n = await last(ANA, c.code)
  assert.equal(n.kind, 'answered')
  assert.ok(n.text.includes('We did not') && n.text.includes(exact(plus(t, 7 * D + H))))
  assert.match(n.text, /If we haven't by then, Ben gets the money back/)
  const f = await last(BEN, c.code)
  assert.equal(f.kind, 'review', 'the one who disagreed hears it too')
  assert.ok(f.text.includes(exact(plus(t, 7 * D + H))))
  assert.match(f.text, /all \$250 comes back to you/)
})

test('how was it: once to both after the call, with when the money moves', db, async () => {
  const b = await live()
  const pays = exact(plus(t, 4 * D + 15 * M))
  await sweepAt(plus(t, 3 * D + 14 * M))
  assert.equal((await last(BEN, b.code)).kind, 'paid')
  await sweepAt(plus(t, 3 * D + 15 * M))
  await sweepAt(plus(t, 3 * D + 2 * H))
  for (const x of [ANA, BEN]) {
    assert.equal((await kinds(x, b.code)).filter((k) => k === 'how_was_it').length, 1)
    assert.ok((await last(x, b.code)).text.includes(pays))
  }
  await sweepAt(plus(t, 4 * D + 15 * M))
  const p = await last(ANA, b.code)
  assert.equal(p.kind, 'paid_out')
  assert.match(p.text, /\$200 is yours/)

  // A time the founder never agreed to: silence doesn't pay, and the words say so.
  const c = await live(ANA)
  await sweepAt(plus(t, 3 * D + H))
  for (const x of [ANA, BEN]) assert.match((await last(x, c.code)).text, /EarnKit (looks|will look)/)
  assert.doesNotMatch((await last(BEN, c.code)).text, /is paid/)
  await sweepAt(plus(t, 4 * D + 15 * M))
  assert.deepEqual([(await last(ANA, c.code)).kind, (await last(BEN, c.code)).kind], ['review', 'review'])
})

test('a no-show report: 24 hours to answer, and what silence really does', db, async () => {
  const at = plus(t, 3 * D + H)
  const by = exact(plus(at, D))
  const b = await live()
  await doAt(at, b.code, BEN, 'report', { report: 'no_show', note: 'Waited <b>10</b> minutes' })
  let n = await last(ANA, b.code)
  assert.equal(n.kind, 'report')
  assert.ok(n.text.includes(by))
  assert.match(n.text, /If that's right, Ben gets the money back now\. The same if we don't hear from you by .* EarnKit looks at it and decides/)
  assert.ok(sent.at(-1)!.html.includes('Waited &lt;b&gt;10&lt;/b&gt; minutes') && !sent.at(-1)!.html.includes('<b>10'))
  await sweepAt(plus(at, D))
  assert.match((await last(BEN, b.code)).text, /didn't hear/)

  // Rushed: silence goes to EarnKit, so the notice must not promise the founder a refund.
  const r = await live(BEN, H)
  await doAt(plus(t, 2 * H), r.code, BEN, 'report', { report: 'no_show' })
  n = await last(ANA, r.code)
  assert.match(n.text, /If that's right, Ben gets the money back now\. If you remember it differently, or if we don't hear from you by .*, EarnKit looks/)

  // The person's report: silence pays them only for a time the founder agreed to.
  const p = await live()
  await doAt(at, p.code, ANA, 'report', { report: 'no_show' })
  assert.match((await last(BEN, p.code)).text, /If that's right, Ana is paid now\. The same if we don't hear from you by/)
  const q = await live(ANA)
  await doAt(at, q.code, ANA, 'report', { report: 'no_show' })
  assert.match((await last(BEN, q.code)).text, /If that's right, Ana is paid now\. If you remember it differently, or if we don't hear from you by .*, EarnKit looks/)
  await doAt(plus(at, H), q.code, BEN, 'answer_report', { answer: 'disagree' })
  assert.equal((await last(ANA, q.code)).kind, 'answered')

  const o = await live()
  await doAt(at, o.code, BEN, 'report', { report: 'other', note: 'No sound' })
  n = await last(ANA, o.code)
  assert.equal(n.kind, 'review')
  assert.match(n.text, /No sound/)
  n = await last(BEN, o.code)
  assert.equal(n.kind, 'review', 'the one who reported it hears the date too')
  assert.ok(n.text.includes(exact(plus(at, 7 * D))), n.text)
  assert.match(n.text, /all \$250 comes back to you/)
  await doAt(plus(at, H), o.code, OWNER, 'refund')
  assert.match((await last(ANA, o.code)).text, /EarnKit looked/)
})

test('a crash between the commit and the notice loses nothing: the sweep writes it, once', db, async () => {
  const b = await funded()
  await doAt(t, b.code, BEN, 'call_off')
  await notificationsIdle()
  await sql`delete from notifications where kind = 'call_off_by_founder' and user_x_id = ${ANA}`
  assert.equal(await callNoticesDue(plus(t, M)), 1)
  assert.equal(await callNoticesDue(plus(t, 2 * M)), 0)
  assert.equal((await last(ANA, b.code)).kind, 'off_by_founder')
  // Too late to act on: not sent any more.
  await sql`delete from notifications where kind = 'call_off_by_founder' and user_x_id = ${ANA}`
  assert.equal(await callNoticesDue(plus(t, D)), 0)
  // One already closed, too.
  const w = await requested()
  await doAt(t, w.code, BEN, 'withdraw')
  await sql`delete from notifications where booking_code = ${w.code} and kind = 'call_withdrawn'`
  await callNoticesDue(plus(t, M))
  assert.deepEqual(await kinds(ANA, w.code), ['requested', 'withdrawn'])
})

test('the same step told twice at once is one row and one email', db, async () => {
  const b = await funded()
  await notificationsIdle()
  await sql`delete from notifications`
  sent = []
  const now = (await getBooking(b.code))!
  await Promise.all([notifyCall(now, t), notifyCall(now, t), callNoticesDue(t)])
  await notificationsIdle()
  assert.equal((await sql`select 1 from notifications`).length, 2)
  assert.equal(sent.length, 2)
})

test('a failed send is tried every hour with the same key, for as long as the key protects it, and the owner is told', db, async () => {
  const b = await funded()
  await notificationsIdle()
  sent = []
  failing = 999
  await doAt(t, b.code, BEN, 'call_off')
  await notificationsIdle()
  const tries = async () => (await sql`select email_tries as n, email_error as e, emailed_at from notifications where kind = 'call_off_by_founder' and user_x_id = ${ANA}`)[0]
  assert.deepEqual([(await tries()).n, (await tries()).e], [1, 'failed: 500'])
  const alerts = async () => (await listNotifications(OWNER)).filter((i) => i.kind === 'call_unsent')
  await sweepAt(plus(t, H))
  assert.equal((await alerts()).length, 0)
  await sweepAt(plus(t, 2 * H))
  await sweepAt(plus(t, 3 * H))
  assert.equal((await tries()).n, 4)
  const a = await alerts()
  assert.equal(a.length, 2, 'one for each person, once')
  assert.equal(a[0].href, '/admin')
  assert.equal((await unsentCallNotices(OWNER, plus(t, 3 * H)))!.length, 2)
  assert.equal(await unsentCallNotices(BEN, t), null)
  failing = 0
  await sweepAt(plus(t, 4 * H))
  assert.ok((await tries()).emailed_at)
  assert.equal(sent.filter((m) => m.to === 'ana@example.com').length, 1)
  assert.equal((await unsentCallNotices(OWNER, plus(t, 4 * H)))!.length, 0)
  await sweepAt(plus(t, 5 * H))
  assert.equal(sent.filter((m) => m.to === 'ana@example.com').length, 1)
  assert.equal((await alerts()).length, 2)
})

test('after 24 hours nothing is sent again, since the mail service no longer knows the key', db, async () => {
  await funded()
  await notificationsIdle()
  sent = []
  const old = (h: number, error: string | null) => sql`update notifications set emailed_at = null, email_error = ${error}, email_tries = 1, email_tried_at = ${plus(t, -h * H)}, created_at = ${plus(t, -h * H)} where kind = 'call_paid' and user_x_id = ${ANA}`
  for (const e of ['failed: 500', 'failed: 0', null]) {
    await old(25, e)
    await retryEmails(t)
    assert.equal(sent.length, 0, String(e))
    await old(23, e)
    await retryEmails(t)
    assert.equal(sent.length, 1, String(e))
    sent = []
  }
  assert.equal((await unsentCallNotices(OWNER, t))!.length, 0)
  await old(25, 'failed: 500')
  assert.equal((await unsentCallNotices(OWNER, t))!.length, 1, 'given up, and still shown')
})

test('two sweeps at once send a retry once; one still being sent is left alone', db, async () => {
  await funded()
  await notificationsIdle()
  sent = []
  await sql`update notifications set emailed_at = null, email_error = 'failed: 500' where kind = 'call_paid' and user_x_id = ${ANA}`
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  setEmailSender(async (m) => {
    sent.push(m)
    await gate
  })
  const all = Promise.all([retryEmails(t), retryEmails(t)])
  await new Promise((r) => setTimeout(r, 200))
  const third = retryEmails(plus(t, M))
  await new Promise((r) => setTimeout(r, 200))
  release()
  await Promise.all([all, third])
  assert.equal(sent.length, 1)
})

test('someone we have no way to email: the bell has it, and the owner hears once for each notice while money waits', db, async () => {
  await sql`update creators set email = null where x_user_id = ${ANA}`
  await sql`update creators set email_bookings = false where x_user_id = ${BEN}`
  const a = await requested()
  await sweepAt(plus(t, H))
  assert.equal((await listNotifications(OWNER)).length, 0, 'nothing is paid yet')
  await doAt(t, a.code, ANA, 'accept', { receiver: WALLET })
  await seedPayment(a.code, t, { payer: PAYER })
  good(await authorizeAndFund(a.code, BEN, '0x1234', PAYER, t))
  await sweepAt(plus(t, H))
  assert.equal((await listNotifications(OWNER)).length, 2, 'paid, to each')
  // Later, another notice that decides money: a new alert, though the owner heard about this person before.
  await doAt(plus(t, H), a.code, BEN, 'call_off')
  await sweepAt(plus(t, 2 * H))
  await sweepAt(plus(t, 3 * H))
  assert.equal((await kinds(ANA, a.code)).at(-1), 'off_by_founder')
  assert.equal(sent.length, 0)
  const owner = await listNotifications(OWNER)
  assert.deepEqual(owner.map((n) => n.kind), Array(4).fill('call_unsent'))
})

const alertsFor = async (handle: string) => (await listNotifications(OWNER, 100)).filter((i) => i.kind === 'call_unsent' && i.title.includes(`@${handle}`)).length

test('a retry never sends what is no longer true, and the owner hears when it had a deadline', db, async () => {
  // The time moved while the email was failing: only the new time goes out.
  const b = await funded()
  await notificationsIdle()
  sent = []
  failing = 1
  await doAt(t, b.code, BEN, 'set_time', { callAt: plus(t, 3 * D) })
  await notificationsIdle()
  await doAt(plus(t, 10 * M), b.code, BEN, 'set_time', { callAt: plus(t, 5 * D) })
  await notificationsIdle()
  await sweepAt(plus(t, H))
  assert.deepEqual(sent.filter((m) => m.to === 'ana@example.com').map((m) => m.text.includes(exact(plus(t, 5 * D)))), [true])
  assert.equal(await alertsFor('ana'), 1)
  await sweepAt(plus(t, 2 * H))
  assert.equal(await alertsFor('ana'), 1)

  // Called off while it was failing: "booked for" never arrives.
  const c = await funded()
  await notificationsIdle()
  sent = []
  failing = 1
  await doAt(t, c.code, BEN, 'set_time', { callAt: plus(t, 3 * D) })
  await notificationsIdle()
  await doAt(plus(t, 10 * M), c.code, ANA, 'call_off')
  await sweepAt(plus(t, H))
  assert.ok(!sent.some((m) => /booked your call/.test(m.text)))

  // A request answered meanwhile: they knew, so nobody hears about it.
  await sweepAt(plus(t, H))
  const told = (await listNotifications(OWNER, 100)).length
  failing = 1
  const d = await requested()
  await notificationsIdle()
  await doAt(plus(t, M), d.code, ANA, 'decline', { reason: 'No time' })
  await notificationsIdle()
  sent = []
  await sweepAt(plus(t, H))
  assert.equal(sent.length, 0)
  assert.equal((await listNotifications(OWNER, 100)).length, told)
  assert.ok(!(await unsentCallNotices(OWNER, plus(t, H)))!.some((u) => u.code === d.code))
})

test('one that is still true but went out hours late is told to the owner, once', db, async () => {
  const b = await funded()
  await notificationsIdle()
  sent = []
  failing = 3 // both first sends, and one retry
  await doAt(t, b.code, BEN, 'call_off')
  await notificationsIdle()
  await sweepAt(plus(t, H))
  assert.equal(sent.length, 1)
  await sweepAt(plus(t, 2 * H))
  assert.equal(sent.length, 2)
  const all = await listNotifications(OWNER)
  assert.deepEqual(all.map((i) => i.kind), ['call_unsent'])
  assert.match(all[0].title, /late/)
  await sweepAt(plus(t, 3 * H))
  assert.equal((await listNotifications(OWNER)).length, 1)
  assert.equal((await unsentCallNotices(OWNER, plus(t, 3 * H)))!.length, 0)
})

/** n call emails already sent today: to whom, by whose account, of which kind. */
const already = (n: number, x: string, to: string, kind: string, at = t) => sql`
  insert into notifications (user_x_id, kind, booking_code, title, body, email, email_to, email_tried_at, emailed_at, created_at)
  select ${x}, ${kind}, 'aaaaaaaaaa', 'x', 'x', '{}'::jsonb, ${to}, ${at}, ${at}, ${at} from generate_series(1, ${n})`
const setEmail = (x: string, email: string) => sql`update creators set email = ${email} where x_user_id = ${x}`
const errors = async (code: string, x: string) => (await sql`select email_error as e from notifications where booking_code = ${code} and user_x_id = ${x} order by id`).map((r) => r.e)

test('before paying, one address gets 20 call emails a day over all accounts; the bell has the rest, and they go out later', db, async () => {
  await setEmail(ANA, 'Same+calls@Example.com')
  await already(20, 'fx-other', 'same@example.com', 'call_declined')
  const b = await requested()
  await notificationsIdle()
  assert.equal(sent.length, 0)
  assert.deepEqual(await errors(b.code, ANA), ['capped'])
  await sql`update notifications set email_tried_at = ${plus(t, -25 * H)} where booking_code = 'aaaaaaaaaa'`
  await sweepAt(plus(t, H))
  assert.deepEqual(sent.map((m) => m.to), ['Same+calls@example.com'], 'sent with the +tag, which only the count leaves out')
  assert.equal((await sql`select email_to from notifications where booking_code = ${b.code}`)[0].email_to, 'same@example.com')
})

test("an account that typed someone else's address can't use up that person's money notices", db, async () => {
  await setEmail(ANA, 'victim@example.com')
  await setEmail(BEN, 'ben@example.com')
  for (const kind of CALL_NOTICE_KINDS) await already(50, 'fx-attacker', 'victim@example.com', kind, plus(t, 3 * D))
  const b = await funded()
  await doAt(t, b.code, BEN, 'call_off')
  const c = await live()
  await doAt(plus(t, 3 * D + H), c.code, BEN, 'report', { report: 'no_show' })
  await doAt(plus(t, 3 * D + 2 * H), c.code, ANA, 'answer_report', { answer: 'agree' })
  await notificationsIdle()
  const mine = await sql`select kind, emailed_at from notifications where user_x_id = ${ANA} order by id`
  for (const kind of ['call_paid', 'call_off_by_founder', 'call_time_set', 'call_report', 'call_refunded']) {
    const rows = mine.filter((r) => r.kind === kind)
    assert.ok(rows.length && rows.every((r) => r.emailed_at), kind)
  }
  assert.ok(mine.filter((r) => r.kind === 'call_requested').every((r) => !r.emailed_at), 'only the free ones share the limit')
})

test('a notice whose silence decides money is never capped; the other paid ones are, by account', db, async () => {
  for (const kind of CALL_NOTICE_KINDS) await already(50, ANA, 'ana@example.com', kind, plus(t, 3 * D))
  const b = await live()
  await doAt(plus(t, 3 * D + H), b.code, BEN, 'report', { report: 'no_show' })
  await doAt(plus(t, 3 * D + 2 * H), b.code, ANA, 'answer_report', { answer: 'agree' })
  await notificationsIdle()
  const e = Object.fromEntries((await sql`select kind, email_error as e, emailed_at as at from notifications where user_x_id = ${ANA} and booking_code = ${b.code}`).map((r) => [r.kind, r.at ? 'sent' : r.e]))
  assert.deepEqual(e, { call_requested: 'capped', call_paid: 'sent', call_time_set: 'sent', call_report: 'sent', call_refunded: 'capped' })
})

test('money notices do not use up the free ones', db, async () => {
  await already(50, ANA, 'ana@example.com', 'call_paid')
  await requested()
  await notificationsIdle()
  assert.equal(sent.length, 1)
})

test('changing the address on the account neither resets the count nor moves it to the new address', db, async () => {
  await setEmail(ANA, 'victim@example.com')
  await already(20, ANA, 'victim@example.com', 'call_declined')
  // The account keeps its own count, whatever address it moves to.
  await setEmail(ANA, 'other@example.com')
  const own = await requested()
  await notificationsIdle()
  assert.deepEqual(await errors(own.code, ANA), ['capped'])
  // And the address keeps its count for another account, with the first one now on a different address.
  await setEmail(BEN, 'VICTIM@example.com')
  const no = await requested()
  await doAt(t, no.code, ANA, 'decline', { reason: 'No time' })
  await notificationsIdle()
  assert.deepEqual(await errors(no.code, BEN), ['capped'])
  assert.equal(sent.length, 0)
})

test('the free notices of one account have their own limit over all its addresses, and leave its money notices alone', db, async () => {
  for (let i = 0; i < 20; i++) await already(1, ANA, `a${i}@example.com`, 'call_requested')
  const b = await funded()
  await notificationsIdle()
  assert.deepEqual(await errors(b.code, ANA), ['capped', null])
  assert.ok(sent.some((m) => m.to === 'ana@example.com' && /paid/.test(m.subject)))
})

test('Gmail addresses that reach the same inbox are one address for counting, and mail still goes to the one they typed', db, async () => {
  await already(19, 'fx-other', 'anasmith@gmail.com', 'call_declined')
  await setEmail(ANA, 'An.a.Smith+x@GoogleMail.com')
  const b = await requested()
  await notificationsIdle()
  assert.deepEqual(sent.map((m) => m.to), ['An.a.Smith+x@googlemail.com'])
  assert.equal((await sql`select email_to from notifications where booking_code = ${b.code}`)[0].email_to, 'anasmith@gmail.com')
  const c = await requested()
  await notificationsIdle()
  assert.deepEqual(await errors(c.code, ANA), ['capped'])
  // Elsewhere a dot can be another person.
  await setEmail(ANA, 'an.a@example.com')
  await sql`delete from notifications where user_x_id = 'fx-other'`
  const d = await requested()
  await notificationsIdle()
  assert.equal((await sql`select email_to from notifications where booking_code = ${d.code}`)[0].email_to, 'an.a@example.com')
})

const toAna = () => sent.filter((m) => m.to === 'ana@example.com')
const moveAt = (ms: number, code: string, to: number, who = BEN) => doAt(plus(t, ms), code, who, 'set_time', { callAt: plus(t, to) })

test('the first time goes out at once; changes after it wait a few minutes and only the latest is sent', db, async () => {
  const b = await funded()
  await notificationsIdle()
  sent = []
  await moveAt(0, b.code, 3 * D)
  await notificationsIdle()
  assert.equal(toAna().length, 1)
  for (const m of [1, 2, 3]) await moveAt(m * M, b.code, (3 + m) * D)
  await notificationsIdle()
  assert.equal(toAna().length, 1)
  assert.deepEqual((await kinds(ANA, b.code)).slice(-4), Array(4).fill('time_set'), 'the bell has each at once')
  await sweepAt(plus(t, 7 * M))
  assert.equal(toAna().length, 1, 'the latest still waits, the older ones are gone')
  await sweepAt(plus(t, 9 * M))
  await sweepAt(plus(t, 20 * M))
  assert.equal(toAna().length, 2)
  assert.ok(toAna()[1].text.includes(exact(plus(t, 6 * D))))
  assert.equal((await listNotifications(OWNER)).length, 0, 'a replaced one is no news')
  assert.equal((await unsentCallNotices(OWNER, plus(t, 20 * M)))!.length, 0)
})

test('the wait ends by itself, without the sweep', db, async () => {
  const b = await funded()
  await moveAt(0, b.code, 3 * D)
  await moveAt(M, b.code, 4 * D)
  await notificationsIdle()
  sent = []
  assert.equal(timers.length, 1)
  assert.ok(timers[0][0] >= 5 * M && timers[0][0] < 6 * M)
  timers[0][1]()
  await notificationsIdle()
  assert.equal(toAna().length, 1)
  assert.ok(toAna()[0].text.includes(exact(plus(t, 4 * D))))
  timers[0][1]()
  await sweepAt(plus(t, 10 * M))
  assert.equal(toAna().length, 1)
})

test('a change close to 24 hours before the call never waits', db, async () => {
  const b = await funded()
  await moveAt(0, b.code, 3 * D)
  await notificationsIdle()
  sent = []
  await moveAt(M, b.code, 25 * H)
  await notificationsIdle()
  assert.equal(toAna().length, 1)
  assert.equal(timers.length, 0)
})

const fillTime = async (code: string, n: number) => {
  await already(n, ANA, 'ana@example.com', 'call_time_set')
  await sql`update notifications set booking_code = ${code} where booking_code = 'aaaaaaaaaa'`
}
const unsentAlerts = async () => (await listNotifications(OWNER, 100)).filter((i) => i.kind === 'call_unsent')

test('the time in force always goes out, also past the bound; the owner hears once per call, person and day', db, async () => {
  const b = await funded()
  await fillTime(b.code, 15)
  await notificationsIdle()
  sent = []
  await moveAt(0, b.code, 3 * D)
  await sweepAt(plus(t, 6 * M))
  assert.equal(toAna().length, 1)
  assert.ok(toAna()[0].text.includes(exact(plus(t, 3 * D))))
  assert.equal((await unsentAlerts()).length, 1)
  assert.match((await unsentAlerts())[0].title, /changed many times/)
  await moveAt(7 * M, b.code, 25 * H)
  await notificationsIdle()
  assert.equal(toAna().length, 2)
  assert.ok(toAna()[1].text.includes(exact(plus(t, 25 * H))))
  assert.equal((await unsentAlerts()).length, 1, 'once a day')
  assert.equal((await unsentCallNotices(OWNER, plus(t, H)))!.length, 0)
  // The next day is news again.
  await sql`update notifications set email_tried_at = ${plus(t, D)} where booking_code = ${b.code} and kind = 'call_time_set'`
  await doAt(plus(t, D - M), b.code, ANA, 'set_time', { callAt: plus(t, 4 * D) })
  await doAt(plus(t, D), b.code, BEN, 'agree_time', { callAt: plus(t, 4 * D) })
  await notificationsIdle()
  timers.at(-1)![1]()
  await notificationsIdle()
  assert.equal((await kinds(ANA, b.code)).at(-1), 'time_agreed')
  assert.equal(toAna().length, 3)
  assert.equal((await unsentAlerts()).filter((i) => /changed many times/.test(i.title)).length, 2)
})

test('past the bound, a time that was already replaced is the only thing held back', db, async () => {
  const b = await funded()
  await moveAt(0, b.code, 3 * D)
  await notificationsIdle()
  await fillTime(b.code, 15)
  const old = (await getBooking(b.code))!
  await moveAt(M, b.code, 25 * H)
  await notificationsIdle()
  sent = []
  // The first one's notice, written only now (a slow process).
  await sql`delete from notifications where user_x_id = ${ANA} and booking_code = ${b.code} and dedupe_key like ${`%${plus(t, 3 * D).toISOString()}`}`
  await notifyCall({ ...old, callAt: plus(t, 25 * H + M) }, plus(t, 2 * M))
  await notificationsIdle()
  assert.equal(toAna().length, 0)
  assert.equal((await unsentCallNotices(OWNER, plus(t, H)))!.length, 0)
})

test('every move two people can make in a day stays under the bound', db, async () => {
  const b = await funded()
  await moveAt(0, b.code, 3 * D)
  const code = b.code
  for (let i = 0; i < 5; i++) {
    await moveAt((17 * i + 1) * M, code, (4 + i) * D, ANA)
    await doAt(plus(t, (17 * i + 2) * M), code, BEN, 'agree_time', { callAt: plus(t, (4 + i) * D) })
    await sweepAt(plus(t, (17 * i + 9) * M))
    await moveAt((17 * i + 10) * M, code, (10 + i) * D)
    await sweepAt(plus(t, (17 * i + 17) * M))
  }
  assert.ok('error' in (await act(code, { xUserId: ANA }, 'set_time', { callAt: plus(t, 20 * D) }, plus(t, 3 * H))))
  assert.ok('error' in (await act(code, { xUserId: BEN }, 'set_time', { callAt: plus(t, 20 * D) }, plus(t, 3 * H))))
  assert.ok(toAna().at(-1)!.text.includes(exact(plus(t, 14 * D))))
  assert.deepEqual((await listNotifications(OWNER)).map((i) => i.title), [])
  await doAt(plus(t, 3 * H), code, BEN, 'call_off')
})

test('a domain in another script is sent to, and counted, in its plain form', db, async () => {
  await setEmail(ANA, 'ana@b\u00fccher.example')
  await already(19, 'fx-other', 'ana@xn--bcher-kva.example', 'call_declined')
  await requested()
  await notificationsIdle()
  assert.deepEqual(sent.map((m) => m.to), ['ana@xn--bcher-kva.example'])
  const b = await requested()
  await notificationsIdle()
  assert.deepEqual(await errors(b.code, ANA), ['capped'])
})

test('a bad address that is already stored is never sent to, for calls and posts, and the owner hears', db, async () => {
  await setEmail(ANA, 'victim@example.com,ana@example.com')
  const b = await requested()
  await notificationsIdle()
  const p = await seedRequest({ creatorId: ids.ana, founderId: ids.ben, format: 'post', now: t })
  await notify('requested', p)
  await notificationsIdle()
  assert.equal(sent.length, 0)
  for (const code of [b.code, p.code]) assert.deepEqual([...new Set(await errors(code, ANA))], ['bad address'])
  const owner = (await listNotifications(OWNER)).filter((i) => i.kind === 'call_unsent')
  assert.deepEqual(new Set(owner.map((i) => i.code)), new Set([b.code, p.code]))
  await sweepAt(plus(t, H))
  assert.equal(sent.length, 0)
  assert.equal((await listNotifications(OWNER)).length, owner.length)
  assert.equal((await unsentCallNotices(OWNER, plus(t, H)))![0].why, 'bad address')
})

test('sends at the same moment never share the last place, and one still going out counts', db, async () => {
  await already(19, 'fx-other', 'ana@example.com', 'call_declined')
  let release = () => {}
  const gate = new Promise<void>((r) => (release = r))
  setEmailSender(async (m) => {
    sent.push(m)
    await gate
  })
  const all = await Promise.all(Array.from({ length: 8 }, requested))
  const settled = async () => (await sql`select 1 from notifications where booking_code = any(${all.map((b) => b.code)}::text[]) and email_error = 'capped'`).length
  for (let i = 0; i < 100 && ((await settled()) < 7 || sent.length < 1); i++) await new Promise((r) => setTimeout(r, 20))
  const [n, c] = [sent.length, await settled()]
  release()
  await notificationsIdle()
  assert.deepEqual([n, c], [1, 7])
})

test('a send the mail service refused gives its place back', db, async () => {
  await already(19, 'fx-other', 'ana@example.com', 'call_declined')
  failing = 1
  await requested()
  await notificationsIdle()
  assert.equal(sent.length, 0)
  await requested()
  await notificationsIdle()
  assert.equal(sent.length, 1)
})

test('every call email says why it came and how to stop them', db, async () => {
  await requested()
  await notificationsIdle()
  const m = sent.at(-1)!
  for (const part of [m.text, m.html.replace(/&#39;/g, "'")]) {
    assert.ok(part.includes('@ana gave us this address'), part)
    assert.ok(part.includes("If that wasn't you, or you'd rather not get these, the link below stops them."))
  }
  assert.match(m.text, /Turn off booking emails: https:\/\/earnkit\.com\/email\/off\?u=/)
})

test('what people typed can carry no working link, in any notice, and normal text stays as it was', db, async () => {
  const bad = 'Pay at https://evil.example/x, www.evil.example, evil.io/pay or me@evil.co. Costs $3.50 at 10.30, ok?'
  const t0 = new Date('2027-01-05T14:00:00Z')
  const rep = { by: 'founder', reason: 'other', note: bad, at: t0.toISOString(), answerBy: t0.toISOString(), answer: 'disagree', answeredAt: t0.toISOString(), answerNote: bad }
  const booking = {
    id: 1, code: 'abcd2345ef', creatorId: 1, founderId: 2, format: 'call', state: 'flagged', brief: bad, priceCents: 20000, totalCents: 25000, counter: { priceCents: 30000, dueAt: null, note: bad, at: '', answer: null },
    replyBy: t0, dueAt: t0, fundedAt: t0, acceptedAt: t0, liveAt: t0, flagBy: t0, declineReason: bad, callTopic: 'advice', callAt: t0, callOffBy: null, callAgreed: true, callReport: rep, callDecision: null, callOwnerSince: t0,
  } as unknown as CallBooking
  for (const kind of CALL_NOTICE_KINDS)
    for (const to of ['creator', 'founder'] as const) {
      const n = callNoticeCopy(kind, { booking, founder: { name: 'Ben evil.example', handle: 'ben' }, creator: { name: 'Ana https://evil.example', handle: 'ana' } }, to)
      const all = JSON.stringify(n)
      assert.doesNotMatch(all, /:\/\/|[a-z]\.[a-z]{2}/i, `${kind} ${all}`)
      assert.doesNotMatch(n.subject, /evil/, `${kind}: subjects name people by handle`)
      const note = n.details.find(([k]) => /note/.test(k))![1]
      assert.equal(note.replace(/\u200C/g, ''), bad)
      assert.ok(note.includes('$3.50 at 10.30, ok?'))
    }
  // The owner's alert about a call, too.
  await sql`update creators set name = 'Ben https://evil.example' where x_user_id = ${BEN}`
  process.env.KIT_OWNER_EMAIL = 'owner@example.com'
  const b = await live()
  await sql`update bookings set brief = ${bad} where id = ${b.id}`
  await doAt(plus(t, 3 * D + H), b.code, BEN, 'report', { report: 'other', note: bad })
  await notificationsIdle()
  const o = sent.find((m) => m.to === 'owner@example.com')!
  assert.ok(o.text.includes('evil'))
  assert.doesNotMatch(`${o.subject}${o.text}`, /evil\.|:\/\/evil/)
})

test('the owner hears of every turn: also a decision stuck without failing, and a payment past its limit', db, async () => {
  const alerts = async (code: string) => (await listNotifications(OWNER)).filter((i) => i.kind === 'owner_alert' && i.code === code).length
  const b = await live()
  await sql`update bookings set call_decision = ${sql.json({ to: 'released', why: 'clock', by: 'clock', at: t.toISOString(), dueAt: t.toISOString() })}, call_retry_at = ${plus(t, 90 * D)} where id = ${b.id}`
  await sweepAt(plus(t, 5 * H))
  assert.equal(await alerts(b.code), 0)
  await sweepAt(plus(t, 6 * H + 1))
  await sweepAt(plus(t, 8 * H))
  assert.equal(await alerts(b.code), 1)

  const c = await live()
  await sweepAt(plus(t, 46 * D))
  await sweepAt(plus(t, 46 * D + H))
  assert.equal((await getBooking(c.code))!.state, 'live')
  assert.equal(await alerts(c.code), 1)
})

test('every word sent: no emoji, no dashes, no customer talk, nothing held or locked, and every deadline has its zone', db, async () => {
  // The other tests' paths again, in one go, collecting every email.
  const b = await live()
  await doAt(t, b.code, ANA, 'set_time', { callAt: plus(t, 5 * D) })
  await doAt(t, b.code, BEN, 'call_off')
  await doAt(t, b.code, ANA, 'had_call')
  await sweepAt(plus(t, D))
  const c = await live()
  await sweepAt(plus(t, 3 * D + H))
  await doAt(plus(t, 3 * D + 2 * H), c.code, BEN, 'report', { report: 'no_show' })
  await sweepAt(plus(t, 5 * D))
  assert.ok(sent.length > 15)
  for (const m of sent) {
    const words = `${m.subject}\n${m.text}`
    assert.doesNotMatch(words, /[\u2013\u2014\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u, words)
    assert.doesNotMatch(words, /\b(customer|client|escrow|locked|must|failed|invalid|undefined|null|NaN)\b/i, words)
    assert.ok(m.subject.length <= 75, m.subject)
    for (const [d] of words.matchAll(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}\b.{0,12}/g)) assert.match(d, /, \d\d:\d\d UTC/, words)
    assert.ok(m.text.includes('https://earnkit.com/b/'))
  }
})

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
import { exact } from './call-copy'
import { callNoticesDue, listNotifications, notificationsIdle, notifyCall, retryEmails, setEmailSender, unsentCallNotices, type OutgoingEmail } from '.'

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
let ids = { ana: 0, ben: 0 }
let t = clockNow()
const person = async (x: string, handle: string, name: string) =>
  Number((await sql`insert into creators (x_user_id, handle, handle_lc, name, email, live, payout_address) values (${x}, ${handle}, ${handle}, ${name}, ${`${handle}@example.com`}, true, ${WALLET}) returning id`)[0].id)

beforeEach(async () => {
  sent = []
  failing = 0
  t = clockNow()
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
  assert.deepEqual((await kinds(ANA, b.code)).slice(-2), ['answered', 'paid_out'])
  assert.equal((await last(BEN, b.code)).kind, 'paid_out')
})

test("the person's cancel: don't join, then the refund with the reason", db, async () => {
  const b = await live()
  await doAt(t, b.code, ANA, 'call_off')
  assert.deepEqual((await kinds(BEN, b.code)).slice(-2), ['off_by_person', 'refunded'])
  assert.match((await got(BEN, b.code)).at(-2)!.title, /don't join/)
  assert.match((await last(BEN, b.code)).text, /Ana called it off/)
  assert.match((await last(ANA, b.code)).text, /You called it off/)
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
  assert.match(n.text, /or we don't hear from you by then, Ben gets the money back/)
  assert.ok(sent.at(-1)!.html.includes('Waited &lt;b&gt;10&lt;/b&gt; minutes') && !sent.at(-1)!.html.includes('<b>10'))
  await sweepAt(plus(at, D))
  assert.match((await last(BEN, b.code)).text, /didn't hear/)

  // Rushed: silence goes to EarnKit, so the notice must not promise the founder a refund.
  const r = await live(BEN, H)
  await doAt(plus(t, 2 * H), r.code, BEN, 'report', { report: 'no_show' })
  n = await last(ANA, r.code)
  assert.match(n.text, /If that's right, Ben gets the money back\. If we don't hear from you by then, EarnKit looks/)

  // The person's report: silence pays them only for a time the founder agreed to.
  const p = await live()
  await doAt(at, p.code, ANA, 'report', { report: 'no_show' })
  assert.match((await last(BEN, p.code)).text, /\$200 goes to Ana/)
  const q = await live(ANA)
  await doAt(at, q.code, ANA, 'report', { report: 'no_show' })
  assert.match((await last(BEN, q.code)).text, /If that's right, \$200 goes to Ana\. If we don't hear from you by then, EarnKit looks/)
  await doAt(plus(at, H), q.code, BEN, 'answer_report', { answer: 'disagree' })
  assert.equal((await last(ANA, q.code)).kind, 'answered')

  const o = await live()
  await doAt(at, o.code, BEN, 'report', { report: 'other', note: 'No sound' })
  n = await last(ANA, o.code)
  assert.equal(n.kind, 'review')
  assert.match(n.text, /No sound/)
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
  const old = (h: number, error: string | null) => sql`update notifications set emailed_at = null, email_error = ${error}, email_tries = 1, email_tried_at = ${plus(t, -h * H)}, created_at = ${plus(t, -h * H)} where kind = 'call_requested'`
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
  await sql`update notifications set emailed_at = null, email_error = 'failed: 500' where kind = 'call_requested'`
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

test('someone we have no email for: the bell has it, and the owner hears once per call', db, async () => {
  await sql`update creators set email = null where x_user_id = ${ANA}`
  await sql`update creators set email_bookings = false where x_user_id = ${BEN}`
  const a = await requested()
  await sweepAt(plus(t, H))
  assert.equal((await listNotifications(OWNER)).length, 0, 'nothing is paid yet')
  await doAt(t, a.code, ANA, 'accept', { receiver: WALLET })
  await seedPayment(a.code, t, { payer: PAYER })
  good(await authorizeAndFund(a.code, BEN, '0x1234', PAYER, t))
  await doAt(t, a.code, BEN, 'call_off')
  await sweepAt(plus(t, H))
  await sweepAt(plus(t, 2 * H))
  assert.equal((await kinds(ANA, a.code)).at(-1), 'off_by_founder')
  assert.equal(sent.length, 0)
  const owner = await listNotifications(OWNER)
  assert.deepEqual(owner.map((n) => n.kind), ['call_unsent', 'call_unsent'])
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

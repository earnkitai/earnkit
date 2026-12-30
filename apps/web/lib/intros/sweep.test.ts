import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { MailError } from '../notify/send'
import { POST } from '../../app/api/sweep/route'
import type { Asker } from './base'
import { fakeMail } from './fake-mail'
import { fake, noAnswer } from './fake-stripe'
import { introduce } from './intro'
import { sendDue } from './mail'
import { queueOwnerNews } from './owner-mail'
import { BALANCE_DAYS, checkRefunds, confirmPayment, startPayment, settleByHand } from './pay'
import { queueByTime, sweepIntros } from './sweep'
import { lookAndAsk, approveNow, dueEmails, later, OWNER, seedIntro, seedNeeder, seedPerson, stop } from './test-people'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
const FOUNDER: Asker = { xUserId: 'x-f' }
Object.assign(process.env, { KIT_OWNER_X_IDS: OWNER, KIT_FAKE_STRIPE: '1', KIT_FAKE_MAIL: '1' })
const before = { owner: process.env.KIT_OWNER_EMAIL, secret: process.env.KIT_CRON_SECRET }

let f = 0
let p = 0
let code = ''
const quiet = console.error
beforeEach(async () => {
  if (db.skip) return
  await migrate()
  await fresh()
})
async function fresh(state = 'asked') {
  await resetKitForTests()
  fake.reset()
  fakeMail.reset()
  fake.state.now = () => NOW
  console.error = () => {}
  process.env.KIT_OWNER_EMAIL = 'owner@example.com'
  // Neither fits anyone, so matching adds nothing here.
  f = await seedPerson({ x: 'x-f', name: 'Founder Name', email: 'f@example.com', builds: 'design' })
  p = await seedPerson({ x: 'x-p', name: 'Person Name', email: 'p@example.com', kind: 'shops' })
  code = await seedIntro(f, p, state, NOW)
}
after(async () => {
  console.error = quiet
  for (const [k, v] of [['KIT_OWNER_EMAIL', before.owner], ['KIT_CRON_SECRET', before.secret]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  delete process.env.KIT_INTROS
  if (!db.skip) await resetKitForTests()
  await sql.end()
})
const subjects = () => fakeMail.state.sent.map((m) => m.subject)
const toOwner = () => fakeMail.state.sent.filter((m) => m.to === 'owner@example.com')
const intro = async (c = code) => (await sql`select * from intros where code = ${c}`)[0]
const mail = (at: Date) => sendDue({ now: () => at })
/** Pays for the intro in the way a founder does, and presses "Introduce us". */
async function introduced(at = NOW) {
  await fresh('yes')
  await startPayment(code, FOUNDER, at)
  fake.pay([...fake.state.pages.keys()][0])
  await confirmPayment(code, FOUNDER, at)
  await introduce(code, FOUNDER, null, at)
}

// ---- what only the time makes due ----

test('five days after the introduction went out, and once: "Did you two meet?"', db, async () => {
  await introduced()
  assert.equal(await queueByTime(later(NOW, 30)), 0, 'not before the introduction itself went out')
  await mail(later(NOW, 1)) // it went out a day late
  assert.equal(await queueByTime(later(NOW, 6, -1)), 0)
  assert.equal(await queueByTime(later(NOW, 6)), 1)
  assert.equal(await queueByTime(later(NOW, 7)), 0)
  await mail(later(NOW, 6))
  assert.equal(subjects().at(-1), 'Did you and Person Name meet?')
})
test('paid and not introduced: a reminder after a day and after five, each once', db, async () => {
  await fresh('paid')
  assert.equal(await queueByTime(later(NOW, 1, -1)), 0)
  for (const [day, due] of [[1, 1], [2, 0], [4, 0], [5, 1], [6, 0], [20, 0]]) assert.equal(await queueByTime(later(NOW, day)), due, `day ${day}`)
  assert.deepEqual(await dueEmails(), [`remind_1:${code}`, `remind_5:${code}`])
})
test('after a stopped sweep a founder gets one reminder, not two', db, async () => {
  await fresh('paid')
  await queueByTime(later(NOW, 6))
  assert.deepEqual(await dueEmails(), [`remind_5:${code}`])
})

// ---- the owner ----

test('one email of a kind a day, each thing told once, in the next one what came up meanwhile', db, async () => {
  await fresh('found')
  assert.equal(await queueOwnerNews(NOW), 1)
  await mail(NOW)
  assert.deepEqual(subjects(), ['A match waits for your yes'])
  assert.match(toOwner()[0].text, /Founder Name \(site\d+\.example\) would meet Person Name\. Intro \w{10}\./)
  for (let i = 0; i < 2; i++) await seedIntro(f, await seedPerson({ kind: 'shops' }), 'found', NOW)
  assert.equal(await queueOwnerNews(later(NOW, 1, -1)), 0, 'not twice in a day')
  assert.equal(await queueOwnerNews(later(NOW, 1)), 1)
  await mail(later(NOW, 1))
  assert.equal(subjects().at(-1), '2 matches wait for your yes')
  assert.equal(await queueOwnerNews(later(NOW, 3)), 0, 'nothing new')
})
test('two sweeps at once tell the owner once', db, async () => {
  await fresh('found')
  const made = await Promise.all([1, 2, 3].map(() => queueOwnerNews(NOW)))
  assert.equal(made.reduce((a, b) => a + b, 0), 1)
})
test('a pair the owner made by hand is no news to them', db, async () => {
  await resetKitForTests()
  const by = await seedPerson()
  await seedIntro(by, await seedPerson(), 'found', NOW, { byHand: true })
  await approveNow(by)
  assert.equal(await queueOwnerNews(NOW), 0)
})
test('each kind has its own email', db, async () => {
  await fresh('found')
  await seedIntro(f, await seedPerson(), 'refund_asked', NOW)
  await seedIntro(f, await seedPerson(), 'paid', later(NOW, -7))
  await seedIntro(f, await seedPerson(), 'paid', later(NOW, -7, 1))
  const bad = await seedIntro(f, await seedPerson(), 'refunding', NOW)
  await sql`update intros set owner_why = 'refused', owner_since = ${NOW} where code = ${bad}`
  assert.equal(await queueOwnerNews(NOW), 4)
  await mail(NOW)
  assert.deepEqual(subjects().sort(), ['A founder paid a week ago and wasn’t introduced yet', 'A match waits for your yes', 'A refund waits for your yes', 'Something needs you on EarnKit'])
  for (const m of toOwner()) assert.ok(!m.html.includes('email-banner') && m.text.includes('/admin') && !m.headers['List-Unsubscribe'])
})
test('a problem that is solved before the email goes is not told; one that comes back later is', db, async () => {
  await fresh('refunding')
  const is = (why: string | null, since: Date | null) => sql`update intros set owner_why = ${why}, owner_since = ${since}`
  await is('unreadable', NOW)
  assert.equal(await queueOwnerNews(NOW), 1)
  await is(null, null)
  assert.equal((await mail(NOW)).closed, 1)
  await is('unreadable', later(NOW, 2))
  assert.equal(await queueOwnerNews(later(NOW, 2)), 1)
})
test('an email that was given up is a problem for the owner', db, async () => {
  await fresh('found')
  assert.deepEqual(await lookAndAsk(code, { xUserId: OWNER }, NOW), { error: 'This no longer fits, or one of them stopped our emails. We dropped it.' })
  await sql`insert into intro_emails (dedupe_key, kind, intro_id, gave_up_at, error) select 'meet:x', 'meet', id, ${NOW}, 'failed: 422' from intros`
  assert.equal(await queueOwnerNews(NOW), 1)
  await mail(NOW)
  assert.match(toOwner()[0].text, /we couldn’t send the introduction \(failed: 422\)\. Since 2027-01-10\./)
})
test('an email to the owner that never got out is said again', db, async () => {
  await fresh('found')
  await queueOwnerNews(NOW)
  fakeMail.state.on = () => { throw new MailError(422) }
  assert.equal((await mail(NOW)).gaveUp, 1)
  fakeMail.state.on = () => {}
  assert.equal(await queueOwnerNews(later(NOW, 1)), 1)
})
test('without an address nothing is written down as told', db, async () => {
  await fresh('found')
  delete process.env.KIT_OWNER_EMAIL
  assert.equal(await queueOwnerNews(NOW), 0)
  process.env.KIT_OWNER_EMAIL = 'owner@example.com'
  assert.equal(await queueOwnerNews(NOW), 1)
})

test('paid, introduced before the notice went, and paid again: told again, not a day later', db, async () => {
  await fresh('paid')
  const day = later(NOW, 8)
  await queueOwnerNews(day)
  await sql`update intros set state = 'introduced', introduced_at = ${day}`
  assert.equal((await mail(day)).closed, 1)
  await sql`update intros set state = 'paid', introduced_at = null`
  assert.equal(await queueOwnerNews(later(day, 0, 3600_000)), 1)
  assert.equal(await queueOwnerNews(later(day, 0, 7200_000)), 0)
})
test('what an email left out, as it was solved just then, was not told', db, async () => {
  await fresh('found')
  const other = await seedIntro(f, await seedPerson({ kind: 'shops' }), 'found', NOW)
  await queueOwnerNews(NOW)
  await sql`update intros set state = 'dropped' where code = ${other}`
  await mail(NOW)
  assert.deepEqual(subjects(), ['A match waits for your yes'])
  assert.deepEqual((await sql`select what from intro_told`).map((r) => r.what), [`match:${code}`])
})
test('names are escaped in an email to the owner', db, async () => {
  await fresh('found')
  await sql`update intro_people set name = '<b>"A" & B</b>'`
  await queueOwnerNews(NOW)
  await mail(NOW)
  assert.ok(toOwner()[0].html.includes('&lt;b&gt;&quot;A&quot; &amp; B&lt;/b&gt;') && !toOwner()[0].html.includes('<b>'))
})

// ---- a refund that failed after all ----

const paidBack = async () => {
  await fresh('yes')
  await startPayment(code, FOUNDER, NOW)
  fake.pay([...fake.state.pages.keys()][0])
  await sql`update intros set state = 'expired', ended_at = ${NOW}`
  await confirmPayment(code, FOUNDER, NOW)
  assert.equal((await intro()).state, 'refunded')
  return (await intro()).payment_id as string
}
test('each refund is looked at once a day for 30 days', db, async () => {
  await paidBack()
  assert.equal((await checkRefunds(later(NOW, 1, -1))).fine, 0)
  assert.equal((await checkRefunds(later(NOW, 1))).fine, 1)
  assert.equal((await checkRefunds(later(NOW, 1, 3600_000))).fine, 0, 'not twice in a day')
  assert.equal((await checkRefunds(later(NOW, 29))).fine, 1)
  assert.equal((await checkRefunds(later(NOW, 30))).fine, 0)
})
test('one that failed later is owed again and the owner is told; paid back by hand, it is left alone', db, async () => {
  const payment = await paidBack()
  fake.settleRefund(payment, 'failed')
  const day = later(NOW, 10)
  assert.equal((await checkRefunds(day)).failed, 1)
  const i = await intro()
  assert.deepEqual([i.state, i.owner_why, i.owner_since, i.refunded_at], ['refunding', 'failed', day, null])
  await queueOwnerNews(day)
  await mail(day)
  assert.match(toOwner()[0].text, /did not reach the founder/)
  await sweepIntros(later(day, 0, 3600_000))
  assert.equal(fake.state.calls.filter((c) => c === 'refund').length, 1, 'no second refund by itself')
  assert.deepEqual(await settleByHand({ code }, { xUserId: OWNER }, day), { ok: true })
  assert.deepEqual({ ...(await checkRefunds(later(day, 2))) }, { off: false, fine: 0, failed: 0, errors: 0 })
})
test('the same for a payment we never counted', db, async () => {
  await fresh('yes')
  await startPayment(code, FOUNDER, NOW)
  fake.pay([...fake.state.pages.keys()][0], { amount: 100 })
  await confirmPayment(code, FOUNDER, NOW)
  const [b] = await sql`select * from intro_returns`
  assert.ok(b.done_at)
  assert.equal((await checkRefunds(later(NOW, 1))).fine, 1)
  fake.settleRefund(b.payment_id, 'failed')
  assert.equal((await checkRefunds(later(NOW, 2))).failed, 1)
  const [r] = await sql`select done_at, owner_why from intro_returns`
  assert.deepEqual({ ...r }, { done_at: null, owner_why: 'failed' })
})
test('one that failed because of a dispute is not to be paid another way, for an intro and for a return', db, async () => {
  for (const how of ['the refund says so', 'only the payment says so']) {
    const payment = await paidBack()
    fake.settleRefund(payment, 'failed', how === 'the refund says so')
    fake.dispute(payment)
    await checkRefunds(later(NOW, 2))
    assert.equal((await intro()).owner_why, 'disputed', how)
    await queueOwnerNews(later(NOW, 2))
    await mail(later(NOW, 2))
    assert.match(toOwner()[0].text, /do not send money another way/)
  }
  await fresh('yes')
  await startPayment(code, FOUNDER, NOW)
  fake.pay([...fake.state.pages.keys()][0], { amount: 100 })
  await confirmPayment(code, FOUNDER, NOW)
  const [b] = await sql`select payment_id from intro_returns`
  fake.settleRefund(b.payment_id, 'failed')
  fake.dispute(b.payment_id)
  await checkRefunds(later(NOW, 2))
  assert.equal((await sql`select owner_why from intro_returns`)[0].owner_why, 'disputed')
})
test('a failed refund that turns out to be disputed is told in the next sweep, not a day later', db, async () => {
  const payment = await paidBack()
  fake.settleRefund(payment, 'failed')
  const day = later(NOW, 2)
  await sweepIntros(day)
  assert.match(toOwner()[0].text, /send the money another way/)
  // Another new problem waits for its day.
  await sql`insert into intro_emails (dedupe_key, kind, intro_id, gave_up_at, error) select 'ask:x', 'ask', id, ${day}, 'failed: 422' from intros`
  await sweepIntros(later(day, 0, 3600_000))
  assert.equal(toOwner().length, 1)
  fake.dispute(payment)
  await sweepIntros(later(day, 0, 2 * 3600_000))
  assert.equal(toOwner().length, 2)
  assert.match(toOwner()[1].text, /do not send money another way/)
  await sweepIntros(later(day, 0, 3 * 3600_000))
  assert.equal(toOwner().length, 2)
})
test('what was settled by hand is not looked at again', db, async () => {
  await paidBack()
  await sql`update intros set by_hand_why = 'refused', by_hand_at = ${NOW}`
  await sql`insert into intro_returns (payment_id, intro_id, why, cents, done_at, by_hand_why, by_hand_at) select 'pi_hand', id, 'second', 500, ${NOW}, 'failed', ${NOW} from intros`
  const before = fake.state.calls.length
  assert.deepEqual({ ...(await checkRefunds(later(NOW, 2))) }, { off: false, fine: 0, failed: 0, errors: 0 })
  assert.equal(fake.state.calls.length, before)
})
test('no answer from Stripe says nothing: it is looked at again', db, async () => {
  await paidBack()
  fake.state.on = (op) => { if (op === 'refundsOf') throw noAnswer() }
  assert.equal((await checkRefunds(later(NOW, 1))).errors, 1)
  assert.equal((await intro()).state, 'refunded')
  fake.state.on = () => {}
  assert.equal((await checkRefunds(later(NOW, 1))).fine, 1)
})

// ---- the whole run ----

test('one run: a payment is counted before the yes can expire, and what is found is mailed in the same run', db, async () => {
  await fresh('yes')
  await startPayment(code, FOUNDER, NOW)
  fake.pay([...fake.state.pages.keys()][0])
  const old = await seedIntro(await seedPerson(), await seedPerson({ kind: 'shops' }), 'asked', NOW)
  await seedPerson({ builds: 'security', meets: ['developers'] })
  await seedNeeder({ meets: ['crypto'] })
  const r = (await sweepIntros(later(NOW, 8)))!
  assert.equal((await intro()).state, 'paid')
  assert.equal((await intro(old)).state, 'expired')
  assert.deepEqual(r.matches, { made: 1, dropped: 0 })
  assert.deepEqual(subjects(), ['A match waits for your yes'])
  await sweepIntros(later(NOW, 9))
  assert.deepEqual(subjects().slice(1), ['Ready to meet Person Name?'])
})
test('a yes whose payment page ended unpaid expires in the same run', db, async () => {
  await fresh('yes')
  await startPayment(code, FOUNDER, NOW)
  fake.expire([...fake.state.pages.keys()][0])
  await sweepIntros(later(NOW, 8))
  assert.equal((await intro()).state, 'expired')
})
test('a step that fails does not stop the next', db, async () => {
  await introduced()
  // Payments, the time and matching all break; the introduction still goes out.
  fake.state.on = () => { throw new Error('broken') }
  await sql`alter table intro_people rename column created_at to gone`
  try {
    const r = (await sweepIntros(NOW))!
    assert.equal(r.matches, 'failed')
    assert.equal(r.ok, false)
    assert.equal((r.emails as { sent: number }).sent, 1)
    assert.equal(typeof r.owner, 'object')
  } finally {
    await sql`alter table intro_people rename column gone to created_at`
  }
})
test('a form nobody confirmed is gone after a day; one with an account, or confirmed, stays', db, async () => {
  const old = { confirmed: false, at: new Date(NOW.getTime() - 25 * 3600_000) }
  const [form, account] = [await seedPerson({ ...old, x: null }), await seedPerson(old)]
  assert.equal((await sweepIntros(NOW))!.forms, 1)
  const left = (await sql`select id from intro_people`).map((r) => Number(r.id))
  assert.ok(!left.includes(form) && left.includes(account) && left.includes(f))
})
test('when the time is used up the rest waits for the next hour', db, async () => {
  await introduced()
  const r = (await sweepIntros(NOW, 0))!
  const { ok, owner, ...rest } = r
  assert.ok(ok && Object.values(rest).length === 9 && Object.values(rest).every((x) => x === 'no time'))
  // The owner's turn comes all the same, and takes one waiting email along.
  assert.equal((owner as { sent: number }).sent, 1)
})
test('each step has its own limit', db, async (t) => {
  let clock = 0
  t.mock.method(performance, 'now', () => clock)
  // Payments: 20 seconds for each of three lists.
  for (let i = 0; i < 5; i++) await seedIntro(f, await seedPerson(), 'refunding', NOW)
  fake.state.on = (_op, when) => { if (when === 'before') clock += 15_000; throw noAnswer() }
  assert.equal((await sweepIntros(NOW))!.ok, true)
  assert.equal(fake.state.calls.length, 2, 'payments')
  // Emails: 45 seconds, and 10 for the owner. Each takes 20.
  await fresh('asked')
  for (let i = 0; i < 6; i++) {
    const c = await seedIntro(f, await seedPerson(), 'asked', NOW)
    await sql`insert into intro_emails (dedupe_key, kind, intro_id, created_at) select ${`ask:${c}`}, 'ask', id, ${NOW} from intros where code = ${c}`
  }
  fakeMail.state.on = (w) => { if (w === 'before') clock += 20_000 }
  const r = (await sweepIntros(NOW))!
  assert.deepEqual([(r.emails as { sent: number }).sent, (r.owner as { sent: number }).sent], [3, 1])
  // Never more than what is left of it all.
  await sql`update intro_emails set sent_at = null, next_at = null, maybe_at = null`
  fakeMail.reset()
  fakeMail.state.on = (w) => { if (w === 'before') clock += 20_000 }
  assert.equal(((await sweepIntros(NOW, 30_000))!.emails as { sent: number }).sent, 2)
  // Refunds that arrived: 25 seconds.
  fakeMail.reset()
  await fresh('refunded')
  for (let i = 0; i < 5; i++) await seedIntro(f, await seedPerson(), 'refunded', NOW)
  await sql`update intros set refunded_at = ${NOW}`
  fake.state.on = (op, when) => { if (op === 'refundsOf' && when === 'before') clock += 15_000 }
  const checked = (await sweepIntros(later(NOW, 2)))!.refunds as { failed: number; fine: number }
  assert.equal(checked.failed + checked.fine, 2)
})
test('two whole runs at once: every email once', db, async () => {
  await introduced()
  await seedPerson({ builds: 'security', meets: ['developers'] })
  await seedNeeder({ meets: ['crypto'] })
  await Promise.all([sweepIntros(NOW), sweepIntros(NOW), sweepIntros(NOW)])
  assert.deepEqual(subjects().sort(), ['A match waits for your yes', 'Founder Name, meet Person Name'])
})
test('a refund waiting for our balance reaches the owner through the sweep', db, async () => {
  await introduced()
  await stop('p@example.com')
  Object.assign(fake.state, { refundStatus: 'pending', short: true })
  await sweepIntros(NOW)
  assert.deepEqual(subjects(), ['Your $400 is on its way back'])
  await sweepIntros(later(NOW, BALANCE_DAYS, 60_000))
  assert.match(toOwner()[0].text, /waits for money in our Stripe balance/)
})
test('the route: its secret first, the bookings as before, and nothing of intros when they are off', db, async () => {
  process.env.KIT_CRON_SECRET = 'secret'
  await introduced()
  const post = (secret: string) => POST(new Request('http://localhost/api/sweep', { method: 'POST', headers: { authorization: `Bearer ${secret}` } }))
  assert.equal((await post('wrong')).status, 401)
  assert.equal(subjects().length, 0)
  process.env.KIT_INTROS = '0'
  const off = await (await post('secret')).json()
  assert.ok(typeof off.settled === 'number' && !('intros' in off))
  assert.equal(subjects().length, 0)
  delete process.env.KIT_INTROS
  const good = await post('secret')
  assert.equal(good.status, 200)
  const on = await good.json()
  assert.ok(typeof on.settled === 'number' && typeof on.intros.emails === 'object')
})
test('the route is a 500 when a step failed, or when there is no way to send', db, async (t) => {
  process.env.KIT_CRON_SECRET = 'secret'
  const post = () => POST(new Request('http://localhost/api/sweep', { method: 'POST', headers: { authorization: 'Bearer secret' } }))
  delete process.env.KIT_FAKE_MAIL
  const off = await post()
  process.env.KIT_FAKE_MAIL = '1'
  assert.equal(off.status, 500)
  assert.equal(typeof (await off.json()).settled, 'number', 'and says how far it came')
  await sql`alter table intro_people rename column created_at to gone`
  const broken = await post().finally(() => sql`alter table intro_people rename column gone to created_at`)
  assert.equal(broken.status, 500)
  assert.equal((await post()).status, 200)
})
// ---- with intros switched off ----

const switchedOff = async <T>(run: () => Promise<T>): Promise<T> => {
  process.env.KIT_INTROS = '0'
  try { return await run() } finally { delete process.env.KIT_INTROS }
}
/** Every step that ran, sorted. */
const ran = (r: object | null) => r && Object.keys(r).filter((k) => k !== 'ok').sort()
const MONEY = ['answers', 'emails', 'owner', 'payments', 'refunds']

test('switched off with no money open, the sweep does nothing', db, async () => {
  for (const state of ['found', 'asked', 'yes', 'no', 'introduced', 'met']) {
    await fresh(state)
    assert.equal(await switchedOff(() => sweepIntros(later(NOW, 8))), null, state)
    assert.equal((await intro()).state, state)
  }
  assert.deepEqual(subjects(), [])
})
test('switched off, a founder who paid at Stripe and never came back is counted, and nobody else is written to', db, async () => {
  await fresh('yes')
  const other = await seedIntro(await seedPerson({ builds: 'security' }), await seedNeeder(), 'asked', NOW)
  await sql`insert into intro_emails (dedupe_key, kind, intro_id, created_at) select 'ask:' || code, 'ask', id, ${NOW} from intros where code = ${other}`
  await seedPerson({ builds: 'design' })
  await seedNeeder({ needs: ['design'] })
  await startPayment(code, FOUNDER, NOW)
  fake.pay([...fake.state.pages.keys()][0])
  const r = await switchedOff(() => sweepIntros(NOW))
  assert.deepEqual(ran(r), MONEY)
  assert.equal(r!.ok, true)
  assert.equal((await intro()).state, 'paid')
  await switchedOff(() => sweepIntros(later(NOW, 8)))
  assert.deepEqual(subjects(), ['A founder paid a week ago and wasn’t introduced yet'])
  assert.equal((await intro(other)).state, 'asked')
  assert.equal((await sql`select 1 from intros`).length, 2, 'no new match')
})
test('switched off, a payment for an intro that is over goes back and both the founder and the owner hear of their part', db, async () => {
  await fresh('yes')
  await startPayment(code, FOUNDER, NOW)
  fake.pay([...fake.state.pages.keys()][0])
  await sql`update intros set state = 'passed', ended_at = ${NOW}`
  await switchedOff(() => sweepIntros(NOW))
  assert.equal((await intro()).state, 'refunded')
  assert.equal(fakeMail.state.sent.filter((m) => m.to === 'f@example.com').length, 1)
  // Weeks later the bank refuses it.
  fake.settleRefund((await intro()).payment_id, 'failed')
  await switchedOff(() => sweepIntros(later(NOW, 2)))
  assert.equal(toOwner().at(-1)!.subject, 'Something needs you on EarnKit')
  assert.deepEqual(ran(await switchedOff(() => sweepIntros(later(NOW, 60)))), MONEY, 'open until it is solved')
})
test('switched off, a payment of the wrong amount goes back, and that is looked at again for 30 days', db, async () => {
  await fresh('yes')
  await startPayment(code, FOUNDER, NOW)
  fake.pay([...fake.state.pages.keys()][0], { amount: 100 })
  await switchedOff(() => sweepIntros(NOW))
  const [b] = await sql`select payment_id, done_at from intro_returns`
  assert.ok(b.done_at)
  // The yes ended, so this return is all there is.
  await sql`update intros set state = 'expired', checkout_id = null, ended_at = ${NOW}`
  assert.deepEqual(ran(await switchedOff(() => sweepIntros(later(NOW, 29)))), MONEY)
  assert.equal(await switchedOff(() => sweepIntros(later(NOW, 31))), null)
})
test('who asks to be on the home page goes with the matches, once for each look, and only while intros are on', db, async () => {
  await sql`update intro_people set shown = true where id = ${f}`
  await switchedOff(async () => assert.equal(await queueOwnerNews(NOW), 0))
  assert.equal(await queueOwnerNews(NOW), 1)
  await mail(NOW)
  assert.equal(toOwner()[0].subject, 'Someone would like to be on the home page')
  assert.match(toOwner()[0].text, /Founder Name \(site\d+\.example\) would like to be on the home page\./)
  assert.equal(await queueOwnerNews(later(NOW, 2)), 0)
  await sql`update intro_people set name = 'Other Name' where id = ${f}`
  await seedIntro(f, await seedPerson({ kind: 'shops' }), 'found', NOW)
  assert.equal(await queueOwnerNews(later(NOW, 2)), 1)
  await mail(later(NOW, 2))
  assert.equal(subjects().at(-1), '2 things wait for your yes')
})
test('the intros get what the bookings leave of the time', db, async (t) => {
  process.env.KIT_CRON_SECRET = 'secret'
  const request = new Request('http://localhost/api/sweep', { method: 'POST', headers: { authorization: 'Bearer secret' } })
  let first = true
  // The first look at the clock is the route's, before the bookings: they took 4 minutes.
  t.mock.method(performance, 'now', () => { const at = first ? 0 : 240_000; first = false; return at })
  const { intros } = await (await POST(request)).json()
  assert.equal(intros.payments, 'no time')
  assert.equal(typeof intros.owner, 'object')
})

test('a refund nobody answered about goes out after three days, also while intros are off, and the owner hears only of what waits for them', db, async () => {
  for (const off of [false, true]) {
    await resetKitForTests()
    await fresh('introduced')
    await sql`insert into intro_emails (dedupe_key, kind, intro_id, sent_at) select k || ':' || code, k, id, ${NOW} from intros, unnest(array['meet', 'did_you_too']) k`
    await sql`update intros set state = 'refund_asked', refund_why = 'not_met', refund_by = 'person', person_asked_at = ${NOW}, refund_asked_at = ${NOW}`
    const go = (at: Date) => (off ? switchedOff(() => sweepIntros(at)) : sweepIntros(at))
    await go(later(NOW, 2))
    assert.equal((await intro()).state, 'refund_asked')
    assert.deepEqual(subjects(), [], 'nothing for the owner to do')
    assert.equal((await go(later(NOW, 3)))!.answers, 1)
    assert.ok(['refunding', 'refunded'].includes((await intro()).state))
  }
})
test('the owner reads what the person said about a refund', db, async () => {
  await fresh('found')
  await sql`delete from intros`
  const c = await seedIntro(f, p, 'refund_asked', NOW, { why: 'not_met', by: 'person' })
  await sql`update intros set refund_by = 'owner', person_says = 'met' where code = ${c}`
  await queueOwnerNews(NOW)
  await mail(NOW)
  assert.match(toOwner()[0].text, /Founder Name asked for their money back: they didn’t meet\. Person Name says they met\. Intro/)
})
test('without KIT_OWNER_EMAIL the owner’s news goes to their own confirmed address, else to that of their profile, else nowhere', db, async (t) => {
  delete process.env.KIT_OWNER_EMAIL
  const log = t.mock.method(console, 'error', () => {})
  await fresh('found')
  delete process.env.KIT_OWNER_EMAIL
  assert.equal(await queueOwnerNews(NOW), 0)
  await sql`insert into creators (x_user_id, handle, handle_lc, name, x_followers, x_verified, email) values (${OWNER}, 'own', 'own', 'Own', 1, false, 'profile@example.com')`
  const own = await seedPerson({ x: OWNER, email: 'waits@example.com', confirmed: false })
  assert.equal(await queueOwnerNews(NOW), 1)
  await mail(NOW)
  const to = () => fakeMail.state.sent.map((m) => m.to)
  assert.deepEqual(to(), ['profile@example.com'], 'one they have not confirmed is not used')
  await sql`update intro_people set email = 'row@example.com', pending_email = null where id = ${own}`
  await seedIntro(await seedPerson(), await seedPerson(), 'found', NOW)
  assert.equal(await queueOwnerNews(later(NOW, 1)), 1)
  await mail(later(NOW, 1))
  assert.deepEqual(to(), ['profile@example.com', 'row@example.com'])
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map((c) => c.arguments)), /@example/)
})

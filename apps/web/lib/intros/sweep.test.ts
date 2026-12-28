import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { MailError } from '../notify/send'
import { POST } from '../../app/api/sweep/route'
import type { Asker } from './base'
import { fakeMail } from './fake-mail'
import { fake, noAnswer } from './fake-stripe'
import { ask, introduce, settleByHand } from './intro'
import { sendDue } from './mail'
import { queueOwnerNews } from './owner-mail'
import { BALANCE_DAYS, checkRefunds, confirmPayment, startPayment } from './pay'
import { queueByTime, sweepIntros } from './sweep'
import { dueEmails, later, OWNER, seedIntro, seedNeeder, seedPerson, stop } from './test-people'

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
  assert.match(toOwner()[0].text, /Founder Name would meet Person Name\. Intro \w{10}\./)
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
  await seedIntro(await seedPerson(), await seedPerson(), 'found', NOW, { byHand: true })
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
  assert.deepEqual(await ask(code, { xUserId: OWNER }, NOW), { error: 'This no longer fits, or one of them stopped our emails. We dropped it.' })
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
  assert.match(toOwner()[0].text, /the refund didn’t arrive\./)
  await sweepIntros(later(day, 0, 3600_000))
  assert.equal(fake.state.calls.filter((c) => c === 'refund').length, 1, 'no second refund by itself')
  assert.deepEqual(await settleByHand({ code }, { xUserId: OWNER }, day), { state: 'refunded' })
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
    assert.equal((r.emails as { sent: number }).sent, 1)
    assert.equal(typeof r.owner, 'object')
  } finally {
    await sql`alter table intro_people rename column gone to created_at`
  }
})
test('when the time is used up the rest waits for the next hour', db, async () => {
  await introduced()
  const r = (await sweepIntros(NOW, 0))!
  assert.ok(Object.values(r).every((x) => x === 'no time'))
  assert.equal(subjects().length, 0)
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
  assert.match(toOwner()[0].text, /has waited 3 days for money in our Stripe balance/)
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
  const on = await (await post('secret')).json()
  assert.ok(typeof on.settled === 'number' && typeof on.intros.emails === 'object')
})

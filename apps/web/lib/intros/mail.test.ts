import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { MailError, resendSender, type OutgoingEmail } from '../notify/send'
import { GET, POST } from '../../app/intro/off/route'
import { introsOn, queue, queueReturned, type Asker, type IntroEmailKind, type Tx } from './base'
import { fakeMail, fakeMailOn } from './fake-mail'
import { fake } from './fake-stripe'
import { FOUNDER_EMAILS_OFF, introduce, markRefunded, markRefundSent, sayYes } from './intro'
import { readLink, signLink } from './links'
import { introFrom, replyTo, sendAgain, sendDue, sendNow } from './mail'
import { queueOwnerNews } from './owner-mail'
import { confirmPerson, savePerson, forgetIntroLimitsForTests } from './people'
import { lookAndAsk, approveNow, whileHeld, later, linkTo, OWNER, seedIntro, seedNeeder, seedPerson, stop } from './test-people'
import { FIELDS, type Field } from '../intro-terms'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
const MIN = 60_000
process.env.KIT_OWNER_X_IDS = OWNER
process.env.KIT_FAKE_STRIPE = '1'
process.env.KIT_FAKE_MAIL = '1'
const FOUNDER: Asker = { xUserId: 'x-f' }
const PERSON: Asker = { xUserId: 'x-p' }

let f = 0
let p = 0
let code = ''
const quiet = console.error
beforeEach(async () => {
  if (db.skip) return
  await migrate()
  await fresh()
})
async function fresh(state = 'asked', o: { need?: Field | null; byHand?: boolean; why?: string; by?: 'person' | 'owner' } = {}) {
  await resetKitForTests()
  fake.reset()
  fakeMail.reset()
  fake.state.now = () => NOW
  forgetIntroLimitsForTests()
  console.error = () => {}
  f = await seedPerson({ x: 'x-f', name: 'Founder Name', email: 'f@example.com', site: 'https://www.build.example' })
  p = await seedNeeder({ x: 'x-p', name: 'Person Name', email: 'p@example.com', site: 'https://person.example/about' })
  code = await seedIntro(f, p, state, NOW, o)
}
after(async () => {
  console.error = quiet
  if (!db.skip) await resetKitForTests()
  await sql.end()
})
const due = async (kind: IntroEmailKind, at = NOW) => {
  const [i] = await sql`select id from intros where code = ${code}`
  await queue(sql as unknown as Tx, kind, [{ id: Number(i.id), code }], at)
}
const returned = async (o: { refund?: string | null; why?: string } = {}) => {
  await sql`insert into intro_returns (payment_id, intro_id, why, cents, refund_id, owner_why, owner_since) select 'pi_back', id, 'second', 500, ${o.refund === undefined ? 're_back' : o.refund}, ${o.why ?? null}, ${o.why ? NOW : null} from intros`
  await sql`insert into intro_emails (dedupe_key, kind, intro_id, created_at) select 'returned:pi_back', 'returned', id, ${NOW} from intros`
}
const run = (at = NOW) => sendDue({ now: () => at })
const sent = () => fakeMail.state.sent
const only = (): OutgoingEmail => { assert.equal(sent().length, 1); return sent()[0] }
const mailRow = async () => (await sql`select * from intro_emails`)[0]
const fails = (status: number, codeWord: string | null = null, when: 'before' | 'after' = 'before') => { fakeMail.state.on = (w) => { if (w === when) throw new MailError(status, codeWord) } }
const works = () => { fakeMail.state.on = () => {} }
const tokens = (m: OutgoingEmail) => [...new Set([...`${m.html} ${m.text}`.matchAll(/[?&]l=([\w.-]+)/g)].map((x) => x[1]))]

// ---- once, whatever happens ----

test('any number of runs at once send an email once', db, async () => {
  await due('ask')
  fakeMail.state.on = () => new Promise((r) => setTimeout(r, 30))
  fakeMail.state.keys.set = () => fakeMail.state.keys // the service forgets every key: only our own claim holds
  const runs = await Promise.all([1, 2, 3, 4, 5].map(() => run()))
  assert.equal(sent().length, 1)
  assert.equal(runs.reduce((n, r) => n + r.sent, 0), 1)
  await run(later(NOW, 1))
  assert.equal(sent().length, 1)
})
test('from a person when KIT_MAIL_NAME says so, never with a name that could break a header', () => {
  const of = (KIT_MAIL_NAME?: string) => introFrom({ KIT_MAIL_NAME })
  assert.equal(of('Ana at EarnKit'), 'Ana at EarnKit <intros@earnkit.com>')
  for (const bad of [undefined, '', '  ', 'A <x@evil.example>', 'A\r\nBcc: x', 'a, b', '"A"', 'x'.repeat(61)]) assert.equal(of(bad), 'EarnKit <intros@earnkit.com>', bad)
  assert.deepEqual([replyTo({ KIT_REPLY_TO: ' ana@example.com ' }), replyTo({}), replyTo({ KIT_REPLY_TO: 'a@b.co, c@d.co' })], [{ replyTo: ['ana@example.com'] }, {}, {}])
})
test('a plain answer reaches KIT_REPLY_TO; one to the introduction still reaches both people', db, async () => {
  Object.assign(process.env, { KIT_REPLY_TO: 'ana@example.com', KIT_MAIL_NAME: 'Ana at EarnKit' })
  try {
    for (const [kind, state] of [['ask', 'asked'], ['meet', 'introduced']] as const) {
      await fresh(state)
      await due(kind)
      await run()
      assert.equal(only().from, 'Ana at EarnKit <intros@earnkit.com>')
      assert.deepEqual(only().replyTo, kind === 'ask' ? ['ana@example.com'] : ['f@example.com', 'p@example.com'])
    }
  } finally { delete process.env.KIT_REPLY_TO; delete process.env.KIT_MAIL_NAME }
})
test('a row another run holds is left to it', db, async () => {
  await due('ask')
  await sql.begin(async (tx) => {
    await tx`select 1 from intro_emails for update`
    assert.equal((await run()).sent, 0)
  })
  assert.equal((await run()).sent, 1)
})
test('cut off after sending: the next try sends the same words with the same key, so it goes once', db, async () => {
  await due('ask')
  const seen: OutgoingEmail[] = []
  fakeMail.state.on = (w, m) => { if (w === 'before') seen.push(m); else if (seen.length === 1) throw new MailError(0) }
  assert.equal((await run()).failed, 1)
  assert.equal((await run()).failed, 0, 'not before its time')
  assert.equal((await run(later(NOW, 0, 5 * MIN))).sent, 1)
  assert.equal(seen.length, 2)
  assert.deepEqual(seen[0], seen[1])
  assert.equal(only().idempotencyKey, `intro-ask:${code}`)
})
test('a process that died while sending: the row is free again after five minutes', db, async () => {
  await due('ask')
  fakeMail.state.on = () => { throw new Error('stands in for the process dying') }
  await run()
  await sql`update intro_emails set error = null, next_at = ${later(NOW, 0, 5 * MIN)}, tries = 1`
  works()
  assert.equal((await run(later(NOW, 0, 4 * MIN))).sent, 0)
  assert.equal((await run(later(NOW, 0, 5 * MIN))).sent, 1)
})
test('a name changed after a try that did go out: refused as other words, and counted as sent', db, async () => {
  await fresh('introduced')
  await due('meet')
  fails(0, null, 'after')
  await run()
  works()
  await sql`update intro_people set name = 'Another Name' where id = ${f}`
  assert.equal((await run(later(NOW, 0, 5 * MIN))).sent, 1)
  assert.equal(sent().length, 1)
  assert.ok((await mailRow()).sent_at)
})
test('a day after a try that may have gone out it is never sent again, and given up', db, async () => {
  await due('ask')
  fails(0, null, 'after')
  await run()
  works()
  fakeMail.forget()
  assert.equal((await run(later(NOW, 0, 23 * 60 * MIN))).gaveUp, 1)
  assert.equal(sent().length, 1)
  const r = await mailRow()
  assert.ok(r.gave_up_at && !r.sent_at)
  assert.equal((await run(later(NOW, 2))).sent, 0)
})
test('one that was refused for sure is tried for longer than a day', db, async () => {
  await due('ask')
  let at = NOW
  fails(429, 'daily_quota_exceeded')
  for (let i = 0; i < 9; i++) {
    assert.equal((await run(at)).failed, 1, `try ${i + 1}`)
    at = (await mailRow()).next_at
  }
  assert.ok(at.getTime() - NOW.getTime() > 24 * 60 * MIN)
  works()
  assert.equal((await run(at)).sent, 1)
})
test('the waits grow, and then it is given up', db, async () => {
  await due('ask')
  fails(429)
  const gaps: number[] = []
  let at = NOW
  for (;;) {
    const c = await run(at)
    if (c.gaveUp) break
    const next: Date = (await mailRow()).next_at
    gaps.push((next.getTime() - at.getTime()) / MIN)
    at = next
  }
  assert.deepEqual(gaps, [2_000 / MIN, 10_000 / MIN, 5, 30, 60, 120, 240, 480, 720])
  assert.equal((await mailRow()).error, 'failed: 429')
})
test('words or an address the service refuses are given up at once', db, async () => {
  await due('ask')
  fails(422, 'validation_error')
  assert.equal((await run()).gaveUp, 1)
  assert.equal((await mailRow()).error, 'failed: 422 validation_error')
})
test('a 400 is trouble with the service: tried again, and three of them stop a run', db, async () => {
  for (let i = 0; i < 5; i++) { code = await seedIntro(f, await seedNeeder(), 'asked', NOW); await due('ask') }
  fails(400, 'validation_error')
  assert.deepEqual({ ...(await run()) }, { off: false, sent: 0, closed: 0, failed: 3, gaveUp: 0 })
  works()
  assert.equal((await run(later(NOW, 0, MIN))).sent, 5)
})
test('what may have gone out is remembered as that, and what was refused is not', db, async () => {
  for (const [status, maybe] of [[0, true], [408, true], [409, true], [500, true], [503, true], [400, false], [401, false], [403, false], [429, false]] as const) {
    await fresh()
    await due('ask')
    fails(status)
    await run()
    assert.equal((await mailRow()).maybe_at !== null, maybe, String(status))
  }
})
test('a row that was only claimed, never handed to the service, did not go out', db, async () => {
  await fresh('introduced')
  await due('meet')
  await stop('f@example.com')
  await whileHeld((tx) => tx`select 1 from intros for update`, () => run(), async (tx) => { await tx`select pg_sleep(5.2)` })
  assert.equal((await mailRow()).maybe_at, null)
  await run(later(NOW, 0, 5 * MIN))
  assert.equal((await sql`select state from intros`)[0].state, 'paid', 'so the founder may press it again')
})
test('another run took the row over while this one was slow: this one sends nothing', db, async () => {
  await due('ask')
  // The row is read, then held here for longer than the lease: the other run has it, and has tried.
  const slow = whileHeld((tx) => tx`lock table intros in access exclusive mode`, () => run(), async () => { await sql`update intro_emails set tries = tries + 1` })
  assert.equal((await slow).sent, 0)
  assert.equal(sent().length, 0)
})
test('three failures of our own in a row stop a run, and a row that always fails is given up', db, async () => {
  await sql`create function kit.boom() returns trigger as $$ begin raise exception 'x'; end $$ language plpgsql`
  await sql`create trigger boom before update of state on kit.intros for each row execute function kit.boom()`
  try {
    for (let i = 0; i < 4; i++) { code = await seedIntro(f, await seedPerson(), 'introduced', NOW); await due('meet') }
    await stop('f@example.com')
    assert.equal((await run()).failed, 3)
    assert.equal((await sql`select 1 from intro_emails where tries > 0`).length, 3)
    await sql`update intro_emails set tries = 20`
    assert.equal((await run(later(NOW, 1))).gaveUp, 4)
  } finally {
    await sql`drop trigger boom on kit.intros`
    await sql`drop function kit.boom()`
  }
})
test('an address that is not one plain address is never sent to', db, async () => {
  await due('ask')
  await sql`update intro_people set email = 'a@example.com, b@example.com' where id = ${p}`
  assert.equal((await run()).gaveUp, 1)
  assert.equal(sent().length, 0)
})
test('when the service is down a run stops after three', db, async () => {
  for (let i = 0; i < 5; i++) {
    code = await seedIntro(f, await seedNeeder(), 'asked', NOW)
    await due('ask')
  }
  let calls = 0
  fakeMail.state.on = () => { calls++; throw new MailError(0) }
  assert.equal((await run()).failed, 3)
  assert.equal(calls, 3)
})
test('the owner can have one that was given up tried again', db, async () => {
  await due('ask')
  fails(422)
  await run()
  works()
  const key = `ask:${code}`
  assert.ok('error' in (await sendAgain(key, FOUNDER, NOW)))
  assert.deepEqual(await sendAgain(key, { xUserId: OWNER }, NOW), { ok: true })
  assert.equal((await run()).sent, 1)
  assert.ok('error' in (await sendAgain(key, { xUserId: OWNER }, NOW)), 'it was sent')
})
test('a code is not sent again: by then it no longer works', db, async () => {
  await sql`insert into intro_emails (dedupe_key, kind, person_id, address, nonce, gave_up_at) select 'confirm:x', 'confirm', id, ${'a'.repeat(22)}, 'nonce', ${NOW} from intro_people limit 1`
  assert.ok('error' in (await sendAgain('confirm:x', { xUserId: OWNER }, NOW)))
})
test('intros off: only the news about money that goes back', db, async () => {
  process.env.KIT_INTROS = '0'
  try {
    for (const kind of ['ask', 'yes', 'meet', 'remind_1', 'remind_5', 'did_you_meet', 'did_you_too'] as const) {
      await due(kind)
      assert.deepEqual(await run(), { off: false, sent: 0, closed: 0, failed: 0, gaveUp: 0 }, kind)
    }
    await fresh('refunded')
    await due('refund')
    assert.equal((await run()).sent, 1)
  } finally { delete process.env.KIT_INTROS }
})
test('no key: nothing is sent and nothing is touched', db, async () => {
  await due('ask')
  delete process.env.KIT_FAKE_MAIL
  assert.equal((await run()).off, true, 'KIT_FAKE_ESCROW is on, so no real email either')
  process.env.KIT_FAKE_MAIL = '1'
  assert.equal((await mailRow()).tries, 0)
  assert.equal((await run()).sent, 1)
})
test('the switch is off in production until it is set, and the fake never works there', () => {
  assert.equal(introsOn({ NODE_ENV: 'production' }), false)
  assert.equal(introsOn({ NODE_ENV: 'production', KIT_INTROS: 'yes' }), false)
  assert.equal(introsOn({ NODE_ENV: 'production', KIT_INTROS: '1' }), true)
  assert.equal(introsOn({}), true)
  const env = process.env as Record<string, string | undefined>
  const before = env.NODE_ENV
  env.NODE_ENV = 'production'
  try { assert.equal(fakeMailOn(), false) } finally { if (before === undefined) delete env.NODE_ENV; else env.NODE_ENV = before }
})

test('the question says what the founder makes in their own words, as the owner approved them', db, async () => {
  for (const need of ['security', null] as const) {
    await fresh('asked', { need, byHand: true })
    await sql`update intro_people set makes = 'fire doors for hotels', makes_draft = 'not this' where id = ${f}`
    await approveNow(f)
    await due('ask')
    await run()
    const said = need ? 'You said you need a security tool. Founder Name makes fire doors for hotels.' : 'Founder Name makes fire doors for hotels. Have a look, and see if you’d like to meet.'
    assert.ok(only().text.includes(said), only().text)
    assert.doesNotMatch(only().html, /not this/)
  }
})

// ---- its moment has passed ----

const MOMENTS: [IntroEmailKind, string[], string[]][] = [
  ['ask', ['asked'], ['yes', 'no', 'expired', 'dropped']],
  ['yes', ['yes'], ['paid', 'passed', 'expired', 'dropped']],
  ['meet', ['introduced'], ['paid', 'met', 'refund_asked', 'refunding', 'refunded']],
  ['remind_1', ['paid'], ['introduced', 'met', 'refunding']],
  ['remind_5', ['paid'], ['introduced', 'met', 'refunding']],
  ['did_you_meet', ['introduced'], ['met', 'refund_asked', 'refunding', 'refunded']],
  ['refund', ['refunded'], ['paid', 'introduced', 'refunding']],
]
for (const [kind, on, over] of MOMENTS) {
  test(`${kind}: sent while ${on}, closed unsent after`, db, async () => {
    for (const state of [...on, ...over]) {
      await fresh(state)
      await due(kind)
      const c = await run()
      assert.deepEqual([c.sent, c.closed, sent().length], on.includes(state) ? [1, 0, 1] : [0, 1, 0], state)
      assert.equal(!!(await mailRow()).closed_at, !on.includes(state))
    }
  })
}
test('did_you_too: asks the person for three days, without a word about money, and only while their answer counts', db, async () => {
  await fresh('refund_asked', ASKED)
  await due('did_you_too')
  await run()
  const m = only()
  assert.deepEqual([m.to, m.subject], ['p@example.com', 'Did you and Founder Name meet?'])
  assert.doesNotMatch(m.text.replace(/http\S+/g, ''), /\$|money|refund|card|back/i)
  assert.match(m.html, /say=met/)
  assert.match(m.html, /say=not_met/)
  const over: [string, object, number][] = [['introduced', {}, 0], ['refund_asked', { why: 'not_met', by: 'owner' }, 0], ['refunding', {}, 0], ['refunded', {}, 0], ['refund_asked', ASKED, 3]]
  for (const [state, o, days] of over) {
    await fresh(state, o)
    await due('did_you_too')
    assert.deepEqual([(await run(later(NOW, days))).closed, sent().length], [1, 0], state)
  }
})
test('did_you_too: when the person stopped first, nobody can ask, so the owner decides; not when it may have reached them', db, async () => {
  for (const reached of [false, true]) {
    await fresh('refund_asked', ASKED)
    await due('did_you_too')
    if (reached) await sql`update intro_emails set maybe_at = ${NOW}`
    await stop('p@example.com')
    assert.equal((await run()).closed, 1)
    const [i] = await sql`select refund_by, person_asked_at from intros`
    assert.deepEqual([i.refund_by, i.person_asked_at], reached ? ['person', NOW] : ['owner', null])
  }
})
test('a question or a yes whose time is over, though the sweep has not ended it: closed', db, async () => {
  for (const [state, kind] of [['asked', 'ask'], ['yes', 'yes']] as const) {
    await fresh(state)
    await due(kind)
    assert.equal((await run(later(NOW, 7))).closed, 1)
    assert.equal(sent().length, 0)
  }
})
test('a refund that failed after all is not "on its way"', db, async () => {
  await fresh('refunded')
  await due('refund')
  await sql`update intros set state = 'refunding', owner_why = 'failed', owner_since = ${NOW}`
  assert.equal((await run()).closed, 1)
  await fresh('yes')
  await returned({ why: 'failed' })
  assert.equal((await run()).closed, 1)
  assert.equal(sent().length, 0)
})

// ---- the code ----

const FORM = { kind: 'developers' as const, meets: ['founders' as const], builds: 'devtools' as const, needs: [], site: 'new.example', email: 'new@example.com', name: 'New Name' }
test('the code: in the subject, in one piece, and it works', db, async () => {
  const s = await savePerson(FORM, { ip: '1' }, NOW)
  assert.ok('waiting' in s)
  assert.equal((await run()).sent, 1)
  const m = only()
  const digits = /^(\d{6}) is your EarnKit code$/.exec(m.subject)![1]
  assert.equal(m.to, 'new@example.com')
  assert.match(m.html, new RegExp(`>${digits}</span>`))
  assert.match(m.text, new RegExp(`\\n${digits}\\n`))
  assert.match(m.text, /If this wasn’t you, you can ignore it\./)
  assert.ok('ok' in (await confirmPerson({ link: readLink(s.waiting, NOW) }, digits, NOW)))
})
test('a replaced code, an old one, and one to an address that stopped since are closed unsent', db, async () => {
  await savePerson(FORM, { ip: '1' }, NOW)
  await savePerson(FORM, { ip: '1' }, later(NOW, 0, MIN))
  await sql`delete from intro_people where pending_email is not null and id < (select max(id) from intro_people)`
  assert.equal((await run(later(NOW, 0, MIN))).sent, 1)
  await savePerson({ ...FORM, email: 'old@example.com' }, { ip: '1' }, NOW)
  assert.deepEqual({ ...(await run(later(NOW, 0, 30 * MIN))) }, { off: false, sent: 0, closed: 1, failed: 0, gaveUp: 0 })
  await savePerson({ ...FORM, email: 'stops@example.com' }, { ip: '1' }, NOW)
  await stop('stops@example.com')
  await sql`update intro_addresses set stopped_at = ${later(NOW, 0, 1)} where stopped_at is not null`
  assert.equal((await run()).closed, 1)
  assert.equal(sent().length, 1)
})
test('a code goes before everything else', db, async () => {
  await due('ask', later(NOW, -1))
  await savePerson(FORM, { ip: '1' }, NOW)
  await run()
  assert.match(sent()[0].subject, /code/)
  assert.equal(sent().length, 2)
})
test('a code in its last 10 minutes is not sent, and a late one says how long it still works', db, async () => {
  for (const [at, minutes] of [[0, 30], [5, 20], [12, 15], [19, 10]]) {
    await fresh()
    await savePerson(FORM, { ip: '1' }, NOW)
    await run(later(NOW, 0, at * MIN))
    assert.match(only().text, new RegExp(`It works for ${minutes} minutes\\.`))
  }
  await fresh()
  await savePerson(FORM, { ip: '1' }, NOW)
  assert.equal((await run(later(NOW, 0, 20 * MIN))).closed, 1)
})
test('sendNow tries every other email again too', db, async () => {
  await due('ask')
  let tries = 0
  fakeMail.state.on = (w) => { if (w === 'before' && ++tries < 3) throw new MailError(503) }
  let at = NOW.getTime()
  await sendNow({ now: () => new Date((at += 6_000)), pauses: [1, 1] })
  assert.equal(sent().length, 1)
})
test('sendNow tries a code again within seconds, and never throws', db, async () => {
  await savePerson(FORM, { ip: '1' }, NOW)
  let tries = 0
  fakeMail.state.on = (w) => { if (w === 'before' && ++tries < 3) throw new MailError(500) }
  let at = NOW.getTime()
  await sendNow({ now: () => new Date((at += 6_000)), pauses: [1, 1] })
  assert.equal(only().to, 'new@example.com')
  await sendNow({ now: () => { throw new Error('anything') } })
})
test('a code that never got out is given up, not just closed: the owner should know', db, async () => {
  await savePerson(FORM, { ip: '1' }, NOW)
  fails(403)
  await run()
  assert.equal((await run(later(NOW, 1))).gaveUp, 1)
})

// ---- both, in one email ----

test('the introduction: one email to both, an answer reaches both, and it opens nothing', db, async () => {
  await fresh('introduced')
  await sql`update intros set booking_link = 'https://cal.com/founder/intro'`
  await due('meet')
  assert.equal((await run()).sent, 1)
  const m = only()
  assert.deepEqual(m.to, ['f@example.com', 'p@example.com'])
  assert.deepEqual(m.replyTo, ['f@example.com', 'p@example.com'])
  assert.deepEqual(m.headers, {})
  assert.deepEqual(tokens(m), [])
  const links = [...m.html.matchAll(/(?:href|src)="([^"]+)"/g)].map((x) => x[1]).filter((u) => !u.endsWith('/email-banner.jpg') && !u.startsWith('https://img.example/'))
  assert.deepEqual(links, ['https://cal.com/founder/intro'])
  assert.doesNotMatch(`${m.html}${m.text}`, new RegExp(`${code}|Stop these|\\$|paid`, 'i'))
})
test('the person stopped before it went out: nobody gets it, and the money goes back', db, async () => {
  await fresh('yes')
  const { startPayment, confirmPayment } = await import('./pay')
  await startPayment(code, FOUNDER, NOW)
  fake.pay([...fake.state.pages.keys()][0])
  await confirmPayment(code, FOUNDER, NOW)
  assert.deepEqual(await introduce(code, FOUNDER, null, NOW), { state: 'introduced' })
  await stop('p@example.com')
  assert.equal((await run()).closed, 1)
  const [i] = await sql`select state, refund_why from intros`
  assert.deepEqual({ ...i }, { state: 'refunded', refund_why: 'stopped' })
  assert.equal(only().subject, 'Your $400 is on its way back')
  assert.equal(only().to, 'f@example.com')
})
test('the founder stopped before it went out: nobody gets it, and they can press it again once their emails are on', db, async () => {
  await fresh('introduced')
  await due('meet')
  await stop('f@example.com')
  assert.equal((await run()).sent, 0)
  const state = async () => (await sql`select state from intros`)[0].state
  assert.equal(await state(), 'paid')
  assert.deepEqual(await introduce(code, FOUNDER, null, NOW), { error: FOUNDER_EMAILS_OFF })
  await sql`update intro_addresses set stopped_at = null`
  assert.deepEqual(await introduce(code, FOUNDER, null, NOW), { state: 'introduced' })
  assert.equal((await run()).sent, 1)
  assert.equal(only().subject, 'Founder Name, meet Person Name')
})
test('the founder stopped, but the introduction may have gone out: given up, never undone', db, async () => {
  await fresh('introduced')
  await due('meet')
  fails(0, null, 'after')
  await run()
  await stop('f@example.com')
  assert.equal((await run(later(NOW, 0, 5 * MIN))).gaveUp, 1)
  assert.equal((await sql`select state from intros`)[0].state, 'introduced')
})
test('the row is busy just then: tried again, neither given up nor closed', db, async () => {
  await fresh('introduced')
  await due('meet')
  fails(0)
  await run()
  works()
  await stop('p@example.com')
  await whileHeld((tx) => tx`select 1 from intros for update`, () => run(later(NOW, 0, 5 * MIN)), async (tx) => { await tx`select pg_sleep(5.2)` })
  const r = await mailRow()
  assert.ok(!r.gave_up_at && !r.closed_at && !r.sent_at)
  assert.equal((await run(later(NOW, 0, 10 * MIN))).closed, 1)
})

// ---- who stopped our emails ----

test('a founder who looks different since the yes of the owner: the question waits for the owner again', db, async () => {
  for (const set of [sql`name = 'Free Money'`, sql`site = 'https://other.example'`, sql`photo_url = 'https://img.example/other.jpg'`, sql`handle = 'free_money'`, sql`other = ${sql.json({ builds: 'Free money' })}`]) {
    await fresh()
    await sql`insert into intro_emails (dedupe_key, kind) values ('owner:match:x', 'owner')`
    await sql`update intro_emails set sent_at = ${NOW}`
    await sql`insert into intro_told (what, email) values (${`match:${code}`}, 'owner:match:x')`
    await due('ask')
    await sql`update intro_people set ${set} where id = ${f}`
    await run()
    assert.equal(sent().length, 0)
    const [i] = await sql`select state, asked_at from intros`
    assert.deepEqual([i.state, i.asked_at], ['found', null])
    assert.equal((await sql`select 1 from intro_told`).length, 0, 'the owner hears of it again')
    await sql`update intros set by_hand = true`
    process.env.KIT_OWNER_EMAIL = 'owner@example.com'
    assert.equal(await queueOwnerNews(later(NOW, 2)), 1, 'also of one paired by hand')
    assert.ok('state' in (await lookAndAsk(code, { xUserId: OWNER }, later(NOW, 2))))
    await run(later(NOW, 2))
    assert.equal(sent().filter((m) => m.to !== 'owner@example.com').length, 1)
  }
})
test('news of a refund that is still being tried is not started over', db, async () => {
  await fresh('refunded')
  await due('refund')
  fails(503)
  await run()
  await due('refund')
  assert.equal((await mailRow()).tries, 1)
})
test('changed, sent back, and changed back again: the owner hears of a pair made by hand all the same', db, async () => {
  await due('ask')
  await sql`update intros set by_hand = true`
  await sql`update intro_people set name = 'Other' where id = ${f}`
  await run()
  await sql`update intro_people set name = 'Founder Name' where id = ${f}`
  process.env.KIT_OWNER_EMAIL = 'owner@example.com'
  assert.equal(await queueOwnerNews(NOW), 1)
  assert.ok('state' in (await lookAndAsk(code, { xUserId: OWNER }, NOW)))
  await run()
  assert.equal(sent().filter((m) => m.to !== 'owner@example.com').length, 1, 'approved again')
})
test('the introduction shows the founder as approved, until a change is approved too', db, async () => {
  for (const approve of [false, true]) {
    await fresh('introduced')
    await due('meet')
    await sql`update intro_people set name = 'Free Money', site = 'https://free-money.example', photo_url = 'https://img.example/free-money.jpg' where id = ${f}`
    if (approve) await approveNow(f)
    await run()
    const m = only()
    assert.equal(/free.money/i.test(m.subject + m.html + m.text), approve)
    assert.equal(/Founder Name/.test(m.subject + m.html + m.text), !approve)
  }
})
test('a refund email that may have gone out keeps its time when it is due again, one that did not gets a new one', db, async () => {
  for (const [status, at] of [[503, NOW], [400, later(NOW, 3)]] as const) {
    await fresh('refunded')
    await due('refund')
    fails(status)
    await run()
    works()
    await sql`update intros set state = 'refunding', refunded_at = null, owner_why = 'failed', owner_since = ${NOW}`
    assert.equal((await run(later(NOW, 1))).closed, 1)
    await sql.begin(async (tx) => { await queue(tx as unknown as Tx, 'refund', [{ id: Number((await tx`select id from intros`)[0].id), code }], later(NOW, 3)) })
    assert.deepEqual((await mailRow()).created_at, at, String(status))
  }
})
test('it may have gone out as it was approved: not again with something else, and the owner looks', db, async () => {
  await due('ask')
  fails(503)
  await run()
  works()
  await sql`update intro_people set name = 'Free Money' where id = ${f}`
  assert.equal((await run(later(NOW, 1))).gaveUp, 1)
  assert.equal(sent().length, 0)
})

test('no more news of a refund that is refused, failed, disputed or was settled by hand; when it arrives after all, it is due again', db, async () => {
  for (const [why, byHand] of [['refused', false], ['failed', false], ['disputed', false], ['failed', true]] as const) {
    const stuck = byHand ? sql`by_hand_why = ${why}, by_hand_at = ${NOW}` : sql`owner_why = ${why}, owner_since = ${NOW}`
    await fresh('refunding')
    await markRefundSent(code, 're_1', NOW)
    await sql`update intros set ${stuck}`
    assert.equal((await run()).closed, 1, `refund ${why}`)
    await sql`update intros set by_hand_why = null, by_hand_at = null, owner_why = null, owner_since = null`
    await markRefunded(code, 're_2', later(NOW, 3))
    assert.equal((await run(later(NOW, 3))).sent, 1, `refund after ${why}`)
    await fresh('yes')
    await returned()
    await sql`update intro_returns set ${stuck}`
    assert.equal((await run()).closed, 1, `returned ${why}`)
    await sql`update intro_returns set by_hand_why = null, by_hand_at = null, owner_why = null, owner_since = null`
    const again = async () => queueReturned(sql as unknown as Tx, Number((await sql`select id from intros`)[0].id), 'pi_back', later(NOW, 3))
    await again()
    assert.equal((await run(later(NOW, 3))).sent, 1, `returned after ${why}`)
    await again()
    assert.equal((await run(later(NOW, 4))).sent, 0, 'never twice')
  }
})
test('a returned payment is no news before Stripe took the refund', db, async () => {
  await fresh('yes')
  await returned({ refund: null })
  assert.equal((await run()).sent, 0)
})
test('only news of a refund is ever due again', db, async () => {
  await fresh('no')
  await due('ask')
  await run()
  await due('ask')
  assert.equal((await run()).closed, 0)
})

const ASKED = { why: 'not_met', by: 'person' } as const
const EVERY: [IntroEmailKind | 'returned', string, 'f' | 'p'][] = [
  ['ask', 'asked', 'p'], ['yes', 'yes', 'f'], ['remind_1', 'paid', 'f'], ['remind_5', 'paid', 'f'], ['did_you_meet', 'introduced', 'f'], ['did_you_too', 'refund_asked', 'p'], ['refund', 'refunded', 'f'], ['returned', 'yes', 'f'],
]
const make = async (kind: IntroEmailKind | 'returned', state: string, o: Parameters<typeof fresh>[1] = {}) => {
  await fresh(state, kind === 'did_you_too' ? { ...o, ...ASKED } : o)
  await (kind === 'returned' ? returned() : due(kind))
}
test('someone who stopped our emails hears only about their own money', db, async () => {
  for (const [kind, state, who] of EVERY) {
    await make(kind, state)
    await stop(`${who}@example.com`)
    await run()
    assert.equal(sent().length, kind === 'refund' || kind === 'returned' ? 1 : 0, kind)
  }
})
test('a yes to a founder about someone who stopped since is not sent, nor a question for a founder who stopped', db, async () => {
  for (const [kind, state, who] of [['yes', 'yes', 'p'], ['ask', 'asked', 'f']] as const) {
    await make(kind, state)
    await stop(`${who}@example.com`)
    assert.equal((await run()).closed, 1, kind)
  }
})
test('paid, and the person stopped: the reminder offers the money, not the introduction, also to a founder who stopped', db, async () => {
  await make('remind_1', 'paid')
  await stop('p@example.com')
  await stop('f@example.com')
  await run()
  assert.equal(only().subject, 'You can have your $400 back')
  assert.doesNotMatch(only().text, /introduce you both|said yes/)
})
test('every email to one person has a link that stops them, in the footer and for the mail program', db, async (t) => {
  process.env.KIT_NOW_OFFSET_MS = String(NOW.getTime() - Date.now())
  t.after(() => delete process.env.KIT_NOW_OFFSET_MS)
  const check = async (what: string, id: number | null, address: string) => {
    const m = only()
    const url = /^<(.+)>$/.exec(m.headers['List-Unsubscribe'])![1]
    assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click', what)
    assert.ok(m.html.includes(`href="${url}"`) && m.text.includes(`Stop these emails: ${url}`), what)
    // Now, and for ever.
    const get = await GET(new Request(url))
    assert.equal(get.status, 200)
    const stopped = async () => (await sql`select 1 from intro_addresses where stopped_at is not null`).length
    assert.equal(await stopped(), 0, 'opening it does nothing')
    assert.ok((await get.text()).includes('<form method="post" action="/intro/off?l='))
    const r = await POST(new Request(url, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } }))
    assert.equal(r.status, 200)
    assert.equal(await stopped(), 1, what)
    const link = readLink(new URL(url).searchParams.get('l'))!
    assert.equal(link.kind, 'off')
    if (id) assert.equal(link.personId, id)
    assert.equal(m.to, address)
  }
  for (const [kind, state, who] of EVERY) {
    await make(kind, state)
    await run()
    await check(kind, who === 'f' ? f : p, `${who}@example.com`)
  }
  await fresh()
  await savePerson(FORM, { ip: '1' }, NOW)
  await run()
  await check('confirm', null, 'new@example.com')
})
test('the stop page takes only a stop link', db, async () => {
  for (const token of ['', 'x', signLink({ kind: 'person', personId: f, email: 'f@example.com' }), signLink({ kind: 'intro', personId: f, email: 'f@example.com', code })]) {
    const url = `http://localhost/intro/off?l=${token}`
    assert.deepEqual([(await GET(new Request(url))).status, (await POST(new Request(url, { method: 'POST' }))).status], [400, 400])
  }
  assert.equal((await sql`select 1 from intro_addresses`).length, 0)
})

// ---- what they say ----

test('each opens the right side, for the one it was sent to', db, async () => {
  for (const [kind, state, who] of EVERY) {
    if (kind === 'refund') continue // its button is the form, which anyone may open
    await make(kind, state)
    await run()
    const opens = tokens(only()).map((t) => readLink(t, NOW)!).filter((l) => l.kind !== 'off')
    assert.deepEqual(opens.map((l) => [l.kind, l.code, l.personId]), [['intro', code, who === 'f' ? f : p]], kind)
  }
  await make('ask', 'asked')
  await run()
  const link = readLink(tokens(only())[0], NOW)
  assert.deepEqual(await sayYes(code, { link }, { team: 'small', timing: 'month' }, NOW), { state: 'yes' })
})
test('before paying the founder never reads who it is', db, async () => {
  for (const kind of ['yes', 'returned'] as const) {
    await make(kind, 'yes')
    await run()
    assert.doesNotMatch(JSON.stringify(only()), /Person Name|p@example|person\.example|handle\d|img\.example/, kind)
  }
})
test('money that came too late, and money we never counted: no name', db, async () => {
  await make('refund', 'refunded', { why: 'late' })
  await run()
  assert.match(only().text, /Your payment came after this intro had ended\./)
  assert.doesNotMatch(JSON.stringify(only()), /Person Name/)
  await make('returned', 'paid')
  await run()
  assert.doesNotMatch(JSON.stringify(only()), /Person Name|\$/)
})
test('no email claims a need nobody stated', db, async () => {
  for (const [kind, state] of [['ask', 'asked'], ['yes', 'yes'], ['meet', 'introduced']] as const) {
    for (const need of [null, 'other'] as const) {
      await fresh(state, { need, byHand: true })
      await due(kind)
      await run()
      assert.doesNotMatch(`${only().html}${only().text}`, /\bneeds?\b|builds that|null|undefined/i, kind)
    }
  }
})
test('what they need reads as a sentence, for every pill', db, async () => {
  for (const need of FIELDS.filter((n) => n !== 'other')) {
    await fresh('yes', { need })
    await due('yes')
    await run()
    assert.match(only().text, /We found a developer who needs an? (AI|dev|security|finance|marketing|hiring|design) tool, and they said yes\./)
  }
  await make('ask', 'asked')
  await run()
  assert.match(only().text, /You said you need a security tool\. Founder Name builds that\./)
})
test('no refund text promises a day', db, async () => {
  for (const kind of ['refund', 'returned'] as const) {
    await make(kind, 'refunded')
    await run()
    assert.match(only().text, /Banks usually take 5 to 10 business days\./)
    assert.doesNotMatch(only().text, /within|by \w+day|instant|will (arrive|be there)/i)
  }
})
test('the price is the one they paid', db, async () => {
  for (const [kind, state] of [['refund', 'refunded'], ['did_you_meet', 'introduced'], ['remind_1', 'paid']] as const) {
    await make(kind, state)
    await sql`update intros set price_cents = 25050`
    await run()
    assert.match(only().text, /\$250\.50/)
    assert.doesNotMatch(only().text, /\$400/)
  }
})
test('what people typed cannot break the HTML, a subject or a header', db, async () => {
  const evil = '<b>"A" & \'B\'</b>\r\nBcc: x@evil.example\u202E'
  for (const [kind, state] of [['ask', 'asked'], ['meet', 'introduced'], ['did_you_meet', 'introduced'], ['remind_1', 'paid'], ['refund', 'refunded']] as const) {
    await fresh(state)
    await sql`update intro_people set name = ${evil}, photo_url = 'javascript:alert(1)', other = ${sql.json({ builds: 'evil-words.example' })}`
    await approveNow(f)
    await due(kind)
    await run()
    const m = only()
    assert.doesNotMatch(m.subject, /[\r\n\u202E]/, kind)
    assert.doesNotMatch(m.html, /<b>|\u202E|javascript:|evil-words/, kind)
    assert.match(m.html, /&lt;b&gt;&quot;A&quot; &amp; &#39;B&#39;&lt;\/b&gt;/, kind)
    assert.doesNotMatch(m.text, /^Bcc/m, kind)
  }
})
test('a joiner that a name is spelled with stays in the email', db, async () => {
  const name = '\u0639\u0644\u06cc\u200c\u0646\u0645\u0648\u0646\u0647'
  await sql`update intro_people set name = ${name} where id = ${f}`
  await approveNow(f)
  await due('ask')
  await run()
  assert.ok(only().subject.includes(name) && only().html.includes(name))
})
test('plain words: no emojis, no em dashes, no exclamation marks', db, async () => {
  for (const [kind, state] of [...EVERY, ['meet', 'introduced', 'f']] as typeof EVERY) {
    await make(kind, state)
    await run()
    assert.doesNotMatch(`${only().subject} ${only().text}`, /[\u2014!\p{Extended_Pictographic}]/u, kind)
  }
})
test('the refund email of a real refund', db, async () => {
  await fresh('refunding')
  await markRefunded(code, 're_1', NOW)
  await run()
  assert.equal(only().subject, 'Your $400 is on its way back')
})

// ---- over the wire ----

test('Resend gets both addresses, where to answer, and the key; its word for a refusal is kept', async () => {
  let asked: { headers: Record<string, string>; body: Record<string, unknown> } | null = null
  const answer = (status: number, body: string) => (async (_u: string, i: RequestInit) => {
    asked = { headers: i.headers as Record<string, string>, body: JSON.parse(String(i.body)) }
    return new Response(body, { status })
  }) as unknown as typeof fetch
  const m = { to: ['a@example.com', 'b@example.com'], replyTo: ['a@example.com', 'b@example.com'], from: 'x', subject: 's', html: 'h', text: 't', headers: {}, idempotencyKey: 'intro-meet:x' }
  await resendSender('key', answer(200, '{}'))(m)
  assert.deepEqual([asked!.body.to, asked!.body.reply_to, asked!.headers['Idempotency-Key']], [m.to, m.replyTo, m.idempotencyKey])
  await resendSender('key', answer(200, '{}'))({ ...m, to: 'a@example.com', replyTo: undefined })
  assert.deepEqual([asked!.body.to, 'reply_to' in asked!.body], [['a@example.com'], false])
  await assert.rejects(resendSender('key', answer(409, '{"name":"invalid_idempotent_request","message":"secret"}'))(m), { status: 409, code: 'invalid_idempotent_request', message: 'Mail failed: 409' })
  await assert.rejects(resendSender('key', answer(502, '<html>'))(m), { status: 502, code: null })
})

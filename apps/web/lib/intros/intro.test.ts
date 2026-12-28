import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { now as clockNow } from '../clock'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { NOT_YOU, type Asker } from './base'
import {
  ALREADY_PAID, approveRefund, ask, askRefund, drop, expireDue, introduce, markPaid, markRefunded, MOVED_ON, NOT_FOUND, pass, sayMet, sayNo, sayYes, TOO_LATE,
  type IntroState, type Moved,
} from './intro'
import { readLink, signLink } from './links'
import { later, OWNER, seedIntro, seedNeeder, seedPerson, stop } from './test-people'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
process.env.KIT_OWNER_X_IDS = OWNER
const STATES: IntroState[] = ['found', 'asked', 'yes', 'paid', 'introduced', 'met', 'dropped', 'no', 'expired', 'passed', 'refund_asked', 'refunding', 'refunded']
const [FOUNDER, PERSON, OTHER, BOSS]: Asker[] = [{ xUserId: 'x-f' }, { xUserId: 'x-p' }, { xUserId: 'x-else' }, { xUserId: OWNER }]
const SAYS = { team: 'small', timing: 'month' } as const
const LINK = 'https://calendly.com/ana-test/intro'

let f = 0
let p = 0
async function fresh() {
  await resetKitForTests()
  f = await seedPerson({ x: 'x-f', email: 'f@example.com' })
  p = await seedNeeder({ x: 'x-p', email: 'p@example.com' })
}
beforeEach(async () => {
  if (db.skip) return
  await migrate()
  await fresh()
})
after(async () => {
  delete process.env.KIT_NOW_OFFSET_MS
  if (!db.skip) await resetKitForTests()
  await sql.end()
})
const row = async (code: string) => (await sql`select * from intros where code = ${code}`)[0]
const error = (r: Moved) => ('error' in r ? r.error : `moved to ${r.state}`)

/** Every move: from where, who may, where it goes, and the emails it makes due. */
type Case = { run: (code: string, who: Asker, now?: Date) => Promise<Moved>; who: Asker; from: IntroState[]; to: IntroState; at: string; emails: [string, 'f' | 'p' | 'both'][] }
const MOVES: Record<string, Case> = {
  ask: { run: (c, w, n = NOW) => ask(c, w, n), who: BOSS, from: ['found'], to: 'asked', at: 'asked_at', emails: [['ask', 'p']] },
  drop: { run: (c, w, n = NOW) => drop(c, w, n), who: BOSS, from: ['found'], to: 'dropped', at: 'ended_at', emails: [] },
  sayYes: { run: (c, w, n = NOW) => sayYes(c, w, SAYS, n), who: PERSON, from: ['asked'], to: 'yes', at: 'answered_at', emails: [['yes', 'f']] },
  sayNo: { run: (c, w, n = NOW) => sayNo(c, w, n), who: PERSON, from: ['asked'], to: 'no', at: 'answered_at', emails: [] },
  pass: { run: (c, w, n = NOW) => pass(c, w, n), who: FOUNDER, from: ['yes'], to: 'passed', at: 'ended_at', emails: [] },
  introduce: { run: (c, w, n = NOW) => introduce(c, w, null, n), who: FOUNDER, from: ['paid'], to: 'introduced', at: 'introduced_at', emails: [['meet', 'both']] },
  sayMet: { run: (c, w, n = NOW) => sayMet(c, w, n), who: FOUNDER, from: ['introduced'], to: 'met', at: 'met_at', emails: [] },
  notRight: { run: (c, w, n = NOW) => askRefund(c, w, 'not_right', n), who: FOUNDER, from: ['paid'], to: 'refunding', at: 'refunding_at', emails: [] },
  notMet: { run: (c, w, n = NOW) => askRefund(c, w, 'not_met', n), who: FOUNDER, from: ['introduced'], to: 'refunding', at: 'refunding_at', emails: [] },
  approveRefund: { run: (c, w, n = NOW) => approveRefund(c, w, n), who: BOSS, from: ['refund_asked'], to: 'refunding', at: 'refunding_at', emails: [] },
}

for (const [name, m] of Object.entries(MOVES)) {
  test(`${name}: from ${m.from.join(', ')} to ${m.to}, and from nowhere else`, db, async () => {
    for (const state of STATES) {
      await fresh()
      const code = await seedIntro(f, p, state, later(NOW, -1))
      const before = await row(code)
      const r = await m.run(code, m.who)
      if (!m.from.includes(state)) {
        assert.equal(error(r), state === 'expired' ? TOO_LATE : MOVED_ON, state)
        assert.deepEqual(await row(code), before, state)
        continue
      }
      const to = { f: [f], p: [p], both: [f, p] }
      assert.deepEqual(r, { state: m.to, emails: m.emails.map(([kind, who]) => ({ kind, key: `${kind}:${code}`, to: to[who], code })) })
      const now = await row(code)
      assert.equal(now.state, m.to)
      assert.deepEqual(now[m.at], NOW)
    }
  })

  test(`${name}: nobody else may`, db, async () => {
    for (const state of STATES) {
      await fresh()
      const code = await seedIntro(f, p, state, later(NOW, -1))
      const before = await row(code)
      const links = [readLink(signLink({ kind: 'off', personId: f, email: 'f@example.com' })), readLink(signLink({ kind: 'off', personId: p, email: 'p@example.com' })), readLink(signLink({ kind: 'intro', personId: f, code: 'aaaaaaaaaa' })), readLink(signLink({ kind: 'intro', personId: p, code: 'aaaaaaaaaa' }))]
      for (const who of [FOUNDER, PERSON, OTHER, BOSS, {}, { xUserId: '' }, ...links.map((link) => ({ link }))]) {
        if (who === m.who) continue
        assert.equal(error(await m.run(code, who)), m.who === BOSS ? NOT_YOU : NOT_FOUND)
      }
      assert.deepEqual(await row(code), before)
    }
    for (const code of ['aaaaaaaaaa', '', "' or 1=1", null as unknown as string]) assert.equal(error(await m.run(code, m.who)), NOT_FOUND)
  })
}

test('a link in an email is as good as signing in, for that intro', db, async () => {
  const code = await seedIntro(f, p, 'asked', NOW)
  assert.equal(error(await sayYes(code, { link: readLink(signLink({ kind: 'intro', personId: f, code })) }, SAYS, NOW)), NOT_FOUND, 'the founder cannot answer for them')
  assert.deepEqual(error(await sayYes(code, { link: readLink(signLink({ kind: 'intro', personId: p, code })) }, SAYS, NOW)), 'moved to yes')
  assert.deepEqual(error(await pass(code, { link: readLink(signLink({ kind: 'person', personId: f })) }, NOW)), 'moved to passed')
})

test('a yes says how big the team is and when', db, async () => {
  const code = await seedIntro(f, p, 'asked', NOW)
  for (const says of [{}, null, { team: 'small' }, { timing: 'month' }, { team: 'huge', timing: 'month' }, { team: 'small', timing: 'toString' }]) assert.ok('error' in (await sayYes(code, PERSON, says as never, NOW)))
  assert.equal((await row(code)).state, 'asked')
  await sayYes(code, PERSON, { team: 'large', timing: 'looking' }, NOW)
  const r = await row(code)
  assert.deepEqual([r.team, r.timing], ['large', 'looking'])
})

test('nobody is asked about something that is no longer true, or too often', db, async () => {
  const refused = async (change: () => Promise<unknown>, says: RegExp, byHand = false) => {
    await fresh()
    const code = await seedIntro(f, p, 'found', NOW, { byHand })
    await change()
    const r = await ask(code, BOSS, NOW)
    assert.match(error(r), says)
    assert.equal((await row(code)).state, 'found')
  }
  await refused(() => sql`update intro_people set needs = '{ai}' where id = ${p}`, /no longer fits/)
  await refused(() => sql`update intro_people set builds = 'ai' where id = ${f}`, /no longer fits/)
  await refused(() => sql`update intro_people set builds = 'ai', needs = '{ai}'`, /no longer fits/)
  await refused(() => stop('P@example.com'), /stopped/)
  await refused(() => stop('f@example.com'), /stopped/, true)
  await refused(async () => seedIntro(await seedPerson(), p, 'no', later(NOW, -13.9)), /two weeks/, true)
  await fresh()
  const byHand = await seedIntro(f, p, 'found', NOW, { byHand: true })
  await sql`update intro_people set needs = '{}' where id = ${p}`
  assert.equal(error(await ask(byHand, BOSS, NOW)), 'moved to asked')
})

test('two founders for one person asked at once: one question', db, async () => {
  const a = await seedIntro(f, p, 'found', NOW)
  const b = await seedIntro(await seedPerson(), p, 'found', NOW)
  const out = await Promise.all([ask(a, BOSS, NOW), ask(b, BOSS, NOW)])
  assert.equal(out.filter((r) => 'state' in r).length, 1)
})

test('two moves at once end in one, with one set of emails', db, async () => {
  const races: [IntroState, ((c: string) => Promise<Moved>)[]][] = [
    ['found', [(c) => ask(c, BOSS, NOW), (c) => drop(c, BOSS, NOW)]],
    ['asked', [(c) => sayYes(c, PERSON, SAYS, NOW), (c) => sayNo(c, PERSON, NOW), (c) => sayYes(c, PERSON, SAYS, NOW)]],
    ['paid', [(c) => introduce(c, FOUNDER, null, NOW), (c) => askRefund(c, FOUNDER, 'not_right', NOW), (c) => introduce(c, FOUNDER, null, NOW)]],
    ['introduced', [(c) => sayMet(c, FOUNDER, NOW), (c) => askRefund(c, FOUNDER, 'not_met', NOW), (c) => askRefund(c, FOUNDER, 'not_met', NOW)]],
    ['refund_asked', [(c) => approveRefund(c, BOSS, NOW), (c) => approveRefund(c, BOSS, NOW)]],
  ]
  for (const [from, moves] of races) {
    for (let round = 0; round < 3; round++) {
      await fresh()
      const code = await seedIntro(f, p, from, NOW)
      const out = await Promise.all(moves.map((m) => m(code)))
      const won = out.filter((r) => 'state' in r)
      assert.equal(won.length, 1, from)
      assert.equal((await row(code)).state, won[0].state)
      for (const r of out) if ('error' in r) assert.equal(r.error, MOVED_ON)
    }
  }
})

test('a pass and a payment at once: paid, or on its way back, never lost', db, async () => {
  for (let round = 0; round < 5; round++) {
    await fresh()
    const code = await seedIntro(f, p, 'yes', NOW)
    const [passed, paid] = await Promise.all([pass(code, FOUNDER, NOW), markPaid(code, { checkoutId: 'cs_1', paymentId: 'pi_1' }, NOW)])
    assert.ok('state' in paid)
    assert.equal(paid.state, 'state' in passed ? 'refunding' : 'paid')
    assert.equal((await row(code)).payment_id, 'pi_1')
  }
})

test('the booking link is one we know, or none', db, async () => {
  const code = await seedIntro(f, p, 'paid', NOW)
  for (const bad of ['https://evil.example/x', 'javascript:alert(1)', 'calendly.com']) assert.ok('error' in (await introduce(code, FOUNDER, bad, NOW)))
  assert.equal((await row(code)).state, 'paid')
  assert.equal(error(await introduce(code, FOUNDER, `  ${LINK} `, NOW)), 'moved to introduced')
  assert.equal((await row(code)).booking_link, LINK)
})

test('money: counted once, sent back when the intro has ended, refused when it was never due', db, async () => {
  const pay = { checkoutId: 'cs_1', paymentId: 'pi_1' }
  for (const state of STATES) {
    await fresh()
    const code = await seedIntro(f, p, state, NOW)
    const before = await row(code)
    const r = await markPaid(code, pay, NOW)
    const now = await row(code)
    if (state === 'yes') {
      assert.deepEqual(r, { state: 'paid', emails: [] })
      assert.deepEqual([now.checkout_id, now.payment_id, now.paid_at], ['cs_1', 'pi_1', NOW])
      assert.deepEqual(await markPaid(code, pay, later(NOW, 1)), { state: 'paid', emails: [] }, 'told twice')
      assert.deepEqual(await row(code), now)
      assert.deepEqual(await markPaid(code, { ...pay, paymentId: 'pi_2' }, NOW), { error: ALREADY_PAID })
    } else if (state === 'expired' || state === 'passed') {
      assert.deepEqual(r, { state: 'refunding', emails: [] })
      assert.deepEqual([now.refund_why, now.refunding_at, now.payment_id], ['late', NOW, 'pi_1'])
    } else {
      assert.equal(error(r), before.payment_id ? ALREADY_PAID : MOVED_ON, state)
      assert.deepEqual(now, before)
    }
  }
  assert.equal(error(await markPaid('aaaaaaaaaa', pay, NOW)), NOT_FOUND)
})

test('a refund is finished once, and its email is due then', db, async () => {
  for (const state of STATES) {
    await fresh()
    const code = await seedIntro(f, p, state, NOW, { why: 'not_met' })
    const before = await row(code)
    const r = await markRefunded(code, 're_1', NOW)
    if (state === 'refunding') {
      assert.deepEqual(r, { state: 'refunded', emails: [{ kind: 'refund', key: `refund:${code}`, to: [f], code, why: 'not_met' }] })
      assert.deepEqual(await markRefunded(code, 're_1', NOW), { state: 'refunded', emails: [] })
      assert.equal(error(await markRefunded(code, 're_2', NOW)), MOVED_ON)
      const now = await row(code)
      assert.deepEqual([now.state, now.refund_id, now.refunded_at], ['refunded', 're_1', NOW])
    } else {
      assert.equal(error(r), MOVED_ON, state)
      assert.deepEqual(await row(code), before)
    }
  }
  assert.equal(error(await markRefunded('aaaaaaaaaa', 're_1', NOW)), NOT_FOUND)
})

test('one refund by itself per founder; the next waits for the owner', db, async () => {
  const first = await seedIntro(f, p, 'paid', NOW)
  const second = await seedIntro(f, await seedPerson(), 'introduced', NOW)
  const third = await seedIntro(f, await seedPerson(), 'paid', NOW)
  assert.equal(error(await askRefund(first, FOUNDER, 'not_right', NOW)), 'moved to refunding')
  assert.deepEqual(await askRefund(second, FOUNDER, 'not_met', NOW), { state: 'refund_asked', emails: [] })
  assert.deepEqual([(await row(second)).refund_why, (await row(second)).refund_asked_at], ['not_met', NOW])
  assert.equal(error(await askRefund(third, FOUNDER, 'not_right', later(NOW, 300))), 'moved to refund_asked')
  // Another founder's refunds are their own, unless it is the same address.
  await seedPerson({ x: 'x-f2' })
  const [{ id }] = await sql`select id from intro_people where x_user_id = 'x-f2'`
  assert.equal(error(await askRefund(await seedIntro(Number(id), await seedPerson(), 'paid', NOW), { xUserId: 'x-f2' }, 'not_right', NOW)), 'moved to refunding')
  const twin = await seedPerson({ x: null, email: 'F@example.com' })
  const code = await seedIntro(twin, await seedPerson(), 'paid', NOW)
  assert.equal(error(await askRefund(code, { link: readLink(signLink({ kind: 'intro', personId: twin, code })) }, 'not_right', NOW)), 'moved to refund_asked')
})

test('two refunds of one founder at once: one goes by itself', db, async () => {
  for (let round = 0; round < 3; round++) {
    await fresh()
    const codes = [await seedIntro(f, p, 'paid', NOW), await seedIntro(f, await seedPerson(), 'paid', NOW), await seedIntro(f, await seedPerson(), 'paid', NOW)]
    const out = await Promise.all(codes.map((c) => askRefund(c, FOUNDER, 'not_right', NOW)))
    assert.deepEqual(out.map(error).sort(), ['moved to refund_asked', 'moved to refund_asked', 'moved to refunding'])
  }
})

test('money that came too late does not use up the one refund', db, async () => {
  await seedIntro(f, await seedPerson(), 'refunded', NOW, { why: 'late' })
  assert.equal(error(await askRefund(await seedIntro(f, p, 'paid', NOW), FOUNDER, 'not_right', NOW)), 'moved to refunding')
  assert.ok('error' in (await askRefund(await seedIntro(f, await seedPerson(), 'paid', NOW), FOUNDER, 'late' as never, NOW)))
})

test('seven days to answer and seven to pay, for whoever presses and for the sweep', db, async () => {
  for (const [state, run] of [['asked', (c: string, n: Date) => sayYes(c, PERSON, SAYS, n)], ['asked', (c: string, n: Date) => sayNo(c, PERSON, n)], ['yes', (c: string, n: Date) => pass(c, FOUNDER, n)]] as const) {
    await fresh()
    const code = await seedIntro(f, p, state, NOW)
    assert.equal(error(await run(code, later(NOW, 7))), TOO_LATE)
    assert.deepEqual([(await row(code)).state, (await row(code)).ended_at], ['expired', later(NOW, 7)])
    await fresh()
    assert.ok('state' in (await run(await seedIntro(f, p, state, NOW), later(NOW, 7, -1))))
  }
  await fresh()
  const codes: Record<string, string> = {}
  for (const s of STATES) codes[s] = await seedIntro(await seedPerson(), await seedPerson(), s, NOW)
  assert.equal(await expireDue(later(NOW, 7, -1)), 0)
  assert.equal(await expireDue(later(NOW, 7)), 2)
  assert.equal(await expireDue(later(NOW, 7)), 0)
  for (const s of STATES) assert.equal((await row(codes[s])).state, s === 'asked' || s === 'yes' ? 'expired' : s)
})

test('a payment in the hour before the sweep still counts', db, async () => {
  const code = await seedIntro(f, p, 'yes', NOW)
  assert.equal(error(await markPaid(code, { checkoutId: 'cs_1', paymentId: 'pi_1' }, later(NOW, 7, 60_000))), 'moved to paid')
})

test('without a time given, the clock is lib/clock.ts', db, async () => {
  const code = await seedIntro(f, p, 'asked', new Date())
  assert.equal(await expireDue(), 0)
  process.env.KIT_NOW_OFFSET_MS = String(7 * 86_400_000 + 1000)
  assert.ok(clockNow().getTime() > Date.now() + 6 * 86_400_000)
  assert.equal(await expireDue(), 1)
  assert.equal(error(await sayYes(code, PERSON, SAYS)), TOO_LATE)
  delete process.env.KIT_NOW_OFFSET_MS
})

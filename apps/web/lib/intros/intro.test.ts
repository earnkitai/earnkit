import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { NOT_YOU } from '../booking/admin'
import { now as clockNow } from '../clock'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { inTx, type Asker } from './base'
import {
  ALREADY_PAID, approveRefund, askRefund, drop, EMAILS_OFF, endMetQuestions, expireDue, introduce, lockIntro, markPaid, markRefunded, mayPay, MOVED_ON, NO_LONGER_FITS, NOT_FOUND, pass, saidTheyMet, sayMet, sayNo, sayYes, SETTLED, TOO_LATE, UNREACHABLE,
  type IntroState, type Moved,
} from './intro'
import { addressKey, type Link } from './links'
import { viewIntro, type FounderView } from './view'
import { lookAndAsk, dueEmails, later, linkTo, OWNER, seedIntro, seedNeeder, seedPerson, stop, whileHeld } from './test-people'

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

/** Every move: from where, who may, where it goes, and the email it makes due. */
type Case = { run: (code: string, who: Asker, now?: Date) => Promise<Moved>; who: Asker; from: IntroState[]; to: IntroState; at: string; email?: string }
const MOVES: Record<string, Case> = {
  ask: { run: (c, w, n = NOW) => lookAndAsk(c, w, n), who: BOSS, from: ['found'], to: 'asked', at: 'asked_at', email: 'ask' },
  drop: { run: (c, w, n = NOW) => drop(c, w, n), who: BOSS, from: ['found'], to: 'dropped', at: 'ended_at' },
  sayYes: { run: (c, w, n = NOW) => sayYes(c, w, SAYS, n), who: PERSON, from: ['asked'], to: 'yes', at: 'answered_at', email: 'yes' },
  sayNo: { run: (c, w, n = NOW) => sayNo(c, w, n), who: PERSON, from: ['asked'], to: 'no', at: 'answered_at' },
  pass: { run: (c, w, n = NOW) => pass(c, w, n), who: FOUNDER, from: ['yes'], to: 'passed', at: 'ended_at' },
  introduce: { run: (c, w, n = NOW) => introduce(c, w, null, n), who: FOUNDER, from: ['paid'], to: 'introduced', at: 'introduced_at', email: 'meet' },
  sayMet: { run: (c, w, n = NOW) => sayMet(c, w, n), who: FOUNDER, from: ['introduced'], to: 'met', at: 'met_at' },
  notRight: { run: (c, w, n = NOW) => askRefund(c, w, 'not_right', n), who: FOUNDER, from: ['paid'], to: 'refunding', at: 'refunding_at' },
  notMet: { run: (c, w, n = NOW) => askRefund(c, w, 'not_met', n), who: FOUNDER, from: ['introduced'], to: 'refunding', at: 'refunding_at' },
  approveRefund: { run: (c, w, n = NOW) => approveRefund(c, w, n), who: BOSS, from: ['refund_asked'], to: 'refunding', at: 'refunding_at' },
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
        assert.deepEqual(await dueEmails(), [])
        continue
      }
      assert.deepEqual(r, { state: m.to })
      assert.deepEqual(await dueEmails(), m.email ? [`${m.email}:${code}`] : [])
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
      const links: Link[] = []
      for (const id of [f, p]) links.push(await linkTo('off', id), await linkTo('waiting', id), await linkTo('intro', id, 'aaaaaaaaaa'))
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
  assert.equal(error(await sayYes(code, { link: await linkTo('intro', f, code) }, SAYS, NOW)), NOT_FOUND, 'the founder cannot answer for them')
  assert.deepEqual(error(await sayYes(code, { link: await linkTo('intro', p, code) }, SAYS, NOW)), 'moved to yes')
  assert.deepEqual(error(await pass(code, { link: await linkTo('person', f) }, NOW)), 'moved to passed')
})

test('a yes says how big the team is and when', db, async () => {
  const code = await seedIntro(f, p, 'asked', NOW)
  for (const says of [{}, null, { team: 'small' }, { timing: 'month' }, { team: 'huge', timing: 'month' }, { team: 'small', timing: 'toString' }]) assert.ok('error' in (await sayYes(code, PERSON, says as never, NOW)))
  assert.equal((await row(code)).state, 'asked')
  await sayYes(code, PERSON, { team: 'large', timing: 'looking' }, NOW)
  const r = await row(code)
  assert.deepEqual([r.team, r.timing, r.kind], ['large', 'looking', 'developers'])
  await sql`update intro_people set kind = 'shops' where id = ${p}`
  assert.equal((await row(code)).kind, 'developers', 'what the founder decides on stays')
})

test('someone who stopped our emails cannot say yes, or be sold', db, async () => {
  const code = await seedIntro(f, p, 'asked', NOW)
  await stop('p@example.com')
  assert.equal(error(await sayYes(code, PERSON, SAYS, NOW)), EMAILS_OFF)
  assert.equal((await row(code)).state, 'asked')
  assert.equal(error(await sayNo(code, PERSON, NOW)), 'moved to no')
})

test('before Stripe: only the founder, only a yes in time, and only someone we can still reach', db, async () => {
  const may = (code: string, who: Asker, now = NOW) => inTx(async (tx) => mayPay(tx, (await lockIntro(tx, code))!, who, now))
  for (const state of STATES) {
    await fresh()
    const code = await seedIntro(f, p, state, NOW)
    for (const who of [PERSON, OTHER, BOSS, {}]) assert.deepEqual(await may(code, who), { error: NOT_FOUND })
    const r = await may(code, FOUNDER)
    assert.deepEqual(r, state === 'yes' ? { ok: true } : { error: state === 'expired' ? TOO_LATE : MOVED_ON }, state)
    assert.equal((await row(code)).state, state)
  }
  await fresh()
  const late = await seedIntro(f, p, 'yes', NOW)
  assert.deepEqual(await may(late, FOUNDER, later(NOW, 7)), { error: TOO_LATE })
  assert.equal((await row(late)).state, 'expired')
  await fresh()
  const gone = await seedIntro(f, p, 'yes', NOW, { checkout: 'cs_open' })
  await stop('p@example.com')
  assert.deepEqual(await may(gone, FOUNDER), { error: UNREACHABLE })
  assert.deepEqual([(await row(gone)).state, (await row(gone)).ended_at], ['dropped', NOW])
  // The page that was open already may still take the money: it goes straight back.
  assert.equal(error(await markPaid(gone, { checkoutId: 'cs_open', paymentId: 'pi_1' }, NOW)), 'moved to refunding')
  assert.equal((await row(gone)).refund_why, 'late')
})

test('someone who stops after the payment is not introduced, and that refund costs the founder nothing', db, async () => {
  const code = await seedIntro(f, p, 'paid', NOW)
  await seedIntro(f, await seedPerson(), 'refunded', NOW)
  await stop('p@example.com')
  assert.equal(error(await introduce(code, FOUNDER, null, NOW)), UNREACHABLE)
  assert.equal((await row(code)).state, 'paid')
  assert.equal(error(await askRefund(code, FOUNDER, 'not_right', NOW)), 'moved to refunding', 'by itself, though it is not their first')
  assert.equal((await row(code)).refund_why, 'stopped')
  await fresh()
  await seedIntro(f, await seedPerson(), 'refunded', NOW, { why: 'stopped' })
  assert.equal(error(await askRefund(await seedIntro(f, p, 'paid', NOW), FOUNDER, 'not_right', NOW)), 'moved to refunding', 'their first')
})

test('what is no longer true is dropped instead of asked', db, async () => {
  const dropped = async (change: () => Promise<unknown>, byHand = false) => {
    await fresh()
    const code = await seedIntro(f, p, 'found', NOW, { byHand })
    await change()
    assert.equal(error(await lookAndAsk(code, BOSS, NOW)), NO_LONGER_FITS)
    assert.deepEqual([(await row(code)).state, (await row(code)).ended_at, await dueEmails()], ['dropped', NOW, []])
  }
  await dropped(() => sql`update intro_people set needs = '{ai}' where id = ${p}`)
  await dropped(() => sql`update intro_people set kind = 'ai' where id = ${p}`)
  await dropped(() => sql`update intro_people set builds = 'ai' where id = ${f}`)
  await dropped(() => sql`update intro_people set meets = '{shops}' where id = ${f}`)
  await dropped(() => sql`update intro_people set builds = 'ai', needs = '{ai}'`)
  await dropped(() => stop('P@example.com'))
  await dropped(() => stop('f@example.com'), true)
})

test('nobody is asked twice in two weeks', db, async () => {
  const code = await seedIntro(f, p, 'found', NOW, { byHand: true })
  await seedIntro(await seedPerson(), p, 'no', later(NOW, -13.9))
  assert.match(error(await lookAndAsk(code, BOSS, NOW)), /two weeks/)
  assert.equal((await row(code)).state, 'found')
  assert.equal(error(await lookAndAsk(code, BOSS, later(NOW, 0.1))), 'moved to asked')
})

test('a pair made by hand is asked as it is, with a need only if the person says so now', db, async () => {
  for (const [needs, need] of [[['ai'], null], [['security'], 'security'], [[], null]] as const) {
    await fresh()
    const code = await seedIntro(f, p, 'found', NOW, { byHand: true, need: needs.length ? null : 'security' })
    await sql`update intro_people set needs = ${needs as unknown as string[]} where id = ${p}`
    assert.equal(error(await lookAndAsk(code, BOSS, NOW)), 'moved to asked')
    assert.equal((await row(code)).need, need)
  }
})

test('asking waits its turn, and then sees who was asked meanwhile', db, async () => {
  const code = await seedIntro(f, p, 'found', NOW)
  const other = await seedIntro(await seedPerson(), p, 'found', NOW)
  const r = await whileHeld('people', () => lookAndAsk(code, BOSS, NOW), (tx) => tx`update intros set state = 'asked', asked_at = ${NOW} where code = ${other}`)
  assert.match(error(r), /two weeks/)
})

test('two founders for one person asked at once: one question', db, async () => {
  const a = await seedIntro(f, p, 'found', NOW)
  const b = await seedIntro(await seedPerson(), p, 'found', NOW)
  const out = await Promise.all([lookAndAsk(a, BOSS, NOW), lookAndAsk(b, BOSS, NOW)])
  assert.equal(out.filter((r) => 'state' in r).length, 1)
})

test('two moves at once end in one, with one set of emails', db, async () => {
  const races: [IntroState, ((c: string) => Promise<Moved>)[]][] = [
    ['found', [(c) => lookAndAsk(c, BOSS, NOW), (c) => drop(c, BOSS, NOW)]],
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
      assert.ok((await dueEmails()).length <= 1)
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
  const pay = { checkoutId: 'cs_1', paymentId: 'pi_1', card: 'card_1' }
  for (const state of STATES) {
    await fresh()
    const code = await seedIntro(f, p, state, NOW)
    const before = await row(code)
    const r = await markPaid(code, pay, NOW)
    const now = await row(code)
    if (state === 'yes') {
      assert.deepEqual(r, { state: 'paid' })
      assert.deepEqual([now.checkout_id, now.payment_id, now.paid_at, now.card_fingerprint, now.founder_address], ['cs_1', 'pi_1', NOW, 'card_1', addressKey('f@example.com')])
      assert.deepEqual(await markPaid(code, pay, later(NOW, 1)), { state: 'paid' }, 'told twice')
      assert.deepEqual(await row(code), now)
      assert.deepEqual(await markPaid(code, { ...pay, paymentId: 'pi_2' }, NOW), { error: ALREADY_PAID })
    } else if (['expired', 'passed', 'dropped', 'no'].includes(state)) {
      assert.deepEqual(r, { state: 'refunding' })
      assert.deepEqual([now.refund_why, now.refunding_at, now.payment_id, now.checkout_id, now.founder_address], ['late', NOW, 'pi_1', 'cs_1', addressKey('f@example.com')])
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
      assert.deepEqual(r, { state: 'refunded' })
      assert.deepEqual(await dueEmails(), [`refund:${code}`])
      assert.deepEqual(await markRefunded(code, 're_1', NOW), { state: 'refunded' })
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
  assert.deepEqual(await askRefund(second, FOUNDER, 'not_met', NOW), { state: 'refund_asked' })
  assert.deepEqual([(await row(second)).refund_why, (await row(second)).refund_asked_at], ['not_met', NOW])
  assert.equal(error(await askRefund(third, FOUNDER, 'not_right', later(NOW, 300))), 'moved to refund_asked')
  assert.equal(error(await approveRefund(second, BOSS, NOW)), 'moved to refunding')
  assert.equal((await row(second)).refund_why, 'not_met', 'why stays as they said')
})

test('an earlier refund is found by the row, the address at the time, or the card', db, async () => {
  const again = async (earlier: { mine?: boolean; address?: string; card?: string }, card = 'card_now') => {
    await fresh()
    await seedIntro(earlier.mine ? f : await seedPerson(), await seedPerson(), 'refunded', NOW, { address: earlier.address ?? 'before@example.com', card: earlier.card })
    const code = await seedIntro(f, p, 'yes', NOW)
    await markPaid(code, { checkoutId: 'cs_1', paymentId: 'pi_1', card }, NOW)
    // Whatever address they have today.
    await sql`update intro_people set email = 'today@example.com' where id = ${f}`
    return error(await askRefund(code, FOUNDER, 'not_right', NOW))
  }
  assert.equal(await again({}), 'moved to refunding', "another founder's refunds are their own")
  assert.equal(await again({ mine: true }), 'moved to refund_asked', 'by row, though the address and the card differ')
  assert.equal(await again({ address: 'F@example.com' }), 'moved to refund_asked', 'by address')
  assert.equal(await again({ address: 'today@example.com' }), 'moved to refunding', 'not by the address of today')
  assert.equal(await again({ card: 'card_now' }), 'moved to refund_asked', 'by card')
  assert.equal(await again({}, undefined), 'moved to refunding', 'no card is not the same card')
})

test('a refund waits its turn, and then sees the one before it', db, async () => {
  const code = await seedIntro(f, p, 'paid', NOW)
  const other = await seedIntro(f, await seedPerson(), 'paid', NOW)
  const r = await whileHeld('refund', () => askRefund(code, FOUNDER, 'not_right', NOW), (tx) => tx`update intros set state = 'refunding', refund_why = 'not_right' where code = ${other}`)
  assert.equal(error(r), 'moved to refund_asked')
})

test('two refunds of one founder at once: one goes by itself', db, async () => {
  for (let round = 0; round < 3; round++) {
    await fresh()
    const codes = [await seedIntro(f, p, 'paid', NOW), await seedIntro(f, await seedPerson(), 'paid', NOW), await seedIntro(f, await seedPerson(), 'paid', NOW)]
    const out = await Promise.all(codes.map((c) => askRefund(c, FOUNDER, 'not_right', NOW)))
    assert.deepEqual(out.map(error).sort(), ['moved to refund_asked', 'moved to refund_asked', 'moved to refunding'])
  }
})

/** Introduced, and the email that did it went out. */
async function met(person = p, o: Parameters<typeof seedIntro>[4] = {}) {
  const code = await seedIntro(f, person, 'introduced', NOW, o)
  await sql`insert into intro_emails (dedupe_key, kind, intro_id, sent_at) select 'meet:' || code, 'meet', id, ${NOW} from intros where code = ${code}`
  return code
}
const waits = async (code: string) => { const r = await row(code); return [r.state, r.refund_by, r.person_says] }
const asked = async () => (await dueEmails()).filter((k) => k.startsWith('did_you_too'))

test('"It didn’t happen": the person is asked, once, and no money moves before', db, async () => {
  const code = await met()
  const twice = await Promise.all([1, 2].map(() => askRefund(code, FOUNDER, 'not_met', NOW)))
  assert.deepEqual(twice.map(error).sort(), [MOVED_ON, 'moved to refund_asked'].sort())
  assert.deepEqual(await waits(code), ['refund_asked', 'person', null])
  assert.deepEqual([(await row(code)).person_asked_at, await asked()], [NOW, [`did_you_too:${code}`]])
})
test('the person says the same: the first refund goes out, a later one waits for the owner', db, async () => {
  const [one, two] = [await met(), await met(await seedNeeder({ x: 'x-p2' }))]
  for (const c of [one, two]) await askRefund(c, FOUNDER, 'not_met', NOW)
  assert.equal(error(await saidTheyMet(one, PERSON, 'not_met', NOW)), 'moved to refunding')
  assert.deepEqual([(await row(one)).refunding_at, (await row(one)).refund_why], [NOW, 'not_met'])
  assert.equal(error(await saidTheyMet(two, { xUserId: 'x-p2' }, 'not_met', NOW)), 'moved to refund_asked')
  assert.deepEqual(await waits(two), ['refund_asked', 'owner', 'not_met'])
})
test('the person says they met: the owner decides, and that takes nobody’s first refund', db, async () => {
  const code = await met()
  await askRefund(code, FOUNDER, 'not_met', NOW)
  assert.equal(error(await saidTheyMet(code, PERSON, 'met', NOW)), 'moved to refund_asked')
  assert.deepEqual(await waits(code), ['refund_asked', 'owner', 'met'])
  assert.equal(await endMetQuestions(later(NOW, 30)), 0)
  assert.equal(error(await askRefund(await seedIntro(f, await seedPerson(), 'paid', NOW), FOUNDER, 'not_right', NOW)), 'moved to refunding')
  assert.equal(error(await approveRefund(code, BOSS, NOW)), 'moved to refunding')
})
const wentOut = () => sql`update intro_emails set sent_at = ${NOW} where kind = 'did_you_too'`
test('the question never went out: nobody was asked, so the owner decides', db, async () => {
  const code = await met()
  await askRefund(code, FOUNDER, 'not_met', NOW)
  await endMetQuestions(later(NOW, 3))
  assert.deepEqual([await waits(code), (await row(code)).person_asked_at], [['refund_asked', 'owner', null], null])
})
test('one the owner sent back is their first: the next waits, also when the person agrees', db, async () => {
  const [one, two] = [await met(), await met(await seedNeeder({ x: 'x-p2' }))]
  for (const c of [one, two]) await askRefund(c, FOUNDER, 'not_met', NOW)
  await saidTheyMet(one, PERSON, 'met', NOW)
  await approveRefund(one, BOSS, NOW)
  assert.equal(error(await saidTheyMet(two, { xUserId: 'x-p2' }, 'not_met', NOW)), 'moved to refund_asked')
})
test('no answer in three days: the first goes by itself, not a moment before', db, async () => {
  const [one, two] = [await met(), await met(await seedPerson())]
  for (const c of [one, two]) await askRefund(c, FOUNDER, 'not_met', NOW)
  await wentOut()
  assert.equal(await endMetQuestions(later(NOW, 3, -1)), 0)
  // Two sweeps at once, and two that waited side by side: one is the first.
  await Promise.all([1, 2, 3].map(() => endMetQuestions(later(NOW, 3))))
  assert.deepEqual([await waits(one), await waits(two)].map((w) => w.slice(0, 2)).sort(), [['refund_asked', 'owner'], ['refunding', null]])
})
test('two who agree at once: one refund goes by itself', db, async () => {
  for (let i = 0; i < 3; i++) {
    await fresh()
    const [one, two] = [await met(), await met(await seedNeeder({ x: 'x-p2' }))]
    for (const c of [one, two]) await askRefund(c, FOUNDER, 'not_met', NOW)
    const out = await Promise.all([saidTheyMet(one, PERSON, 'not_met', NOW), saidTheyMet(two, { xUserId: 'x-p2' }, 'not_met', NOW)])
    assert.deepEqual(out.map(error).sort(), ['moved to refund_asked', 'moved to refunding'])
  }
})
test('an answer that is late, second, or after the owner acted changes nothing', db, async () => {
  const cases: Record<string, (c: string) => Promise<unknown>> = {
    'three days over, before the sweep': async (c) => { await sql`update intros set person_asked_at = ${later(NOW, -3)} where code = ${c}` },
    'three days over, swept': async (c) => { await wentOut(); await sql`update intros set person_asked_at = ${later(NOW, -3)} where code = ${c}`; await endMetQuestions(NOW) },
    'the owner sent it back': (c) => approveRefund(c, BOSS, NOW),
    'answered already': (c) => saidTheyMet(c, PERSON, 'met', NOW),
  }
  for (const [what, before] of Object.entries(cases)) {
    await fresh()
    const code = await met()
    await askRefund(code, FOUNDER, 'not_met', NOW)
    await before(code)
    const was = await row(code)
    for (const says of ['met', 'not_met'] as const) assert.equal(error(await saidTheyMet(code, PERSON, says, NOW)), SETTLED, what)
    assert.deepEqual(await row(code), was, what)
  }
})
test('only the person answers, only when asked, and only with an answer', db, async () => {
  const code = await met()
  assert.equal(error(await saidTheyMet(code, PERSON, 'met', NOW)), MOVED_ON)
  await askRefund(code, FOUNDER, 'not_met', NOW)
  for (const who of [FOUNDER, BOSS, {}, { xUserId: 'x-else' }, { link: await linkTo('person', f) }]) assert.equal(error(await saidTheyMet(code, who, 'not_met', NOW)), NOT_FOUND)
  assert.equal(error(await saidTheyMet(code, PERSON, 'yes' as never, NOW)), MOVED_ON)
  assert.deepEqual(await waits(code), ['refund_asked', 'person', null])
  assert.equal(error(await saidTheyMet(code, { link: await linkTo('intro', p, code) }, 'not_met', NOW)), 'moved to refunding')
})
test('nobody can ask someone who stopped our emails: the owner decides, also about a first one', db, async () => {
  const code = await met()
  await stop('p@example.com')
  assert.equal(error(await askRefund(code, FOUNDER, 'not_met', NOW)), 'moved to refund_asked')
  assert.deepEqual([await waits(code), await asked()], [['refund_asked', 'owner', null], []])
  assert.equal(await endMetQuestions(later(NOW, 30)), 0)
})
test('the owner sends it back while the person is still being asked', db, async () => {
  const code = await met()
  await askRefund(code, FOUNDER, 'not_met', NOW)
  assert.equal(error(await approveRefund(code, FOUNDER, NOW)), NOT_YOU)
  assert.equal(error(await approveRefund(code, BOSS, NOW)), 'moved to refunding')
  assert.equal(await endMetQuestions(later(NOW, 3)), 0)
})
test('an introduction that never went out leaves nothing to ask', db, async () => {
  const code = await seedIntro(f, p, 'introduced', NOW)
  assert.equal(error(await askRefund(code, FOUNDER, 'not_met', NOW)), 'moved to refunding')
  assert.deepEqual(await asked(), [])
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

test('an open Stripe page keeps a yes open, for everyone alike, until it is settled', db, async () => {
  const code = await seedIntro(f, p, 'yes', NOW, { checkout: 'cs_open' })
  assert.equal(await expireDue(later(NOW, 9)), 0)
  assert.equal(((await viewIntro(code, FOUNDER, later(NOW, 9))) as FounderView).state, 'yes')
  assert.deepEqual(await inTx(async (tx) => mayPay(tx, (await lockIntro(tx, code))!, FOUNDER, later(NOW, 9))), { ok: true })
  await sql`update intros set checkout_id = null where code = ${code}`
  assert.equal(((await viewIntro(code, FOUNDER, later(NOW, 9))) as FounderView).state, 'over')
  assert.equal(await expireDue(later(NOW, 9)), 1)
})

test('the database refuses a state without its time, and one Stripe id on two intros', db, async () => {
  const q = await seedPerson()
  for (const [state, column] of [['asked', 'asked_at'], ['yes', 'asked_at'], ['yes', 'answered_at'], ['yes', 'kind'], ['paid', 'paid_at'], ['paid', 'answered_at'], ['introduced', 'introduced_at'], ['met', 'introduced_at'], ['paid', 'founder_address']] as const) {
    await sql`delete from intros`
    const code = await seedIntro(f, p, state, NOW)
    await assert.rejects(sql`update intros set ${sql({ [column]: null })} where code = ${code}`, /check constraint/, `${state} ${column}`)
  }
  await sql`delete from intros`
  await seedIntro(f, p, 'yes', NOW, { checkout: 'cs_1' })
  await assert.rejects(seedIntro(f, q, 'yes', NOW, { checkout: 'cs_1' }), /unique/)
  await assert.rejects(seedIntro(f, q, 'found', NOW, { need: null }), /check constraint/, 'only a pair by hand may lack a need')
})

test('a move and its email are saved together, or not at all', db, async () => {
  const code = await seedIntro(f, p, 'found', NOW)
  await sql`alter table intro_emails add constraint refuse_all check (false) not valid`
  try {
    await assert.rejects(lookAndAsk(code, BOSS, NOW), /refuse_all/)
  } finally {
    await sql`alter table intro_emails drop constraint refuse_all`
  }
  assert.equal((await row(code)).state, 'found')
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

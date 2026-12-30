import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { introDesk } from './desk'
import { logoForOwner } from './logo'
import { turnAway } from './match'
import { hasStopped, lookOf, startEmails } from './people'
import { decideShown } from './shown'
import { later, lookNow, OWNER, seedIntro, seedNeeder, seedPerson, stop } from './test-people'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
process.env.KIT_OWNER_X_IDS = OWNER
const owner = { xUserId: OWNER }
let f = 0
let p = 0
beforeEach(async () => {
  if (db.skip) return
  await migrate()
  await resetKitForTests()
  f = await seedPerson({ x: 'x-f', name: 'Fay', email: 'fay@example.com', builds: 'other', other: { builds: 'Code audits' } })
  p = await seedNeeder({ x: 'x-p', name: 'Pat', email: 'pat@example.com' })
})
after(async () => {
  if (!db.skip) await resetKitForTests()
  await sql.end()
})

test('nobody but the owner gets any of it', db, async () => {
  await sql`update intro_people set logo = '\\x89504e47', logo_type = 'image/png' where id = ${f}`
  await stop('pat@example.com')
  for (const who of [{}, { xUserId: null }, { xUserId: 'x-f' }, { xUserId: '' }]) {
    assert.equal(await introDesk(who, NOW), null)
    assert.equal(await logoForOwner(who, f), null)
    assert.ok('error' in (await startEmails(who, p)))
  }
  assert.equal(await hasStopped('pat@example.com'), true)
  assert.ok(await logoForOwner(owner, f))
})

test('a match shows all of the founder that goes out with a yes', db, async () => {
  const code = await seedIntro(f, p, 'found', NOW)
  const d = (await introDesk(owner, NOW))!
  assert.deepEqual(d.matches.map((m) => m.code), [code])
  assert.equal(lookOf(d.matches[0].founder), await lookNow(f))
  assert.deepEqual(d.people.map((x) => [x.name, x.open]), [['Fay', [code]], ['Pat', [code]]])
  assert.equal(d.more, 0)
})

test('refunds, payments nobody used for a week, and nothing that is fine', db, async () => {
  const asked = await seedIntro(f, p, 'refund_asked', NOW, { why: 'not_met' })
  const old = await seedIntro(f, await seedNeeder(), 'paid', later(NOW, -8))
  await seedIntro(f, await seedNeeder(), 'paid', later(NOW, -2))
  await seedIntro(f, await seedNeeder(), 'refunded', NOW)
  const d = (await introDesk(owner, NOW))!
  assert.deepEqual([d.refunds.map((i) => i.code), d.unused.map((i) => i.code), d.matches, d.stuck, d.unsent], [[asked], [old], [], [], []])
})

test('a refund that waits for the person is shown apart, and is nothing the owner has to do', db, async () => {
  const code = await seedIntro(f, p, 'refund_asked', NOW, { why: 'not_met', by: 'person' })
  const d = (await introDesk(owner, NOW))!
  assert.deepEqual([d.refunds, d.checking.map((i) => i.code)], [[], [code]])
})

test('stuck money: only what stopped for good can be closed by hand', db, async () => {
  const mark = async (state: string, why: string) => {
    const code = await seedIntro(f, await seedNeeder(), state, NOW, { checkout: 'cs_x' + why })
    await sql`update intros set owner_why = ${why}, owner_since = ${NOW} where code = ${code}`
    return code
  }
  const [failed, page, balance] = [await mark('refunding', 'failed'), await mark('yes', 'page_stuck'), await mark('refunding', 'balance')]
  await sql`insert into intro_returns (payment_id, intro_id, why, cents, owner_why, owner_since) select 'pi_back', id, 'amount', 100, 'refused', ${later(NOW, 1)} from intros where code = ${failed}`
  const d = (await introDesk(owner, NOW))!
  const by = new Map(d.stuck.map((s) => [JSON.stringify(s.what), s]))
  assert.equal(by.get(JSON.stringify({ code: failed }))!.byHand, true)
  assert.equal(by.get(JSON.stringify({ code: page }))!.byHand, false)
  assert.equal(by.get(JSON.stringify({ code: balance }))!.byHand, false)
  const back = by.get(JSON.stringify({ paymentId: 'pi_back' }))!
  assert.deepEqual([back.byHand, back.cents, back.code, back.founder], [true, 100, failed, 'Fay'])
})

test('emails we gave up on, to whom, and whether one may have arrived', db, async () => {
  const code = await seedIntro(f, p, 'introduced', NOW)
  for (const [kind, maybe] of [['ask', null], ['yes', NOW], ['meet', null]] as const)
    await sql`insert into intro_emails (dedupe_key, kind, intro_id, gave_up_at, maybe_at, error) select ${`${kind}:${code}`}, ${kind}, id, ${NOW}, ${maybe}, 'refused' from intros`
  await sql`insert into intro_emails (dedupe_key, kind, person_id, address, nonce, gave_up_at) values ('confirm:x', 'confirm', ${p}, ${'a'.repeat(22)}, 'nonce', ${NOW})`
  await sql`insert into intro_emails (dedupe_key, kind, gave_up_at) values ('owner:match:x', 'owner', ${NOW})`
  const d = (await introDesk(owner, NOW))!
  assert.deepEqual(d.unsent.map((e) => [e.key.split(':')[0], e.to, e.maybe, e.again]).sort(), [['ask', 'Pat', false, true], ['confirm', 'Pat', false, false], ['meet', 'Fay and Pat', false, true], ['yes', 'Fay', true, true]])
})

test('emails on again, for the one address, and once', db, async () => {
  await stop('pat@example.com')
  await stop('fay@example.com')
  assert.deepEqual((await introDesk(owner, NOW))!.people.map((x) => x.stopped), [true, true])
  assert.deepEqual(await startEmails(owner, p), { ok: true })
  assert.deepEqual((await introDesk(owner, NOW))!.people.map((x) => x.stopped), [true, false])
  assert.ok('error' in (await startEmails(owner, p)))
  assert.ok('error' in (await startEmails(owner, NaN)))
})

test('who asked to be on the home page, and who is there', db, async () => {
  await sql`update intro_people set shown = true`
  const { faces } = (await introDesk(owner, NOW))!
  assert.deepEqual(faces.map((x) => x.name), ['Fay', 'Pat'])
  await decideShown(owner, p, faces[1].look, true)
  const d = (await introDesk(owner, NOW))!
  assert.deepEqual([d.faces.map((x) => x.name), d.front], [['Fay'], [p]])
})

test('turned away, and back', db, async () => {
  await turnAway(owner, f, true, NOW)
  assert.deepEqual((await introDesk(owner, NOW))!.people.map((x) => x.away), [true, false])
  await turnAway(owner, f, false, NOW)
  assert.deepEqual((await introDesk(owner, NOW))!.people.map((x) => x.away), [false, false])
})

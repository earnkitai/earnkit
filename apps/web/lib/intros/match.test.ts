import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { INTRO_PRICE } from '../intro-terms'
import { NOT_YOU } from './base'
import { ask, sayNo } from './intro'
import { findMatches, fits, FOUNDER_OPEN, OWNER_CHECKS, pairByHand, type Fitting } from './match'
import { later, OWNER, seedIntro, seedNeeder, seedPerson } from './test-people'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
const owner = { xUserId: OWNER }
process.env.KIT_OWNER_X_IDS = OWNER

beforeEach(async () => {
  if (db.skip) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  if (!db.skip) await resetKitForTests()
  await sql.end()
})
const find = async (now = NOW) => {
  const r = await findMatches(now)
  assert.ok(!('error' in r), JSON.stringify(r))
  return r
}
const pairs = async () => (await sql`select founder_id, person_id from intros order by id`).map((r) => [Number(r.founder_id), Number(r.person_id)])
/** Enough old questions, between other people, that the owner no longer looks first. */
async function ownerIsDone(n = OWNER_CHECKS) {
  for (let i = 0; i < n; i++) await seedIntro(await seedPerson({ off: true }), await seedPerson({ off: true }), 'no', later(NOW, -60))
}

test('who fits: the kind they want to meet, who needs what they build', () => {
  const f: Fitting = { id: 1, kind: 'founders', meets: ['developers', 'other'], builds: 'security', needs: [], email: 'f@example.com' }
  const p: Fitting = { id: 2, kind: 'developers', meets: ['shops'], builds: 'devtools', needs: ['ai', 'security'], email: 'p@example.com' }
  assert.equal(fits(f, p), true)
  assert.equal(fits(p, f), false, 'one way only')
  assert.equal(fits(f, { ...p, kind: 'ai' }), false)
  assert.equal(fits(f, { ...p, needs: ['ai'] }), false)
  assert.equal(fits(f, { ...p, needs: [] }), false)
  assert.equal(fits(f, { ...p, kind: 'other' }), false, 'something else never fits by itself')
  assert.equal(fits({ ...f, builds: 'other' }, { ...p, needs: ['other'] }), false)
  assert.equal(fits(f, { ...p, id: 1 }), false)
  assert.equal(fits(f, { ...p, email: 'F@Example.com' }), false, 'the same address is the same person')
})

test('a match waits for the owner, and is made once ever', db, async () => {
  const [f, p] = [await seedPerson(), await seedNeeder()]
  await seedPerson({ kind: 'ai', builds: 'design', needs: ['security'] })
  const r = await find()
  assert.equal(r.made.length, 1)
  assert.deepEqual(r.emails, [])
  assert.deepEqual(await pairs(), [[f, p]])
  const [row] = await sql`select * from intros`
  assert.deepEqual([row.code, row.state, row.need, row.price_cents, row.by_hand, row.asked_at], [r.made[0], 'found', 'security', INTRO_PRICE * 100, false, null])
  assert.deepEqual((await find()).made, [])
  await sql`update intros set state = 'dropped', ended_at = ${NOW}`
  assert.deepEqual((await find(later(NOW, 100))).made, [], 'not even after it ended')
})

test('a pair is one pair, whoever is the founder', db, async () => {
  const f = await seedPerson({ kind: 'founders', meets: ['developers'], builds: 'security', needs: ['devtools'] })
  const p = await seedNeeder({ meets: ['founders'] })
  assert.equal((await find()).made.length, 1)
  assert.equal((await pairs()).length, 1)
  await assert.rejects(seedIntro(p, f, 'found', NOW))
  await assert.rejects(seedIntro(f, p, 'found', NOW))
  await assert.rejects(seedIntro(f, f, 'found', NOW))
})

test('nobody unconfirmed, and nobody who stopped our emails, on either side', db, async () => {
  await seedPerson({ x: null, confirmed: false })
  await seedPerson({ off: true })
  const p = await seedNeeder()
  assert.deepEqual((await find()).made, [])
  await sql`delete from intro_people where id = ${p}`
  await seedPerson()
  await seedNeeder({ x: null, confirmed: false })
  await seedNeeder({ off: true })
  assert.deepEqual((await find()).made, [])
})

test('a founder has at most three open, and founders take turns', db, async () => {
  const [a, b] = [await seedPerson(), await seedPerson()]
  const people = []
  for (let i = 0; i < 8; i++) people.push(await seedNeeder())
  await find()
  assert.deepEqual(await pairs(), [[a, people[0]], [b, people[1]], [a, people[2]], [b, people[3]], [a, people[4]], [b, people[5]]])
  // Each open state fills a place; every other one gives it back.
  for (const [state, open] of [['found', 1], ['asked', 1], ['yes', 1], ['paid', 1], ['introduced', 0], ['met', 0], ['dropped', 0], ['no', 0], ['expired', 0], ['passed', 0], ['refund_asked', 0], ['refunding', 0], ['refunded', 0]] as const) {
    await resetKitForTests()
    const f = await seedPerson()
    for (let i = 0; i < FOUNDER_OPEN; i++) await seedIntro(f, await seedPerson({ builds: 'design' }), state, NOW)
    await seedNeeder()
    assert.equal((await find()).made.length, open ? 0 : 1, state)
  }
})

test('a person has one question at a time, and a new one at most every 14 days', db, async () => {
  await seedPerson()
  await seedPerson()
  const p = await seedNeeder()
  const [code] = (await find()).made
  assert.deepEqual((await find()).made, [], 'one waits for the owner')
  assert.ok('state' in (await ask(code, owner, NOW)))
  assert.deepEqual((await find()).made, [], 'one is open')
  const [{ x_user_id }] = await sql`select x_user_id from intro_people where id = ${p}`
  assert.ok('state' in (await sayNo(code, { xUserId: x_user_id }, later(NOW, 1))))
  assert.deepEqual((await find(later(NOW, 14, -1))).made, [])
  assert.equal((await find(later(NOW, 14))).made.length, 1)
})

test('after the first ten people are asked at once', db, async () => {
  await ownerIsDone(OWNER_CHECKS - 1)
  await seedPerson()
  await seedNeeder()
  const [first] = (await find()).made
  assert.equal((await sql`select state from intros where code = ${first}`)[0].state, 'found')
  assert.ok('state' in (await ask(first, owner, NOW)))
  const p = await seedNeeder()
  const r = await find()
  assert.deepEqual(r.emails, [{ kind: 'ask', key: `ask:${r.made[0]}`, to: [p], code: r.made[0] }])
  const [row] = await sql`select state, asked_at from intros where code = ${r.made[0]}`
  assert.deepEqual([row.state, row.asked_at], ['asked', NOW])
})

test('two runs at once make each pair once and keep the limits', db, async () => {
  const f = await seedPerson()
  for (let i = 0; i < 6; i++) await seedNeeder()
  const out = await Promise.all([find(), find(), find()])
  assert.equal(out.flatMap((r) => r.made).length, FOUNDER_OPEN)
  assert.deepEqual((await pairs()).map((p) => p[0]), [f, f, f])
})

test('the owner pairs any two by hand, once, within the limits', db, async () => {
  const [f, p] = [await seedPerson({ builds: 'other', other: { builds: 'Audits' } }), await seedPerson({ kind: 'other' })]
  for (const who of [{}, { xUserId: 'x-else' }]) assert.deepEqual(await pairByHand(who, f, p, NOW), { error: NOT_YOU })
  const r = await pairByHand(owner, f, p, NOW)
  assert.ok('code' in r)
  const [row] = await sql`select * from intros`
  assert.deepEqual([row.state, row.by_hand, row.need, row.asked_at], ['found', true, 'other', null])
  for (const [a, b] of [[f, p], [p, f], [f, f], [f, 9999], [f, 1.5], [f, await seedPerson({ off: true })], [f, await seedPerson({ x: null, confirmed: false })]]) assert.ok('error' in (await pairByHand(owner, a, b, NOW)), `${a} ${b}`)
  const twin = await seedPerson({ email: 'TWIN@example.com' })
  assert.ok('error' in (await pairByHand(owner, twin, await seedPerson({ x: null, email: 'twin@example.com' }), NOW)))
  assert.ok('code' in (await pairByHand(owner, f, await seedPerson(), NOW)))
  assert.ok('code' in (await pairByHand(owner, f, await seedPerson(), NOW)))
  assert.match(((await pairByHand(owner, f, await seedPerson(), NOW)) as { error: string }).error, /3 intros open/)
})

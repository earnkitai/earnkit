import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { INTRO_PRICE } from '../intro-terms'
import type { Tx } from './base'
import { NOT_YOU } from '../booking/admin'
import { ask, askLater, sayNo } from './intro'
import { findMatches, fits, FOUNDER_OPEN, OWNER_CHECKS, pairByHand, turnAway, type Fitting } from './match'
import { askToBeShown, decideShown } from './shown'
import { lookAndAsk, lookAndPair, lookNow, approveNow, dueEmails, later, OWNER, seedIntro, seedNeeder, seedPerson, stop, whileHeld } from './test-people'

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
  const f: Fitting = { id: 1, kind: 'founders', meets: ['developers', 'other'], builds: 'security', needs: [] }
  const p: Fitting = { id: 2, kind: 'developers', meets: ['shops'], builds: 'devtools', needs: ['ai', 'security'] }
  assert.equal(fits(f, p), true)
  assert.equal(fits(p, f), false, 'one way only')
  assert.equal(fits(f, { ...p, kind: 'ai' }), false)
  assert.equal(fits(f, { ...p, needs: ['ai'] }), false)
  assert.equal(fits(f, { ...p, needs: [] }), false)
  assert.equal(fits(f, { ...p, kind: 'other' }), false, 'something else never fits by itself')
  assert.equal(fits({ ...f, builds: 'other' }, { ...p, needs: ['other'] }), false)
  assert.equal(fits(f, { ...p, id: 1 }), false)
})

test('a match waits for the owner, and is made once ever', db, async () => {
  const [f, p] = [await seedPerson(), await seedNeeder()]
  await seedPerson({ kind: 'ai', builds: 'design', needs: ['security'] })
  const r = await find()
  assert.equal(r.made.length, 1)
  assert.deepEqual(await dueEmails(), [])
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
    for (let i = 0; i < FOUNDER_OPEN; i++) await seedIntro(f, await seedPerson({ builds: 'design' }), state, NOW, { byHand: true })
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
  assert.ok('state' in (await lookAndAsk(code, owner, NOW)))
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
  assert.ok('state' in (await lookAndAsk(first, owner, NOW)))
  const p = await seedNeeder()
  const r = await find()
  assert.deepEqual(await dueEmails(), [`ask:${first}`, `ask:${r.made[0]}`].sort())
  const [row] = await sql`select state, asked_at, person_id from intros where code = ${r.made[0]}`
  assert.deepEqual([row.state, row.asked_at, Number(row.person_id)], ['asked', NOW, p])
})

test('nobody who is on the home page is asked before the owner looked, also after the first ten', db, async () => {
  await ownerIsDone()
  const f = await seedPerson()
  await approveNow(f)
  const [there, notNow, hidden] = [await seedNeeder(), await seedNeeder(), await seedNeeder()]
  // The founder being there gives nobody away.
  await sql`update intro_people set shown = true where id <> ${hidden}`
  for (const p of await askToBeShown()) await decideShown(owner, p.id, p.look, p.id !== notNow)
  await find()
  const state = async (p: number) => (await sql`select state from intros where person_id = ${p}`)[0].state
  assert.deepEqual([await state(there), await state(notNow), await state(hidden)], ['found', 'asked', 'asked'])
  await find(later(NOW, 1))
  assert.equal(await state(there), 'found', 'and it goes on waiting')
  const [i] = await sql`select code from intros where person_id = ${there}`
  assert.ok('state' in (await lookAndAsk(i.code, owner, NOW)))
})

test("a founder's first matches wait for the owner, also after the first ten, until one of them was asked", db, async () => {
  await ownerIsDone()
  const f = await seedPerson()
  await seedIntro(f, await seedPerson({ off: true }), 'dropped', later(NOW, -60))
  await seedNeeder()
  await seedNeeder()
  const { made } = await find()
  assert.equal(made.length, 2)
  assert.deepEqual(await dueEmails(), [], 'not one the owner dropped, nor two at once')
  await lookAndAsk(made[0], owner, NOW)
  await seedNeeder()
  const next = (await find()).made
  assert.deepEqual(await dueEmails(), [`ask:${made[0]}`, `ask:${next[0]}`].sort())
})
test("the owner's yes holds for all of the founder the person can see", db, async () => {
  await ownerIsDone()
  const f = await seedPerson()
  await approveNow(f)
  const asks = async () => (await dueEmails()).length
  for (const [what, set] of [['name', sql`name = 'Another Name'`], ['photo', sql`photo_url = 'https://img.example/new.jpg'`], ['website', sql`site = 'https://new.example'`], ['handle', sql`handle = 'new_handle'`], ['kind', sql`kind = 'ai'`], ['own words', sql`other = ${sql.json({ builds: 'New words' })}`]] as const) {
    await sql`delete from intro_emails`
    await sql`delete from intros where founder_id = ${f}`
    await sql`delete from intro_people where needs <> '{}'`
    await approveNow(f)
    await seedNeeder()
    await find()
    const before = await asks()
    assert.ok(before > 0, 'approved')
    await sql`update intro_people set ${set} where id = ${f}`
    await seedNeeder()
    const [next] = (await find()).made
    assert.equal(await asks(), before, `${what} changed`)
    assert.ok('state' in (await lookAndAsk(next, owner, NOW)))
    await sql`update intros set state = 'no', answered_at = ${NOW} where founder_id = ${f}`
    await seedNeeder()
    await find()
    assert.equal(await asks(), before + 2, `${what} approved`)
  }
})
test('pairing by hand is an approval too', db, async () => {
  await ownerIsDone()
  const f = await seedPerson()
  assert.ok('code' in (await lookAndPair(owner, f, await seedPerson({ kind: 'other', builds: 'other' }), NOW)))
  await seedNeeder()
  const { made } = await find()
  assert.deepEqual(await dueEmails(), [`ask:${made[0]}`])
})
test('a change between seeing and tapping: nothing is approved, asked or paired', db, async () => {
  const [f, p, other] = [await seedPerson(), await seedNeeder(), await seedPerson({ builds: 'other' })]
  const [code] = (await find()).made
  const again = { error: 'They changed their profile. Have a look again.' }
  const row = () => sql`select name, approved from intro_people where id = ${f}`.then(([r]) => [r.name, r.approved])
  const tries: ((seen: string) => Promise<object>)[] = [(seen: string) => ask(code, owner, seen, NOW), (seen: string) => pairByHand(owner, f, other, seen, NOW)]
  for (const [i, tap] of tries.entries()) {
    const seen = await lookNow(f)
    assert.deepEqual(await tap(undefined as unknown as string), again, 'what they saw is not said')
    // Saved while the tap waits for the row.
    assert.deepEqual(await whileHeld((tx) => tx`update intro_people set name = ${`New ${i}`} where id = ${f}`, () => tap(seen)), again)
    assert.deepEqual(await row(), [`New ${i}`, null])
    assert.deepEqual(await pairs(), [[f, p]])
    assert.deepEqual(await dueEmails(), [])
  }
  assert.deepEqual(await ask(code, owner, await lookNow(f), NOW), { state: 'asked' })
})
test('with our name in the handle each match waits, but not for the owner', db, async () => {
  await ownerIsDone()
  const [fake, mine] = [await seedPerson({ builds: 'ai' }), await seedPerson({ x: OWNER })]
  await sql`update intro_people set handle = 'the_Earn_Kit' where id in ${sql([fake, mine])}`
  for (const id of [fake, mine]) await approveNow(id)
  await seedNeeder({ needs: ['ai'] })
  const p = await seedNeeder()
  await find()
  assert.deepEqual((await sql`select person_id from intros where state = 'asked'`).map((r) => Number(r.person_id)), [p])
})

test('matching stops when its time is up, and goes on in the next run', db, async () => {
  await seedPerson()
  await seedNeeder()
  assert.deepEqual(await findMatches(NOW, 0), { made: [], dropped: 0 })
  assert.equal((await find()).made.length, 1)
})

test('only people who were asked count towards the first ten', db, async () => {
  await ownerIsDone(OWNER_CHECKS - 1)
  for (const state of ['found', 'dropped'] as const) for (let i = 0; i < OWNER_CHECKS; i++) await seedIntro(await seedPerson({ builds: 'design' }), await seedPerson({ builds: 'design' }), state, later(NOW, -60), { byHand: true })
  await seedPerson()
  await seedNeeder()
  await find()
  assert.deepEqual(await dueEmails(), [])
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
  for (const who of [{}, { xUserId: 'x-else' }]) assert.deepEqual(await lookAndPair(who, f, p, NOW), { error: NOT_YOU })
  const r = await lookAndPair(owner, f, p, NOW)
  assert.ok('code' in r)
  const [row] = await sql`select * from intros`
  assert.deepEqual([row.state, row.by_hand, row.need, row.asked_at], ['found', true, null, null], 'something else is no need anyone stated')
  for (const [a, b] of [[f, p], [p, f], [f, f], [f, 9999], [f, 1.5], [f, await seedPerson({ off: true })], [await seedPerson({ off: true }), f], [f, await seedPerson({ x: null, confirmed: false })]]) assert.ok('error' in (await lookAndPair(owner, a, b, NOW)), `${a} ${b}`)
  for (const state of ['found', 'asked', 'yes', 'paid', 'introduced', 'dropped'] as const) {
    await resetKitForTests()
    const busy = await seedPerson()
    for (let i = 0; i < FOUNDER_OPEN; i++) await seedIntro(busy, await seedPerson(), state, NOW)
    const r = await lookAndPair(owner, busy, await seedPerson(), NOW)
    if (state === 'introduced' || state === 'dropped') assert.ok('code' in r, state)
    else assert.match((r as { error: string }).error, /3 intros open/, state)
  }
})

test('a pair made by hand claims only a need the person stated', db, async () => {
  const f = await seedPerson({ builds: 'security' })
  const need = async (p: number) => {
    const r = await lookAndPair(owner, f, p, NOW)
    assert.ok('code' in r)
    return (await sql`select need from intros where code = ${r.code}`)[0].need
  }
  assert.equal(await need(await seedPerson({ needs: ['ai'] })), null)
  assert.equal(await need(await seedPerson({ needs: ['ai', 'security'] })), 'security')
})

test('pairing waits its turn, by hand and by itself, and then counts what is there', db, async () => {
  const f = await seedPerson()
  for (let i = 0; i < FOUNDER_OPEN - 1; i++) await seedIntro(f, await seedPerson({ builds: 'design' }), 'yes', NOW)
  const [a, b] = [await seedPerson({ builds: 'design' }), await seedNeeder()]
  const third = (tx: Tx) => tx`insert into intros (code, founder_id, person_id, by_hand, price_cents) values ('aaaaaaaaaa', ${f}, ${a}, true, 40000)`
  const byHand = await whileHeld('people', () => lookAndPair(owner, f, b, NOW), third)
  assert.match((byHand as { error: string }).error, /3 intros open/)
  await sql`delete from intros where code = 'aaaaaaaaaa'`
  assert.deepEqual(await whileHeld('people', () => findMatches(NOW), third), { made: [], dropped: 0 })
})

test('of founders with as many open, the one matched longest ago is next, and one never matched before that', db, async () => {
  const [a, b, c] = [await seedPerson(), await seedPerson(), await seedPerson()]
  // Ended, so nobody has any open. a was matched last, b before that, c never.
  await seedIntro(a, await seedPerson({ builds: 'design' }), 'no', later(NOW, -20))
  await seedIntro(b, await seedPerson({ builds: 'design' }), 'no', later(NOW, -30))
  for (let i = 0; i < 4; i++) await seedNeeder()
  await find()
  assert.deepEqual((await pairs()).slice(2).map((p) => p[0]), [c, b, a, c])
  // A match made a moment ago, in the same run, is the latest of all.
  await resetKitForTests()
  const [d, e] = [await seedPerson(), await seedPerson()]
  await seedIntro(e, await seedPerson({ builds: 'design' }), 'yes', later(NOW, -1))
  for (let i = 0; i < 2; i++) await seedNeeder()
  await find()
  assert.deepEqual((await pairs()).slice(1).map((p) => p[0]), [d, e])
})

test('fewest open comes before longest ago', db, async () => {
  const [a, b] = [await seedPerson(), await seedPerson()]
  await seedIntro(a, await seedPerson({ builds: 'design' }), 'yes', later(NOW, -5))
  await seedIntro(b, await seedPerson({ builds: 'design' }), 'no', later(NOW, -1))
  await seedNeeder()
  await find()
  assert.deepEqual((await pairs()).at(-1)?.[0], b)
})

test('turns hold across everything a person needs', db, async () => {
  const [a, b] = [await seedPerson({ builds: 'growth' }), await seedPerson({ builds: 'security' })]
  await seedNeeder({ needs: ['security', 'growth'] })
  await find()
  assert.deepEqual((await pairs()).map((p) => p[0]), [a], 'neither was matched before: who joined first')
  await seedNeeder({ needs: ['growth', 'security'] })
  await find()
  assert.deepEqual((await pairs()).map((p) => p[0]), [a, b])
})

test('a pair waiting for the owner is dropped once it stops being true, and frees both places', db, async () => {
  const cases: [string, (f: number, p: number) => Promise<unknown>][] = [
    ['the need', (_, p) => sql`update intro_people set needs = '{ai}' where id = ${p}`],
    ['the kind', (_, p) => sql`update intro_people set kind = 'ai' where id = ${p}`],
    ['what they build', (f) => sql`update intro_people set builds = 'ai' where id = ${f}`],
    ['who they want to meet', (f) => sql`update intro_people set meets = '{shops}' where id = ${f}`],
    ['the person stopped', () => stop('p@example.com')],
    ['the founder stopped', () => stop('F@example.com')],
  ]
  for (const [what, change] of cases) {
    for (const byHand of [false, true]) {
      await resetKitForTests()
      const [f, p] = [await seedPerson({ email: 'f@example.com' }), await seedNeeder({ email: 'p@example.com' })]
      const code = await seedIntro(f, p, 'found', NOW, { byHand })
      assert.equal((await find()).dropped, 0)
      await change(f, p)
      const goes = !byHand || what.includes('stopped')
      assert.equal((await find()).dropped, goes ? 1 : 0, what)
      const [row] = await sql`select state, ended_at from intros where code = ${code}`
      assert.deepEqual([row.state, row.ended_at], goes ? ['dropped', NOW] : ['found', null], what)
    }
  }
  await resetKitForTests()
  const [f, p] = [await seedPerson({ builds: 'ai' }), await seedNeeder()]
  await seedIntro(f, p, 'found', NOW)
  const next = await seedPerson()
  assert.equal((await find()).made.length, 1)
  assert.deepEqual((await pairs())[1], [next, p])
})

test('years of history take no long time, and never hold everyone else up', db, async () => {
  const kinds = '{founders,crypto,developers,ai,marketing,shops}'
  const fields = '{devtools,ai,security,finance,growth,hiring,design}'
  const kind = (n: string) => `('${kinds}'::text[])[1 + (${n}) % 6]`
  const field = (n: string) => `('${fields}'::text[])[1 + (${n}) % 7]`
  // People of every sort, and then the worst case: everyone fits everyone.
  for (const row of [`${kind('n')}, array[${kind('n / 6')}, ${kind('n / 6 + 1')}], ${field('n')}, array[${field('n / 7')}, ${field('n / 7 + 3')}]`, "'ai', array['ai'], 'ai', array['ai']"]) {
    await resetKitForTests()
    await sql.unsafe(`insert into intro_people (x_user_id, name, kind, meets, builds, needs, site, email, created_at)
      select 'x-' || n, 'Person ' || n, ${row}, 'https://site.example', 'n' || n || '@example.com', timestamptz '2026-01-01' + n * interval '1 minute' from generate_series(1, 4000) n`)
    await sql`insert into intros (code, founder_id, person_id, state, need, price_cents, found_at, asked_at, answered_at)
      select translate(lpad(n::text, 10, '0'), '0189', 'abcd'), 1 + n % 4000, 1 + (n + 1 + n / 4000) % 4000, 'no', 'ai', 40000, t, t, t
      from generate_series(0, 7999) n, lateral (select timestamptz '2026-03-01' + n * interval '1 minute' as t) x`
    let longest = 0
    let before = performance.now()
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - before)
      before = performance.now()
    }, 1)
    const start = performance.now()
    // A timer left running keeps the whole run from ending.
    const { made } = await find().finally(() => clearInterval(beat))
    const took = performance.now() - start
    assert.ok(made.length > 3000, `${made.length} made`)
    assert.ok(took < 2000, `took ${Math.round(took)} ms`)
    assert.ok(longest < 200, `held everyone up for ${Math.round(longest)} ms`)
  }
})

test('a founder the owner turned away gets no new intros, and what was asked goes on', db, async () => {
  const f = await seedPerson({ needs: ['ai'] })
  const [a, b, c] = [await seedNeeder(), await seedNeeder({ builds: 'design' }), await seedPerson({ kind: 'shops', meets: ['founders'], builds: 'ai' })]
  const codes = [await seedIntro(f, a, 'found', NOW), await seedIntro(f, b, 'asked', NOW), await seedIntro(c, f, 'found', NOW, { need: 'ai' })]
  const states = async () => Object.fromEntries((await sql`select code, state from intros`).map((r) => [r.code, r.state]))
  await seedIntro(f, await seedPerson({ builds: 'design' }), 'introduced', NOW)
  const before = await states()
  for (const who of [{}, { xUserId: 'x-else' }]) assert.deepEqual(await turnAway(who, f, true, NOW), { error: NOT_YOU })
  assert.deepEqual(await turnAway(owner, 9999999, true, NOW), { error: 'Pick someone.' })
  assert.deepEqual(await states(), before)
  assert.deepEqual(await turnAway(owner, f, true, NOW), { ok: true })
  assert.deepEqual(await states(), { ...before, [codes[0]]: 'dropped', [codes[2]]: 'dropped' })
  assert.deepEqual(await dueEmails(), [], 'they are told nothing')
  await seedNeeder()
  const other = await seedPerson({ kind: 'other', builds: 'other' })
  assert.deepEqual((await find(later(NOW, 30))).made, [])
  assert.deepEqual(await lookAndPair(owner, f, other, NOW), { error: 'You turned one of them away.' })
  assert.deepEqual(await lookAndPair(owner, other, f, NOW), { error: 'You turned one of them away.' })
  assert.deepEqual(await turnAway(owner, f, false, NOW), { ok: true })
  assert.equal((await states())[codes[0]], 'dropped')
  assert.equal((await find(later(NOW, 30))).made.length, 1)
})
test('a question that comes back to the owner after they turned the founder away is dropped', db, async () => {
  const f = await seedPerson()
  const code = await seedIntro(f, await seedNeeder(), 'asked', NOW)
  await turnAway(owner, f, true, NOW)
  assert.deepEqual(await askLater(code), { ok: true })
  assert.equal((await find()).dropped, 1)
})

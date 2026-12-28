import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { listCallPeople } from './list'
import { MAX_WANTS, SEARCHES_PER_MINUTE, WANTS_PER_HOUR, deleteWantEmail, findCallPeople, savedWants, saveWant, type Asker } from './wants'

const run = isTestDb()
const db = { skip: !run }

async function add(handle: string, o: { on?: boolean; live?: boolean; price?: number; roles?: string[]; name?: string; bio?: string; followers?: number } = {}) {
  await sql`insert into creators (x_user_id, handle, handle_lc, name, bio, x_followers, live, call_on, call_price, call_roles, call_for)
    values (${'x-' + handle}, ${handle}, ${handle.toLowerCase()}, ${o.name ?? handle}, ${o.bio ?? null}, ${o.followers ?? 100}, ${o.live ?? true}, ${o.on ?? true},
      ${o.price ?? 100}, ${o.roles ?? ['founder']}, '{advice}')`
}
const found = async (p: Parameters<typeof listCallPeople>[0]) => (await listCallPeople(p)).map((c) => c.handle)
/** A search within the limits. */
async function find(p: Parameters<typeof findCallPeople>[0], w: Asker) {
  const r = await findCallPeople(p, w)
  assert.ok(!('error' in r), JSON.stringify(r))
  return r
}
const wants = async () => (await sql`select wants, email, x_user_id from call_wants order by id`).map((w) => [w.wants, w.email, w.x_user_id])
let ips = 0
/** A fresh address per test: the limits live in memory. */
const who = () => ({ ip: `10.0.0.${++ips}` })

beforeEach(async () => {
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

test('only people with calls on are listed; a post creator with none is not', db, async () => {
  await add('on', { followers: 5000 })
  await add('off', { on: false })
  await add('notlive', { live: false })
  await sql`insert into creators (x_user_id, handle, handle_lc, live, price_post) values ('p', 'poster', 'poster', true, 100)`
  assert.deepEqual(await listCallPeople(), [
    { handle: 'on', name: 'on', avatarUrl: null, bio: null, price: 100, roles: ['founder'], for: ['advice'], notFor: [], followers: 5000 },
  ])
})

test('most followed first, then by handle', db, async () => {
  await add('b', { followers: 10 })
  await add('a', { followers: 10 })
  await add('c', { followers: 9000 })
  assert.deepEqual(await found({}), ['c', 'a', 'b'])
})

test('filters: role, highest price, and an unknown role is ignored', db, async () => {
  await add('inv', { roles: ['investor', 'founder'], price: 500, followers: 2 })
  await add('des', { roles: ['designer'], price: 50, followers: 1 })
  assert.deepEqual(await found({ role: 'investor' }), ['inv'])
  assert.deepEqual(await found({ maxPrice: 499 }), ['des'])
  assert.deepEqual(await found({ role: 'investor', maxPrice: 100 }), [])
  assert.deepEqual(await found({ role: 'wizard' }), ['inv', 'des'])
})

test('every word typed must match the name, handle, bio or role; filler words and plurals do not get in the way', db, async () => {
  await add('zed_ops', { name: 'Zed Example', bio: 'Runs payments (AI) at a bank', roles: ['operator'], followers: 2 })
  await add('ivy', { name: 'Ivy Sample', bio: 'Seed cheques, email first', roles: ['investor'], followers: 1 })
  for (const [q, want] of [
    ['investors', ['ivy']], ['a seed investor', ['ivy']], ['ZED', ['zed_ops']], ['@zed_ops', ['zed_ops']], ['sample ivy', ['ivy']],
    ['ai', ['zed_ops']], ['seed operator', []], ['payments, bank', ['zed_ops']], ['someone who runs payments', ['zed_ops']],
    ['', ['zed_ops', 'ivy']], ['   ', ['zed_ops', 'ivy']], ['%', ['zed_ops', 'ivy']], ['the', ['zed_ops', 'ivy']],
    ["' or 1=1", []], ['.*', ['zed_ops', 'ivy']], ['I want to meet a person who can help with payments', ['zed_ops']], ['banks', ['zed_ops']], ['looking for operators', ['zed_ops']], ['zed%', ['zed_ops']], ['a\0zed', ['zed_ops']],
  ] as const) assert.deepEqual(await found({ q }), want, q)
  assert.deepEqual(await found({ q: 7 as never }), ['zed_ops', 'ivy'])
})

test('simple plurals find the singular, and at most 8 words count', db, async () => {
  await add('co', { bio: 'Built a company, coach and box maker. one two three four five six seven' })
  for (const q of ['companies', 'coaches', 'boxes', 'makers', 'company', 'coach']) assert.deepEqual(await found({ q }), ['co'], q)
  assert.deepEqual(await found({ q: 'one two three four five six seven company nothere' }), ['co'])
  assert.deepEqual(await found({ q: 'one two three four five six seven nothere' }), [])
})

test('a parked account is not listed under a handle that is now someone else', db, async () => {
  await add('taken')
  await sql`update creators set handle_lc = '~' || x_user_id`
  assert.deepEqual(await listCallPeople(), [])
})

test('the name is the one their page shows, and search finds it', db, async () => {
  await add('noname')
  await sql`update creators set name = null`
  assert.equal((await listCallPeople())[0].name, 'noname')
  await sql`insert into x_profiles (x_user_id, handle_lc, name, fetched_at) values ('x-noname', 'noname', 'Quilla Sample', now())`
  assert.equal((await listCallPeople({ q: 'quilla' }))[0].name, 'Quilla Sample')
})

test('a search nobody fits is saved; one that finds someone, or types nothing, is not', db, async () => {
  await add('ivy', { roles: ['investor'] })
  const w = who()
  const hit = await find({ q: 'investor' }, w)
  assert.deepEqual([hit.people.length, hit.saved], [1, false])
  assert.deepEqual(await find({ role: 'designer' }, w), { people: [], saved: false })
  assert.deepEqual(await find({ q: '  head of   growth\nat a bank ' }, { ...w, xUserId: 'x-f' }), { people: [], saved: true })
  assert.deepEqual(await wants(), [['head of growth at a bank', null, 'x-f']])
})

test('an email left after the search joins the row it made, else it is a new one', db, async () => {
  const w = who()
  await find({ q: 'Head of growth' }, w)
  assert.deepEqual(await saveWant({ text: 'head of growth', email: ' me@Example.COM ' }, w), { ok: true })
  assert.deepEqual(await wants(), [['Head of growth', 'me@example.com', null]])
  // Someone else's email never replaces it.
  await saveWant({ text: 'head of growth', email: 'you@example.com' }, w)
  assert.equal((await wants()).length, 2)
  // A signed-in person's email is never put on a signed-out row, or the other way round.
  await find({ q: 'cfo' }, w)
  await saveWant({ text: 'cfo', email: 'me@example.com' }, { ...w, xUserId: 'x-f' })
  assert.deepEqual((await wants()).slice(2), [['cfo', null, null], ['cfo', 'me@example.com', 'x-f']])
})

test('text that is blank, too long or has no letters, and a bad email, are refused and cost nothing', db, async () => {
  const w = who()
  for (let i = 0; i < WANTS_PER_HOUR + 5; i++)
    for (const bad of [{ text: '' }, { text: ' ?! ' }, { text: 'x'.repeat(MAX_WANTS + 1) }, { text: 'cfo', email: 'nope' }, { text: 3 as never }]) assert.ok('error' in (await saveWant(bad, w)), JSON.stringify(bad))
  assert.deepEqual(await saveWant({ text: 'x'.repeat(MAX_WANTS) }, w), { ok: true })
  assert.deepEqual(await saveWant({ text: 'a\0b', email: '' }, w), { ok: true })
  assert.equal((await wants()).length, 2)
})

test('saving is limited per address and per person; the search still answers', db, async () => {
  const w = who()
  for (let i = 0; i < WANTS_PER_HOUR; i++) assert.equal((await find({ q: `nobody ${i}` }, w)).saved, true)
  assert.deepEqual(await find({ q: 'one more' }, w), { people: [], saved: false })
  assert.ok('error' in (await saveWant({ text: 'one more' }, w)))
  assert.equal((await find({ q: 'one more' }, who())).saved, true)
  // The same person from new addresses each time (or from an assistant, with none).
  for (let i = 0; i < WANTS_PER_HOUR; i++) assert.deepEqual(await saveWant({ text: 'cfo' }, { ...who(), xUserId: 'x-many' }), { ok: true })
  assert.ok('error' in (await saveWant({ text: 'cfo' }, { ip: null, xUserId: 'x-many' })))
  assert.equal((await wants()).length, 2 * WANTS_PER_HOUR + 1)
})

test('a search emptied only by the role or price is not saved, and answers with who fits the words', db, async () => {
  await add('ivy', { roles: ['investor'], price: 500 })
  const w = who()
  for (const p of [{ maxPrice: 100 }, { role: 'designer' }, { role: 'designer', maxPrice: 100 }]) {
    const r = await find({ q: 'investor', ...p }, w)
    assert.deepEqual([r.people, r.saved, r.instead?.map((x) => x.handle)], [[], false, ['ivy']])
  }
  assert.equal((await find({ q: 'investor', role: 'investor' }, w)).instead, undefined)
  assert.equal((await find({ q: 'cfo', maxPrice: 100 }, w)).saved, true)
  assert.deepEqual((await wants()).map((x) => x[0]), ['cfo'])
})

test('searching is limited a minute, per address', db, async () => {
  const w = who()
  for (let i = 0; i < SEARCHES_PER_MINUTE; i++) await find({}, w)
  assert.ok('error' in (await findCallPeople({}, w)))
  await find({}, who())
})

test('a failed save still answers, and logs only the error name', db, async (t) => {
  const log = t.mock.method(console, 'error', () => {})
  await sql`alter table call_wants rename to call_wants_gone`
  try {
    assert.deepEqual(await find({ q: 'secret words' }, who()), { people: [], saved: false })
  } finally {
    await sql`alter table call_wants_gone rename to call_wants`
  }
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [['calls: want not saved PostgresError']])
})

test('the owner reads saved searches newest first, with a count and emails, and can delete an email', db, async () => {
  const before = process.env.KIT_OWNER_X_IDS
  process.env.KIT_OWNER_X_IDS = 'x-owner'
  try {
    const w = who()
    await saveWant({ text: 'CFO', email: 'a@example.com' }, w)
    await saveWant({ text: 'cfo', email: 'B@example.com' }, w)
    await saveWant({ text: 'cfo' }, w)
    await saveWant({ text: 'designer', email: 'a@example.com' }, w)
    await sql`update call_wants set at = now() - interval '1 day' where lower(wants) = 'cfo'`
    const all = (await savedWants('x-owner'))!
    assert.deepEqual(all.map((x) => [x.wants, x.count, x.emails]), [['designer', 1, ['a@example.com']], ['cfo', 3, ['B@example.com', 'a@example.com']]])
    assert.ok(all[0].lastAt instanceof Date && all[0].lastAt > all[1].lastAt)
    assert.equal((await savedWants('x-owner', 1))!.length, 1)
    for (const other of ['x-f', '', null]) {
      assert.equal(await savedWants(other), null)
      assert.ok('error' in (await deleteWantEmail(other, 'a@example.com')))
    }
    assert.deepEqual(await deleteWantEmail('x-owner', ' A@Example.com '), { ok: true, removed: 2 })
    assert.deepEqual((await savedWants('x-owner'))!.map((x) => [x.wants, x.count, x.emails]), [['designer', 1, []], ['cfo', 3, ['B@example.com']]])
    assert.deepEqual(await deleteWantEmail('x-owner', ''), { ok: true, removed: 0 })
  } finally {
    if (before === undefined) delete process.env.KIT_OWNER_X_IDS
    else process.env.KIT_OWNER_X_IDS = before
  }
})

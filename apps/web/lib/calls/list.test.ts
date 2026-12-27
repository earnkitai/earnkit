import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { listCallPeople } from './list'
import { MAX_WANTS, WANTS_PER_HOUR, findCallPeople, saveWant } from './wants'

const run = isTestDb()
const db = { skip: !run }

async function add(handle: string, o: { on?: boolean; live?: boolean; price?: number; roles?: string[]; name?: string; bio?: string; followers?: number } = {}) {
  await sql`insert into creators (x_user_id, handle, handle_lc, name, bio, x_followers, live, call_on, call_price, call_roles, call_for)
    values (${'x-' + handle}, ${handle}, ${handle.toLowerCase()}, ${o.name ?? handle}, ${o.bio ?? null}, ${o.followers ?? 100}, ${o.live ?? true}, ${o.on ?? true},
      ${o.price ?? 100}, ${o.roles ?? ['founder']}, '{advice}')`
}
const found = async (p: Parameters<typeof listCallPeople>[0]) => (await listCallPeople(p)).map((c) => c.handle)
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
    ["' or 1=1", []], ['.*', ['zed_ops', 'ivy']], ['zed%', ['zed_ops']], ['a\0zed', ['zed_ops']],
  ] as const) assert.deepEqual(await found({ q }), want, q)
  assert.deepEqual(await found({ q: 7 as never }), ['zed_ops', 'ivy'])
})

test('a search nobody fits is saved; one that finds someone, or types nothing, is not', db, async () => {
  await add('ivy', { roles: ['investor'] })
  const w = who()
  const hit = await findCallPeople({ q: 'investor' }, w)
  assert.deepEqual([hit.people.length, hit.saved], [1, false])
  assert.deepEqual(await findCallPeople({ role: 'designer' }, w), { people: [], saved: false })
  assert.deepEqual(await findCallPeople({ q: '  head of   growth\nat a bank ' }, { ...w, xUserId: 'x-f' }), { people: [], saved: true })
  assert.deepEqual(await wants(), [['head of growth at a bank', null, 'x-f']])
})

test('an email left after the search joins the row it made, else it is a new one', db, async () => {
  const w = who()
  await findCallPeople({ q: 'Head of growth' }, w)
  assert.deepEqual(await saveWant({ text: 'head of growth', email: ' me@Example.COM ' }, w), { ok: true })
  assert.deepEqual(await wants(), [['Head of growth', 'me@example.com', null]])
  // Someone else's email never replaces it.
  await saveWant({ text: 'head of growth', email: 'you@example.com' }, w)
  assert.equal((await wants()).length, 2)
  // A signed-in person's email is never put on a signed-out row, or the other way round.
  await findCallPeople({ q: 'cfo' }, w)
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
  for (let i = 0; i < WANTS_PER_HOUR; i++) assert.equal((await findCallPeople({ q: `nobody ${i}` }, w)).saved, true)
  assert.deepEqual(await findCallPeople({ q: 'one more' }, w), { people: [], saved: false })
  assert.ok('error' in (await saveWant({ text: 'one more' }, w)))
  assert.equal((await findCallPeople({ q: 'one more' }, who())).saved, true)
  // The same person from new addresses each time (or from an assistant, with none).
  for (let i = 0; i < WANTS_PER_HOUR; i++) assert.deepEqual(await saveWant({ text: 'cfo' }, { ...who(), xUserId: 'x-many' }), { ok: true })
  assert.ok('error' in (await saveWant({ text: 'cfo' }, { ip: null, xUserId: 'x-many' })))
  assert.equal((await wants()).length, 2 * WANTS_PER_HOUR + 1)
})

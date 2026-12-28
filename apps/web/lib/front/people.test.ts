import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import type { CallPerson } from '../calls/list'
import { CALLS_HOME_MIN, forgetFrontPeopleForTests, frontPeople, isCallsHome, pickFront } from './people'

const person = (n: number, more: Partial<CallPerson> = {}): CallPerson => ({
  handle: `person${n}`, name: `Person${n} Example`, avatarUrl: `/fixtures/${n}.png`, bio: `Bio ${n}`,
  price: 100 * n, roles: ['founder'], for: ['pitch', 'feedback', 'advice'], notFor: [], followers: null, ...more,
})
const people = (n: number) => Array.from({ length: n }, (_, i) => person(i + 1))

beforeEach(() => {
  forgetFrontPeopleForTests()
  delete process.env.KIT_HOME_CACHE_MS
})

test('the calls page is the home page from five people on, and KIT_CALLS_HOME overrides', () => {
  assert.equal(CALLS_HOME_MIN, 5)
  assert.deepEqual([0, 1, 4, 5, 6].map((n) => isCallsHome(n, undefined)), [false, false, false, true, true])
  assert.equal(isCallsHome(0, 'on'), true)
  assert.equal(isCallsHome(0, ' ON '), true)
  assert.equal(isCallsHome(50, 'off'), false)
  for (const other of ['', 'yes', 'auto']) assert.deepEqual([isCallsHome(4, other), isCallsHome(5, other)], [false, true], other)
})

test('many visits read the list once, and a second read only comes after the time is up', async () => {
  let reads = 0
  const read = async () => (reads++, people(5))
  const all = await Promise.all(Array.from({ length: 20 }, () => frontPeople(read)))
  await frontPeople(read)
  assert.equal(reads, 1)
  assert.ok(all.every((p) => p.length === 5))
  process.env.KIT_HOME_CACHE_MS = '0'
  forgetFrontPeopleForTests()
  await frontPeople(read)
  await frontPeople(read)
  assert.equal(reads, 3)
})

test('a failed read keeps who was known, and with nobody known the page is just emptier', async (t) => {
  t.mock.method(console, 'error', () => {})
  process.env.KIT_HOME_CACHE_MS = '0'
  const down = async (): Promise<CallPerson[]> => { throw new Error('down') }
  assert.deepEqual(await frontPeople(down), [])
  await frontPeople(async () => people(5))
  assert.equal((await frontPeople(down)).length, 5)
})

test('a slow read shows who was known after a second, and the new list once it is there', async () => {
  process.env.KIT_HOME_CACHE_MS = '0'
  await frontPeople(async () => people(5))
  let arrive = (_: CallPerson[]) => {}
  const slow = () => new Promise<CallPerson[]>((r) => { arrive = r })
  process.env.KIT_HOME_CACHE_MS = '60000'
  assert.equal((await frontPeople(slow)).length, 5)
  arrive(people(7))
  await new Promise((r) => setImmediate(r))
  assert.equal((await frontPeople(slow)).length, 7)
})

test('0, 1, 2, 5 and many people: fewer cards, never a made-up one, nobody twice in a list', () => {
  const none = pickFront([])
  assert.deepEqual(none, { star: null, list: [], towers: [] })
  for (const [n, list, towers] of [[1, 1, 1], [2, 2, 2], [5, 3, 4], [40, 3, 4]]) {
    const all = people(n)
    const got = pickFront(all)
    assert.equal(got.list.length, list)
    assert.equal(got.towers.length, towers)
    for (const set of [got.list, got.towers]) {
      assert.equal(new Set(set.map((p) => p.handle)).size, set.length)
      for (const p of set) assert.ok(all.some((x) => x.handle === p.handle && x.name === p.name))
    }
    assert.equal(got.star!.handle, got.list[0].handle)
  }
})

test('someone with a photo and a bio comes before someone without, and otherwise the order stays', () => {
  const got = pickFront([person(1, { avatarUrl: null }), person(2, { bio: null }), person(3), person(4)])
  assert.deepEqual(got.towers.map((p) => p.handle), ['person3', 'person4', 'person2', 'person1'])
})

test('what a person says about themselves: the first line of the bio, else their roles; the price as money', () => {
  const [a, b] = pickFront([person(1, { bio: '\n Builds bridges \nand more', price: 12500 }), person(2, { bio: ' ', roles: ['founder', 'investor'] })]).list
  assert.equal(a.line, 'Builds bridges')
  assert.equal(a.price, '$12,500')
  assert.equal(a.first, 'Person1')
  assert.equal(b.line, 'Founder and investor')
})

test('only named fields go to the browser', () => {
  const extra = { ...person(1), call_link: 'https://cal.com/secret', email: 'a@b.co' } as CallPerson
  assert.doesNotMatch(JSON.stringify(pickFront([extra])), /secret|a@b\.co/)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filledIn, introPath, type Filled } from './intro-link'
import { MAX_OTHER } from './intro-terms'

/** What the page reads from a path of ours. */
const read = (path: string): Filled => {
  const q = new URL(path, 'http://x').searchParams
  return filledIn(Object.fromEntries([...new Set(q.keys())].map((k) => [k, q.getAll(k).length > 1 ? q.getAll(k) : q.get(k)!])))
}
const there = (a: Parameters<typeof introPath>[0]) => read(introPath(a))

test('the choices go through as they are, by label, key, one or many', () => {
  assert.deepEqual(there({ meet: ['Crypto founders', 'developer'], kind: 'startup founders', builds: 'a security tool', needs: ['Marketing', 'dev tools'] }), {
    meets: ['crypto', 'developers'], kind: 'founders', builds: 'security', needs: ['growth', 'devtools'], other: {},
  })
  assert.equal(introPath({ meet: ['Developers'], builds: 'AI tools' }), '/intro?meet=developers&build=ai')
})

test('what we have no choice for becomes their own words', () => {
  assert.deepEqual(there({ meet: ['Dentists', 'Crypto founders', 'Vets & "nurses"'], kind: 'Consultant', builds: 'Booking software', needs: ['An accountant'] }), {
    meets: ['other', 'crypto'], kind: 'other', builds: 'other', needs: ['other'], other: { meets: 'Dentists, Vets & "nurses"', kind: 'Consultant', builds: 'Booking software', needs: 'An accountant' },
  })
})

test('nothing is left out as an answer: only an empty list of needs says there are none', () => {
  assert.deepEqual(there({ meet: ['Developers'] }), { meets: ['developers'], other: {} })
  assert.deepEqual(there({ meet: ['Developers'], needs: [] }), { meets: ['developers'], needs: [], other: {} })
  assert.deepEqual(there({ meet: ['Developers'], needs: ['nothing'] }).needs, [])
  // Words that say nothing leave the question open.
  assert.deepEqual(there({ meet: ['Something else', '...'], kind: ' ', builds: 'other' }), { other: {} })
})

test('own words are short, on one line, and hold nothing invisible', () => {
  const long = 'word '.repeat(40)
  const { other } = there({ meet: [long], builds: `a\u202Eb\nc\u0000 <b>${'x'.repeat(20)} ${'y'.repeat(200)}` })
  assert.ok(other!.meets!.length <= MAX_OTHER)
  assert.ok(other!.meets!.endsWith('word'))
  assert.match(other!.builds!, /^ab c <b>x{20}$/)
  assert.ok(other!.builds!.length <= MAX_OTHER)
  // Nor half a character.
  assert.ok(there({ meet: ['a' + '😀'.repeat(60)] }).other!.meets!.isWellFormed())
})

test('at most three, once each, also in a path we did not make', () => {
  assert.deepEqual(there({ meet: ['Developers', 'developers', 'AI teams', 'Online stores', 'Startup founders'] }).meets, ['developers', 'ai', 'shops'])
  assert.deepEqual(read('/intro?meet=developers&meet=ai&meet=shops&meet=founders&you=__proto__&build=constructor&need=none&need=ai'), {
    meets: ['developers', 'ai', 'shops'], kind: 'other', builds: 'other', needs: ['ai'], other: { kind: '__proto__', builds: 'constructor' },
  })
  assert.deepEqual(filledIn({}), { other: {} })
  assert.ok(read(`/intro?${'meet=zz&'.repeat(500)}`).other!.meets!.length <= MAX_OTHER)
})

test('the old pill of the home page still says who, and "someone else" asks for the words', () => {
  assert.deepEqual(filledIn({ meet: 'shops' }), { meets: ['shops'], other: {} })
  assert.deepEqual(filledIn({ meet: 'other' }), { other: {} })
})

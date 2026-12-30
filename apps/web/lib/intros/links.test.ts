import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { authSecret, signSession, verifySession } from '../auth/session'
import { addressKey, readLink, signLink } from './links'

const NOW = new Date('2027-01-01T00:00:00Z')
const DAY = 86_400_000
const CODE = 'abcdefgh23'

const MAIL = 'Ana@example.com'

const KEY = addressKey(MAIL)

test('a link opens what it was signed for, and holds no address', () => {
  assert.deepEqual(readLink(signLink({ kind: 'intro', personId: 7, code: CODE, email: MAIL }, NOW), NOW), { kind: 'intro', personId: 7, code: CODE, address: KEY })
  for (const kind of ['person', 'waiting', 'off'] as const) {
    const t = signLink({ kind, personId: 7, email: 'ANA@example.com' }, NOW)
    assert.deepEqual(readLink(t, NOW), { kind, personId: 7, code: null, address: KEY })
    assert.doesNotMatch(t, /ana|example/i)
  }
})

test('a changed link opens nothing', () => {
  const t = signLink({ kind: 'intro', personId: 7, code: CODE, email: MAIL }, NOW)
  const at = `${NOW.getTime() / 1000}`
  const wrong = [
    t.replace('.7.', '.8.'), t.replace(CODE, 'abcdefgh24'), t.replace('intro', 'person'), t.replace('intro', 'waiting'), t.replace(at, `${Number(at) + 5}`), t.replace(KEY, addressKey('eve@example.com')),
    t.slice(0, -1), `${t}A`, t.slice(0, t.lastIndexOf('.') + 1), '', 'x', '.....', 'a'.repeat(500), null, undefined,
  ]
  for (const w of wrong) assert.equal(readLink(w, NOW), null, String(w))
})

test('each kind lasts as long as it says', () => {
  const at = (kind: 'intro' | 'person' | 'typed' | 'waiting' | 'off', days: number) => readLink(signLink({ kind, personId: 7, code: CODE, email: MAIL }, NOW), new Date(NOW.getTime() + days * DAY))
  assert.ok(at('intro', 30) && !at('intro', 30.01))
  assert.ok(at('person', 30) && !at('person', 30.01))
  assert.ok(at('typed', 30) && !at('typed', 30.01))
  assert.ok(at('waiting', 1 / 24) && !at('waiting', 1.01 / 24))
  assert.ok(at('off', 5000))
  assert.equal(at('off', -1), null, 'not signed in the future')
})

test('an emailed person link can not be made into one for a typed code', () => {
  const l = signLink({ kind: 'person', personId: 7, email: MAIL }, NOW)
  assert.equal(readLink(l.replace(/^person/, 'typed'), NOW), null)
})
test('without a time given, the clock is lib/clock.ts', () => {
  const t = signLink({ kind: 'person', personId: 7, email: MAIL })
  try {
    process.env.KIT_NOW_OFFSET_MS = String(31 * DAY)
    assert.equal(readLink(t), null)
    assert.ok(readLink(signLink({ kind: 'person', personId: 7, email: MAIL })))
  } finally {
    delete process.env.KIT_NOW_OFFSET_MS
  }
})

test('nothing signed for another purpose is a link, and a link is no session', () => {
  const body = `person.7..${KEY}.${NOW.getTime() / 1000}`
  assert.equal(readLink(`${body}.${createHmac('sha256', authSecret()).update(body).digest('base64url')}`, NOW), null)
  assert.equal(readLink(signSession({ xUserId: '7', handle: 'a' }, NOW.getTime()), NOW), null)
  assert.equal(verifySession(signLink({ kind: 'person', personId: 7, email: MAIL }, NOW), NOW.getTime()), null)
})

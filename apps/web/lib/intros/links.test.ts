import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { authSecret, signSession, verifySession } from '../auth/session'
import { addressKey, readLink, signLink } from './links'

const NOW = Date.UTC(2027, 0, 1)
const DAY = 86_400_000
const CODE = 'abcdefgh23'

const MAIL = 'Ana@example.com'

test('a link opens what it was signed for', () => {
  const none = { code: null, address: null }
  assert.deepEqual(readLink(signLink({ kind: 'intro', personId: 7, code: CODE }, NOW), NOW), { ...none, kind: 'intro', personId: 7, code: CODE })
  assert.deepEqual(readLink(signLink({ kind: 'person', personId: 7 }, NOW), NOW), { ...none, kind: 'person', personId: 7 })
  assert.deepEqual(readLink(signLink({ kind: 'confirm', personId: 7, email: MAIL }, NOW), NOW), { ...none, kind: 'confirm', personId: 7, address: addressKey(MAIL) })
  assert.deepEqual(readLink(signLink({ kind: 'off', personId: 7, email: MAIL }, NOW), NOW), { ...none, kind: 'off', personId: 7, address: addressKey('ana@example.com') })
  assert.doesNotMatch(signLink({ kind: 'confirm', personId: 7, email: MAIL }, NOW), /ana|example/i, 'no address in a URL')
})

test('a changed link opens nothing', () => {
  const t = signLink({ kind: 'intro', personId: 7, code: CODE }, NOW)
  const wrong = [
    t.replace('.7.', '.8.'), t.replace(CODE, 'abcdefgh24'), t.replace('intro', 'person'), t.replace(`${NOW / 1000}`, `${NOW / 1000 + 5}`),
    t.slice(0, -1), `${t}A`, t.slice(0, t.lastIndexOf('.') + 1), '', 'x', '....', 'a'.repeat(500), null, undefined,
  ]
  for (const w of wrong) assert.equal(readLink(w, NOW), null, String(w))
})

test('each kind lasts as long as it says', () => {
  const at = (kind: 'person' | 'confirm' | 'off', days: number) => readLink(signLink(kind === 'person' ? { kind, personId: 7 } : { kind, personId: 7, email: MAIL }, NOW), NOW + days * DAY)
  const intro = (days: number) => readLink(signLink({ kind: 'intro', personId: 7, code: CODE }, NOW), NOW + days * DAY)
  assert.ok(intro(30) && !intro(30.01))
  assert.ok(at('person', 30) && !at('person', 30.01))
  assert.ok(at('confirm', 7) && !at('confirm', 7.01))
  assert.ok(at('off', 5000))
  assert.equal(at('off', -1), null, 'not signed in the future')
})

test('nothing signed for another purpose is a link, and a link is no session', () => {
  const body = `person.7..${NOW / 1000}`
  assert.equal(readLink(`${body}.${createHmac('sha256', authSecret()).update(body).digest('base64url')}`, NOW), null)
  assert.equal(readLink(signSession({ xUserId: '7', handle: 'a' }, NOW), NOW), null)
  assert.equal(verifySession(signLink({ kind: 'person', personId: 7 }, NOW), NOW), null)
})

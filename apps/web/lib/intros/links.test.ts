import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { authSecret, signSession, verifySession } from '../auth/session'
import { readLink, signLink } from './links'

const NOW = Date.UTC(2027, 0, 1)
const DAY = 86_400_000
const CODE = 'abcdefgh23'

test('a link opens what it was signed for', () => {
  assert.deepEqual(readLink(signLink({ kind: 'intro', personId: 7, code: CODE }, NOW), NOW), { kind: 'intro', personId: 7, code: CODE })
  for (const kind of ['person', 'confirm', 'off'] as const) assert.deepEqual(readLink(signLink({ kind, personId: 7 }, NOW), NOW), { kind, personId: 7, code: null })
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
  const at = (kind: 'person' | 'confirm' | 'off', days: number) => readLink(signLink({ kind, personId: 7 }, NOW), NOW + days * DAY)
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

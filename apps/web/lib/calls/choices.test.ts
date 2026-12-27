import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CALL_NOT_FOR, CALL_ROLES, CALL_TOPICS } from '../formats'
import { NOT_FOR_LABEL, NO_PICKS, PRICE_PICKS, ROLE_LABEL, TOPIC_LABEL, TOPIC_LINE, askPath, lastStep, priceDigits, readPicks, shownNotFor, toProfile, toggle } from './choices'

test('nothing is picked for them: no role, no topic and no price, whatever they said they are', () => {
  assert.deepEqual(NO_PICKS, { roles: [], for: [], notFor: null, price: '', other: false })
  for (const r of CALL_ROLES) {
    const p = toProfile({ ...NO_PICKS, roles: [r] })
    assert.ok(Number.isNaN(p.price), 'no price is refused on the server, never filled in')
    assert.deepEqual(p.notFor, r === 'investor' ? ['fundraising'] : [])
  }
})

test('Not for follows the roles until they touch it, then it is theirs', () => {
  assert.deepEqual(shownNotFor({ ...NO_PICKS, roles: ['investor'] }), ['fundraising'])
  assert.deepEqual(shownNotFor({ ...NO_PICKS, roles: ['investor'], notFor: [] }), [])
  assert.deepEqual(shownNotFor({ ...NO_PICKS, roles: ['founder'], notFor: ['tokens'] }), ['tokens'])
})

test('a third role replaces the one picked first; a second tap takes one off', () => {
  assert.deepEqual(toggle(['founder', 'creator'], 'investor', 2), ['creator', 'investor'])
  assert.deepEqual(toggle(['founder', 'creator'], 'founder', 2), ['creator'])
  assert.deepEqual(toggle(['pitch', 'advice'], 'hiring'), ['pitch', 'advice', 'hiring'])
})

test('a step opens only when the ones before it have a pick; Not for can be empty', () => {
  assert.equal(lastStep(NO_PICKS), 1)
  assert.equal(lastStep({ ...NO_PICKS, roles: ['founder'] }), 2)
  assert.equal(lastStep({ ...NO_PICKS, roles: ['founder'], for: ['pitch'] }), 4)
})

test('picks come back as they were left, and anything unknown is dropped', () => {
  const p = { roles: ['investor' as const], for: ['pitch' as const], notFor: [], price: '275', other: true }
  assert.deepEqual(readPicks(JSON.stringify(p)), p)
  assert.deepEqual(readPicks(JSON.stringify({ roles: ['boss', 'founder', 'founder', 'creator', 'investor'], for: 'pitch', notFor: ['x'], price: 200 })), {
    roles: ['founder', 'creator'], for: [], notFor: [], price: '', other: false,
  })
  assert.equal(readPicks(JSON.stringify({ price: '275' })).other, true, 'a price with no pill shows in the field')
  assert.equal(readPicks(JSON.stringify({ price: '200' })).other, false)
  for (const bad of [null, '', '{', 'null', '7']) assert.deepEqual(readPicks(bad), NO_PICKS, String(bad))
})

test('a typed price keeps its digits', () => {
  assert.equal(priceDigits('$1,250'), '1250')
  assert.equal(priceDigits('12345678'), '123456')
  assert.equal(priceDigits('abc'), '')
})

test('every choice has its words: short, no em dash, and never what someone is worth or a customer', () => {
  const words = [...CALL_ROLES.map((r) => ROLE_LABEL[r]), ...CALL_TOPICS.flatMap((t) => [TOPIC_LABEL[t], TOPIC_LINE[t]]), ...CALL_NOT_FOR.map((n) => NOT_FOR_LABEL[n])]
  for (const w of words) assert.ok(w && w.length <= 60 && !/\u2014|\bworth\b|customer/i.test(w), w)
  assert.deepEqual([...PRICE_PICKS], [50, 100, 200, 350, 500])
  assert.equal(askPath('Maya_Builds'), '/@Maya_Builds/ask')
})

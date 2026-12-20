import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clientIp, makeLimiter } from './rate-limit'

test('rate limit: 20 per minute per key, then blocked, then resets', () => {
  const allow = makeLimiter(20, 60_000)
  const t0 = 1_000_000
  for (let i = 0; i < 20; i++) assert.equal(allow('a', t0 + i), true)
  assert.equal(allow('a', t0 + 100), false)
  assert.equal(allow('b', t0 + 100), true)
  assert.equal(allow('a', t0 + 60_001), true)
})

test('rate limit: map is capped; new keys are limited when full, allowed after expiry', () => {
  const allow = makeLimiter(20, 60_000, 3)
  const t0 = 1_000_000
  assert.equal(allow('a', t0), true)
  assert.equal(allow('b', t0), true)
  assert.equal(allow('c', t0), true)
  assert.equal(allow('d', t0 + 1), false)
  assert.equal(allow('a', t0 + 2), true) // known keys still counted normally
  assert.equal(allow('d', t0 + 60_001), true) // sweep frees room
})

test('clientIp: x-real-ip first, else right-most x-forwarded-for, else local', () => {
  assert.equal(clientIp(new Headers({ 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '1.2.3.4, 5.6.7.8' })), '9.9.9.9')
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': ' 1.2.3.4 , 10.0.0.1 ' })), '10.0.0.1')
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': '1.2.3.4' })), '1.2.3.4')
  assert.equal(clientIp(new Headers()), 'local')
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': '', 'x-real-ip': ' ' })), 'local')
})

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

test('clientIp: first x-forwarded-for hop, else local', () => {
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': ' 1.2.3.4 , 10.0.0.1' })), '1.2.3.4')
  assert.equal(clientIp(new Headers()), 'local')
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': '' })), 'local')
})

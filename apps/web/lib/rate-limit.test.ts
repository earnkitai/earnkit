import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actsPerMinute, allowColdLookup, clientIp, makeLimiter, pastesPerHour } from './rate-limit'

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

test('rate limit: with evict, a full table drops the oldest key and never blocks a new one', () => {
  const allow = makeLimiter(1, 60_000, 2, { evict: true })
  const t0 = 1_000_000
  assert.equal(allow('a', t0), true)
  assert.equal(allow('b', t0 + 10), true)
  // a's window restarts, so b is now the oldest.
  assert.equal(allow('a', t0 + 60_001), true)
  assert.equal(allow('c', t0 + 60_005), true)
  assert.equal(allow('a', t0 + 60_006), false)
  assert.equal(allow('c', t0 + 60_006), false)
  assert.equal(allow('b', t0 + 60_007), true)
})

test('clientIp: right-most x-forwarded-for first; a client-sent x-real-ip never wins', () => {
  assert.equal(clientIp(new Headers({ 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '1.2.3.4, 5.6.7.8' })), '5.6.7.8')
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': ' 1.2.3.4 , 10.0.0.1 ' })), '10.0.0.1')
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': '1.2.3.4' })), '1.2.3.4')
  assert.equal(clientIp(new Headers({ 'x-real-ip': '9.9.9.9' })), '9.9.9.9')
  assert.equal(clientIp(new Headers()), 'local')
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': '', 'x-real-ip': '9.9.9.9' })), 'local')
})

test('clientIp: IPv6 is keyed by its /64; IPv4-mapped forms are the IPv4 address', () => {
  const ip = (v: string) => clientIp(new Headers({ 'x-forwarded-for': v }))
  assert.equal(ip('2001:db8:11:5::1'), '2001:db8:11:5::/64')
  assert.equal(ip('2001:0db8:0011:0005:ffff:2:3:4'), '2001:db8:11:5::/64')
  assert.equal(ip('[2001:db8::1]'), '2001:db8:0:0::/64')
  for (const v of ['::ffff:10.11.5.78', '::ffff:a0b:54e', '0:0:0:0:0:ffff:a0b:54e', '::ffff:0:a0b:54e']) assert.equal(ip(v), '10.11.5.78', v)
})

test('allowColdLookup: 10 cold lookups per IP per 24h, then reset', () => {
  const t0 = 5_000_000_000
  for (let i = 0; i < 10; i++) assert.equal(allowColdLookup('ip-a', t0 + i), true)
  assert.equal(allowColdLookup('ip-a', t0 + 3_600_000), false)
  assert.equal(allowColdLookup('ip-b', t0 + 3_600_000), true)
  assert.equal(allowColdLookup('ip-a', t0 + 86_400_001), true)
})

test('pastesPerHour: 10, and always 10 in production', () => {
  assert.equal(pastesPerHour({}), 10)
  for (const bad of ['', '0', '-5', 'x', '1.5']) assert.equal(pastesPerHour({ KIT_PASTE_PER_HOUR: bad }), 10, bad)
  assert.equal(pastesPerHour({ KIT_PASTE_PER_HOUR: '100', NODE_ENV: 'development' }), 100)
  assert.equal(pastesPerHour({ KIT_PASTE_PER_HOUR: '100', NODE_ENV: 'production' }), 10)
})

test('actsPerMinute: 20, and always 20 in production', () => {
  assert.equal(actsPerMinute({}), 20)
  assert.equal(actsPerMinute({ KIT_ACT_PER_MINUTE: 'x' }), 20)
  assert.equal(actsPerMinute({ KIT_ACT_PER_MINUTE: '200', NODE_ENV: 'development' }), 200)
  assert.equal(actsPerMinute({ KIT_ACT_PER_MINUTE: '200', NODE_ENV: 'production' }), 20)
})

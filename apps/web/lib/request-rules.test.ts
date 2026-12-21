import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canRequest, ruleLine } from './request-rules'

test('anyone passes, even with nothing known', () => {
  assert.deepEqual(canRequest({ verified: null, followers: null }, { kind: 'anyone' }), { ok: true })
})

test('verified refuses false, asks to sign in again on null, passes true', () => {
  assert.deepEqual(canRequest({ verified: false, followers: 5 }, { kind: 'verified' }, 'maya'), { error: 'Only verified X accounts can request @maya.' })
  assert.deepEqual(canRequest({ verified: null, followers: 5 }, { kind: 'verified' }, 'maya'), { error: 'Sign in with X again so we can check your account.' })
  assert.deepEqual(canRequest({ verified: true, followers: 5 }, { kind: 'verified' }, 'maya'), { ok: true })
})

test('min followers: 999 refused, 1000 passes, null asks to sign in again', () => {
  const rule = { kind: 'min_followers', min: 1000 } as const
  assert.deepEqual(canRequest({ verified: false, followers: 999 }, rule, 'maya'), { error: '@maya takes requests from accounts with 1,000+ followers.' })
  assert.deepEqual(canRequest({ verified: false, followers: 1000 }, rule, 'maya'), { ok: true })
  assert.deepEqual(canRequest({ verified: false, followers: null }, rule, 'maya'), { error: 'Sign in with X again so we can check your account.' })
})

test('ruleLine', () => {
  assert.equal(ruleLine({ kind: 'anyone' }), null)
  assert.equal(ruleLine({ kind: 'verified' }), 'Verified X accounts only')
  assert.equal(ruleLine({ kind: 'min_followers', min: 1000 }), '1,000+ followers')
})

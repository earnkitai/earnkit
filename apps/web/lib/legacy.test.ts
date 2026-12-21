import { test } from 'node:test'
import assert from 'node:assert/strict'
import { legacyRewrites, xCallbackTarget, OAUTH_COOKIE_NAME } from './legacy'
import { OAUTH_COOKIE } from './auth/x-oauth'

test('cookie name matches the sign-in cookie', () => assert.equal(OAUTH_COOKIE_NAME, OAUTH_COOKIE))

const O = 'http://old.railway.internal:8080'

test('legacyRewrites: unset or blank adds nothing', () => {
  assert.deepEqual(legacyRewrites({}).fallback, [])
  assert.deepEqual(legacyRewrites({ KIT_LEGACY_ORIGIN: '  ' }).fallback, [])
})

test('legacyRewrites: set gives one fallback catch-all, trailing slash trimmed, nothing before files', () => {
  const r = legacyRewrites({ KIT_LEGACY_ORIGIN: `${O}/` })
  assert.deepEqual(r.fallback, [{ source: '/:path*', destination: `${O}/:path*` }])
  assert.deepEqual(r.beforeFiles, [])
  assert.deepEqual(r.afterFiles, [])
})

const COOKIE = JSON.stringify({ state: 'st1', nonce: 'n', next: '/claim' })

test('xCallbackTarget: cookie state equal to ?state stays with the new app (plain or URL-encoded cookie)', () => {
  assert.equal(xCallbackTarget({ KIT_LEGACY_ORIGIN: O }, COOKIE, '?code=a&state=st1'), null)
  assert.equal(xCallbackTarget({ KIT_LEGACY_ORIGIN: O }, encodeURIComponent(COOKIE), '?code=a&state=st1'), null)
})

test('xCallbackTarget: a cookie whose state differs goes to the old app', () => {
  assert.equal(xCallbackTarget({ KIT_LEGACY_ORIGIN: O }, COOKIE, '?code=a&state=other'), `${O}/x/callback?code=a&state=other`)
  assert.equal(xCallbackTarget({ KIT_LEGACY_ORIGIN: O }, COOKIE, '?code=a'), `${O}/x/callback?code=a`)
  assert.equal(xCallbackTarget({ KIT_LEGACY_ORIGIN: O }, 'not json', '?state=st1'), `${O}/x/callback?state=st1`)
  assert.equal(xCallbackTarget({ KIT_LEGACY_ORIGIN: O }, JSON.stringify({ state: '' }), '?state='), `${O}/x/callback?state=`)
})

test('xCallbackTarget: legacy env unset stays with the new app', () => {
  assert.equal(xCallbackTarget({}, undefined, '?code=a&state=b'), null)
  assert.equal(xCallbackTarget({}, COOKIE, '?code=a&state=other'), null)
})

test('xCallbackTarget: no cookie and env set goes to the old app with the query intact', () => {
  assert.equal(xCallbackTarget({ KIT_LEGACY_ORIGIN: O }, undefined, '?code=a%20b&state=s&x=1'), `${O}/x/callback?code=a%20b&state=s&x=1`)
})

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

test('xCallbackTarget: new cookie present stays with the new app', () => {
  assert.equal(xCallbackTarget({ KIT_LEGACY_ORIGIN: O }, true, '?code=a&state=b'), null)
})

test('xCallbackTarget: legacy env unset stays with the new app', () => {
  assert.equal(xCallbackTarget({}, false, '?code=a&state=b'), null)
})

test('xCallbackTarget: neither cookie nor env stays with the new app', () => {
  assert.equal(xCallbackTarget({}, false, ''), null)
})

test('xCallbackTarget: no cookie and env set goes to the old app with the query intact', () => {
  assert.equal(xCallbackTarget({ KIT_LEGACY_ORIGIN: O }, false, '?code=a%20b&state=s&x=1'), `${O}/x/callback?code=a%20b&state=s&x=1`)
})

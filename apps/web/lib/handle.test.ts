import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normaliseHandle } from './handle'

test('normaliseHandle cases', () => {
  assert.equal(normaliseHandle('@Maya_Builds '), 'maya_builds')
  assert.equal(normaliseHandle('https://x.com/maya_builds'), 'maya_builds')
  assert.equal(normaliseHandle('x.com/maya_builds/status/1'), 'maya_builds')
  assert.equal(normaliseHandle('https://twitter.com/Maya_Builds?s=20'), 'maya_builds')
  assert.equal(normaliseHandle('maya_builds'), 'maya_builds')
  assert.equal(normaliseHandle(''), null)
  assert.equal(normaliseHandle('   '), null)
  assert.equal(normaliseHandle('@'), null)
  assert.equal(normaliseHandle('abcdefghijklmnop'), null)
  assert.equal(normaliseHandle('abcdefghijklmno'), 'abcdefghijklmno')
  assert.equal(normaliseHandle('maya builds'), null)
  assert.equal(normaliseHandle('maya-builds'), null)
  assert.equal(normaliseHandle('@@maya'), null)
  assert.equal(normaliseHandle('x.com/'), null)
  for (const w of ['home','explore','search','i','intent','settings','notifications','messages','compose','login','signup','tos','privacy','share','hashtag']) {
    assert.equal(normaliseHandle('x.com/' + w), null, w)
    assert.equal(normaliseHandle('@' + w.toUpperCase()), null, w)
  }
})

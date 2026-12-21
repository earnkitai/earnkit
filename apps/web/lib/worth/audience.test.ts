import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audience } from './audience'
import { p90 } from './worth'

const ok = { followers: 10_000, typicalReach: 1200, engagement: 0.01, reachP90: 3000 }

test('real: all three checks pass', () => {
  const a = audience(ok)
  assert.equal(a.verdict, 'real')
  assert.deepEqual(a.checks.map((c) => [c.key, c.ok]), [['views', true], ['engagement', true], ['steady', true]])
  assert.equal(a.checks[0].label, '12% of followers see a typical post')
  assert.equal(a.checks[1].label, '1% engage')
  assert.equal(a.checks[2].label, 'Steady, not one viral post')
})

test('200k followers and 800 reach is inflated (views fails)', () => {
  const a = audience({ ...ok, followers: 200_000, typicalReach: 800, reachP90: 1000 })
  assert.equal(a.verdict, 'inflated')
  assert.equal(a.checks.find((c) => c.key === 'views')?.ok, false)
})

test('low engagement is inflated', () => {
  const a = audience({ ...ok, engagement: 0.001 })
  assert.equal(a.verdict, 'inflated')
  assert.equal(a.checks.find((c) => c.key === 'engagement')?.ok, false)
})

test('p90 at 20x the median is inflated (steady fails)', () => {
  const a = audience({ ...ok, reachP90: 24_000 })
  assert.equal(a.verdict, 'inflated')
  assert.equal(a.checks.find((c) => c.key === 'steady')?.ok, false)
})

test('thresholds are inclusive', () => {
  assert.equal(audience({ followers: 1000, typicalReach: 20, engagement: 0.002, reachP90: 160 }).verdict, 'real')
})

test('any null input is unknown with no checks', () => {
  for (const k of ['followers', 'typicalReach', 'engagement', 'reachP90'] as const) {
    const a = audience({ ...ok, [k]: null })
    assert.equal(a.verdict, 'unknown')
    assert.equal(a.checks.length, 0)
  }
})

test('zero followers or zero reach is unknown, not a crash', () => {
  assert.equal(audience({ ...ok, followers: 0 }).verdict, 'unknown')
  assert.equal(audience({ ...ok, typicalReach: 0 }).verdict, 'unknown')
})

test('labels never contain an em dash', () => {
  for (const p of [ok, { ...ok, followers: 200_000 }]) {
    for (const c of audience(p).checks) assert.ok(!c.label.includes('\u2014'))
  }
})

test('p90 of impressions', () => {
  assert.equal(p90([]), null)
  assert.equal(p90([100]), 100)
  assert.equal(p90(Array.from({ length: 20 }, (_, i) => (i + 1) * 100)), 1810)
})

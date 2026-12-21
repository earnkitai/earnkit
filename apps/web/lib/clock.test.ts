import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { now } from './clock'

const env = process.env as Record<string, string | undefined>
const saved = { offset: env.KIT_NOW_OFFSET_MS, node: env.NODE_ENV }
afterEach(() => {
  for (const [k, v] of [['KIT_NOW_OFFSET_MS', saved.offset], ['NODE_ENV', saved.node]] as const) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
})

const near = (d: Date, ms: number) => Math.abs(d.getTime() - ms) < 1000

test('clock: no offset is the real time', () => {
  delete env.KIT_NOW_OFFSET_MS
  assert.ok(near(now(), Date.now()))
})

test('clock: KIT_NOW_OFFSET_MS moves time outside production', () => {
  env.KIT_NOW_OFFSET_MS = String(48 * 3600_000)
  assert.ok(near(now(), Date.now() + 48 * 3600_000))
  env.KIT_NOW_OFFSET_MS = '-60000'
  assert.ok(near(now(), Date.now() - 60000))
})

test('clock: the offset is ignored in production or when not a finite number', () => {
  env.KIT_NOW_OFFSET_MS = String(48 * 3600_000)
  env.NODE_ENV = 'production'
  assert.ok(near(now(), Date.now()))
  delete env.NODE_ENV
  for (const bad of ['abc', 'Infinity', 'NaN']) {
    env.KIT_NOW_OFFSET_MS = bad
    assert.ok(near(now(), Date.now()))
  }
})

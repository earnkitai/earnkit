import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getProvider } from './provider'
import { fixtureProvider } from './fixture'
import { realProvider } from './real'

function withEnv(env: Record<string, string | undefined>, fn: () => void) {
  const prev: Record<string, string | undefined> = {}
  for (const k of Object.keys(env)) prev[k] = process.env[k]
  try {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete (process.env as Record<string, string | undefined>)[k]
      else (process.env as Record<string, string | undefined>)[k] = v
    }
    fn()
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete (process.env as Record<string, string | undefined>)[k]
      else (process.env as Record<string, string | undefined>)[k] = v
    }
  }
}

test('getProvider: the X fixture runs only outside production', () => {
  withEnv({ KIT_FIXTURE_X: '1', NODE_ENV: 'test' }, () => assert.equal(getProvider(), fixtureProvider))
  withEnv({ KIT_FIXTURE_X: '1', NODE_ENV: 'production' }, () => assert.equal(getProvider(), realProvider))
  withEnv({ KIT_FIXTURE_X: undefined, NODE_ENV: 'test' }, () => assert.equal(getProvider(), realProvider))
})

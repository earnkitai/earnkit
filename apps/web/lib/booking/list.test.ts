import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { liveCreatorCount } from './list'

const run = isTestDb()
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test' }
const saved = process.env.KIT_OWNER_X_IDS

beforeEach(async () => {
  process.env.KIT_OWNER_X_IDS = 'fx-owner, fx-owner2'
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  if (saved === undefined) delete process.env.KIT_OWNER_X_IDS
  else process.env.KIT_OWNER_X_IDS = saved
  if (run) await sql.end()
})

test('liveCreatorCount counts live creators, not owners and not hidden ones', db, async () => {
  const add = (x: string, live: boolean) => sql`insert into creators (x_user_id, handle, handle_lc, name, live) values (${x}, ${x}, ${x}, ${x}, ${live})`
  for (let i = 0; i < 9; i++) await add(`fx-c${i}`, true)
  await add('fx-owner', true)
  await add('fx-owner2', true)
  await add('fx-hidden', false)
  assert.equal(await liveCreatorCount(), 9)
  await add('fx-c9', true)
  assert.equal(await liveCreatorCount(), 10)
  delete process.env.KIT_OWNER_X_IDS
  assert.equal(await liveCreatorCount(), 12)
})

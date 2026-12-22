import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { liveCreatorCount, requestsToYou, yourRequests } from './list'
import { seedRequest } from './test-seed'
import { act } from './store'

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

test('the two lists: requests to you and your requests, every state from the first request, newest first', db, async () => {
  const add = async (x: string) => Number((await sql`insert into creators (x_user_id, handle, handle_lc, name, live) values (${x}, ${x}, ${x}, ${x}, true) returning id`)[0].id)
  const maya = await add('fx-maya')
  const tom = await add('fx-tom')
  const now = new Date()
  const a = await seedRequest({ creatorId: maya, founderId: tom, now })
  const b = await seedRequest({ creatorId: maya, founderId: tom, now: new Date(now.getTime() + 1000) })
  await act(b.code, { xUserId: 'fx-maya' }, 'decline', { reason: 'Not a fit' }, now)
  const toYou = await requestsToYou('fx-maya', now)
  assert.deepEqual(toYou.map((r) => [r.code, r.state, r.person.handle]), [[b.code, 'declined', 'fx-tom'], [a.code, 'requested', 'fx-tom']])
  assert.equal(toYou[1].by?.getTime(), a.replyBy?.getTime())
  assert.equal(toYou[0].by, null)
  assert.equal(toYou[1].priceCents, 54000)
  const yours = await yourRequests('fx-tom', now)
  assert.equal(yours.length, 2)
  assert.equal(yours[0].person.handle, 'fx-maya')
  assert.deepEqual(await yourRequests('fx-maya', now), [])
  assert.deepEqual(await requestsToYou('fx-tom', now), [])
})

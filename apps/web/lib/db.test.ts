import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sql, migrate } from './db'
import { isTestDb, assertTestDb, dropKitForTests, resetKitForTests } from './test-db'

const runDb = isTestDb()

test('guard accepts only a local earnkit_test or earnkit_test_<suffix> database', () => {
  assert.equal(isTestDb('postgresql://localhost:5432/earnkit_test'), true)
  assert.equal(isTestDb('postgresql://localhost:5432/earnkit_test?x=1'), true)
  assert.equal(isTestDb('postgresql://earnkit_test:pw@prod.example.com/prod'), false)
  assert.equal(isTestDb('postgresql://h/prod?db=earnkit_test'), false)
  assert.equal(isTestDb('postgresql://h/earnkit_test_prod'), false)
  assert.equal(isTestDb('postgresql://localhost:5432/earnkit_test_v703'), true)
  assert.equal(isTestDb('postgresql://127.0.0.1:5432/earnkit_test_b2'), true)
  // The name pattern alone is not enough: a remote host never passes.
  assert.equal(isTestDb('postgresql://db.example.com:5432/earnkit_test'), false)
  assert.equal(isTestDb('postgresql://db.example.com:5432/earnkit_test_prod'), false)
  assert.equal(isTestDb('postgresql://localhost:5432/earnkit_test-x'), false)
  assert.equal(isTestDb(null), false)
  assert.equal(isTestDb('not a url'), false)
  assert.throws(() => assertTestDb('postgresql://h/prod'))
})

test('migrate is idempotent', { skip: !runDb }, async () => {
  await dropKitForTests()
  assert.deepEqual(await migrate(), ['001_kit.sql', '002_x_misses.sql', '003_x_profiles_handle.sql', '004_payout_name.sql', '005_refresh_attempted_at.sql', '006_x_spend_day.sql', '007_bookings.sql', '008_operator_txs.sql', '009_payout_via.sql', '010_audience.sql', '011_notifications.sql', '012_request_first.sql', '013_request_rules.sql', '014_offers.sql', '015_lock_on_yes.sql'])
  assert.deepEqual(await migrate(), [])
  // Each file is idempotent on its own too (re-running 007 or 008 changes nothing).
  for (const f of ['007_bookings.sql', '008_operator_txs.sql', '009_payout_via.sql', '010_audience.sql', '011_notifications.sql', '012_request_first.sql', '013_request_rules.sql', '014_offers.sql', '015_lock_on_yes.sql']) await sql.unsafe(readFileSync(new URL(`../db/migrations/${f}`, import.meta.url), 'utf8'))
  for (const t of ['creators', 'x_profiles', 'x_spend', 'x_spend_day', 'x_misses', 'events', 'migrations', 'bookings', 'booking_events', 'go_clicks', 'operator_txs', 'notifications']) {
    const [r] = await sql`select to_regclass(${'kit.' + t}) as t`
    assert.equal(r.t, t)
  }
  await resetKitForTests()
})

test('concurrent migrate calls do not race', { skip: !runDb }, async () => {
  await dropKitForTests()
  const out = await Promise.all([migrate(), migrate(), migrate()])
  assert.equal(out.flat().length, 15)
})

after(async () => {
  if (runDb) await sql.end()
})

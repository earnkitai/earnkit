import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { sql, migrate } from './db'

const hasDb = Boolean(process.env.DATABASE_URL)

test('migrate is idempotent', { skip: !hasDb }, async () => {
  await sql`drop schema if exists kit cascade`
  assert.deepEqual(await migrate(), ['001_kit.sql'])
  assert.deepEqual(await migrate(), [])
  const [row] = await sql`select to_regclass('kit.creators') as t`
  assert.equal(row.t, 'creators')
  for (const t of ['x_profiles', 'x_spend', 'events', 'migrations']) {
    const [r] = await sql`select to_regclass(${'kit.' + t}) as t`
    assert.equal(r.t, t)
  }
})

after(async () => {
  if (hasDb) await sql.end()
})

import { migrate, sql } from '../lib/db'
import { assertTestDb, resetKitForTests } from '../lib/test-db'

assertTestDb()
try {
  await migrate()
  await resetKitForTests()
} finally {
  await sql.end()
}

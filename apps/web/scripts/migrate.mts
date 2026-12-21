import { migrate, sql } from '../lib/db'

try {
  const applied = await migrate()
  console.log(applied.length ? `applied: ${applied.join(', ')}` : 'up to date')
} finally {
  await sql.end()
}

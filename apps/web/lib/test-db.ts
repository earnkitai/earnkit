import { sql } from './db'

/** Truncates kit tables (not kit.migrations). Refuses unless DATABASE_URL is the test database. */
export async function resetKitForTests(): Promise<void> {
  if (!process.env.DATABASE_URL?.includes('earnkit_test')) {
    throw new Error('resetKitForTests refuses to run outside earnkit_test')
  }
  const tables = await sql`
    select tablename from pg_tables where schemaname = 'kit' and tablename <> 'migrations'`
  if (tables.length === 0) return
  const list = tables.map((t) => `kit."${t.tablename}"`).join(', ')
  await sql.unsafe(`truncate ${list} restart identity cascade`)
}

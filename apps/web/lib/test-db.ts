import { sql } from './db'

/** True only when the URL's database name is exactly earnkit_test. */
export function isTestDb(url: string | null | undefined = process.env.DATABASE_URL): boolean {
  if (!url) return false
  try {
    return new URL(url).pathname === '/earnkit_test'
  } catch {
    return false
  }
}

export function assertTestDb(url: string | undefined = process.env.DATABASE_URL): void {
  if (!isTestDb(url)) throw new Error('refusing: DATABASE_URL is not the earnkit_test database')
}

/** Drops schema kit entirely (tests only). */
export async function dropKitForTests(): Promise<void> {
  assertTestDb()
  await sql`drop schema if exists kit cascade`
}

/** Truncates kit tables (not kit.migrations). */
export async function resetKitForTests(): Promise<void> {
  assertTestDb()
  const tables = await sql`
    select tablename from pg_tables where schemaname = 'kit' and tablename <> 'migrations'`
  if (tables.length === 0) return
  const list = tables.map((t) => `kit."${t.tablename}"`).join(', ')
  await sql.unsafe(`truncate ${list} restart identity cascade`)
}

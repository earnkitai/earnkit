import { sql } from './db'

/** True only for a database named earnkit_test, or earnkit_test_v703 (the private copy of the v7.0.3 build). */
export function isTestDb(url: string | null | undefined = process.env.DATABASE_URL): boolean {
  if (!url) return false
  try {
    return /^\/earnkit_test(_v703)?$/.test(new URL(url).pathname)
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

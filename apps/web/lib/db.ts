import postgres from 'postgres'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

type Sql = ReturnType<typeof postgres>

let client: Sql | undefined

function getClient(): Sql {
  if (!client) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL is not set')
    client = postgres(url, {
      max: 5,
      onnotice: () => {},
      connection: { search_path: 'kit' },
    })
  }
  return client
}

// Lazy: nothing connects (or throws) until first use, so `next build` works without a DB.
export const sql = new Proxy(function () {} as unknown as Sql, {
  apply: (_t, _this, args) => (getClient() as any)(...args),
  get: (_t, prop) => {
    if (prop === 'then' || typeof prop === 'symbol') return undefined
    const c = getClient() as any
    const v = c[prop]
    return typeof v === 'function' ? v.bind(c) : v
  },
}) as Sql

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations')

/** Applies pending migrations in name order. Returns the file names applied this run. */
export async function migrate(): Promise<string[]> {
  // One reserved connection holds an advisory lock so concurrent boots cannot race.
  const lock = await sql.reserve()
  try {
    await lock`select pg_advisory_lock(hashtext('kit.migrate'))`
    await sql`create schema if not exists kit`
    await sql`create table if not exists kit.migrations (name text primary key, applied_at timestamptz not null default now())`
    const done = new Set((await sql`select name from kit.migrations`).map((r) => r.name as string))
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()
    const applied: string[] = []
    for (const f of files) {
      if (done.has(f)) continue
      const body = readFileSync(join(migrationsDir, f), 'utf8')
      await sql.begin(async (tx) => {
        await tx.unsafe(body)
        await tx`insert into kit.migrations (name) values (${f})`
      })
      applied.push(f)
    }
    return applied
  } finally {
    await lock`select pg_advisory_unlock(hashtext('kit.migrate'))`.catch(() => {})
    lock.release()
  }
}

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

let operatorClient: Sql | undefined

/**
 * A separate 2-connection pool for kit.operator_txs (lib/chain/outbox.ts). The outbox commits its rows
 * while a booking transaction holds a main-pool connection, so sharing the main pool could exhaust it
 * (every connection held by a booking waiting for one more) and hang.
 */
function getOperatorClient(): Sql {
  if (!operatorClient) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL is not set')
    // lock_timeout (ms): no outbox query waits more than 5s for a lock (55P03, "Busy" to the person).
    operatorClient = postgres(url, { max: 2, onnotice: () => {}, connection: { search_path: 'kit', lock_timeout: 5000 } })
  }
  return operatorClient
}

/** Ends both pools (sql.end() calls this). */
async function endAll(opts?: { timeout?: number }) {
  await Promise.all([client?.end(opts), operatorClient?.end(opts)])
}

function lazy(get: () => Sql, end: boolean): Sql {
  return new Proxy(function () {} as unknown as Sql, {
    apply: (_t, _this, args) => (get() as any)(...args),
    get: (_t, prop) => {
      if (prop === 'then' || typeof prop === 'symbol') return undefined
      if (end && prop === 'end') return endAll
      const c = get() as any
      const v = c[prop]
      return typeof v === 'function' ? v.bind(c) : v
    },
  }) as Sql
}

// Lazy: nothing connects (or throws) until first use, so `next build` works without a DB.
export const sql = lazy(getClient, true)
export const operatorSql = lazy(getOperatorClient, false)

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations')

/** Postgres looks for a deadlock after a second, and the one it stops may be someone's action: a migration gives up first. */
const LOCK_WAIT_MS = 500
const LOCK_TRIES = 20

/** Runs a migration again when it could not get its locks: the live site keeps going, and the migration waits its turn. */
async function withLocks(run: () => Promise<unknown>): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await run()
      return
    } catch (e) {
      const code = (e as { code?: string }).code
      if ((code !== '55P03' && code !== '40P01') || i >= LOCK_TRIES) throw e
      await new Promise((r) => setTimeout(r, 500))
    }
  }
}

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
      await withLocks(() =>
        sql.begin(async (tx) => {
          await tx.unsafe(`set local lock_timeout = '${LOCK_WAIT_MS}ms'`)
          await tx.unsafe(body)
          await tx`insert into kit.migrations (name) values (${f})`
        }),
      )
      applied.push(f)
    }
    return applied
  } finally {
    await lock`select pg_advisory_unlock(hashtext('kit.migrate'))`.catch(() => {})
    lock.release()
  }
}

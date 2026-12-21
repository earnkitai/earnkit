import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { insertRequest } from './store'
import { newCode } from './code'
import { followGo, ipHash } from './go'

const run = isTestDb()
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test' }
const LINK = 'https://draftbase.app/launch?ref=earnkit'
const savedSecret = process.env.KIT_AUTH_SECRET

async function booking(link: string | null): Promise<{ id: number; goCode: string | null }> {
  const [c] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values (${'fx-maya' + newCode()}, 'maya', ${'maya' + newCode()}, 'Maya') returning id`
  const [f] = await sql`insert into creators (x_user_id, handle, handle_lc, name) values (${'fx-tom' + newCode()}, 'tom', ${'tom' + newCode()}, 'Tom') returning id`
  const b = await insertRequest({ code: newCode(), creatorId: Number(c.id), founderId: Number(f.id), format: 'post', brief: 'Hi', link, mustTag: null, priceCents: 18000, preferredAt: new Date(Date.now() + 10 * 86_400_000) })
  // v7.2 writes no go_code (Task 8 removes /go); a v7.1 row's code is seeded here so the redirect stays covered.
  const goCode = link ? newCode() : null
  await sql`update bookings set go_code = ${goCode} where id = ${b.id}`
  return { id: b.id, goCode }
}
const clicks = async (id: number) => Number((await sql`select clicks from bookings where id = ${id}`)[0].clicks ?? 0)

beforeEach(async () => {
  process.env.KIT_AUTH_SECRET = 'test-secret-for-go-links-0123456789'
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  if (savedSecret === undefined) delete process.env.KIT_AUTH_SECRET
  else process.env.KIT_AUTH_SECRET = savedSecret
  if (run) await sql.end()
})

test('ipHash is sha256(ip + secret), hex, and never the IP', () => {
  const h = ipHash('203.0.113.9')
  assert.match(h, /^[0-9a-f]{64}$/)
  assert.ok(!h.includes('203'))
  assert.notEqual(h, ipHash('203.0.113.10'))
  process.env.KIT_AUTH_SECRET = 'another-secret-0123456789abcdef'
  assert.notEqual(h, ipHash('203.0.113.9'))
})

test('/go/<code>: the stored link; the same IP counts once a day; raw IPs are never stored', db, async () => {
  const b = await booking(LINK)
  const t = new Date('2026-12-21T10:00:00Z')
  assert.equal(await followGo(b.goCode!, '203.0.113.9', t), LINK)
  assert.equal(await followGo(b.goCode!, '203.0.113.9', new Date('2026-12-21T23:59:00Z')), LINK)
  assert.equal(await clicks(b.id), 1)
  assert.equal(await followGo(b.goCode!, '198.51.100.4', t), LINK)
  assert.equal(await clicks(b.id), 2)
  // A new UTC day counts again.
  assert.equal(await followGo(b.goCode!, '203.0.113.9', new Date('2026-12-22T00:01:00Z')), LINK)
  assert.equal(await clicks(b.id), 3)
  const rows = await sql`select * from go_clicks`
  assert.equal(rows.length, 3)
  for (const r of rows) assert.ok(!JSON.stringify(r).includes('203.0.113') && !JSON.stringify(r).includes('198.51'))
})

test('/go/<code>: unknown or malformed codes and bookings without a link go nowhere', db, async () => {
  const none = await booking(null)
  assert.equal(none.goCode, null)
  assert.equal(await followGo('aaaaaaaaaa', '203.0.113.9'), null)
  assert.equal(await followGo('https://evil.example', '203.0.113.9'), null)
  assert.equal(await followGo('../b/x', '203.0.113.9'), null)
  // A link that is no longer https (it can't be stored that way, but never redirect to it).
  const b = await booking(LINK)
  await sql`update bookings set link = 'javascript:alert(1)' where id = ${b.id}`
  assert.equal(await followGo(b.goCode!, '203.0.113.9'), null)
  assert.equal(await clicks(b.id), 0)
})

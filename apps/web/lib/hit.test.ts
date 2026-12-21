import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sendHit, visitorHash, istDate } from './hit'

const ENV = { HIT_URL: 'https://jenil.ai/api/hit', HIT_KEY: 'k', HIT_SALT_SECRET: 's' }
const NOW = new Date('2026-12-21T10:00:00Z')
const html = { accept: 'text/html,application/xhtml+xml', 'user-agent': 'Mozilla/5.0 Test', 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }

function run(url: string, headers: Record<string, string> = html, env: Record<string, string | undefined> = ENV, method = 'GET') {
  const calls: { url: string; init: RequestInit }[] = []
  const waits: Promise<unknown>[] = []
  const f = (async (u: string, init: RequestInit) => { calls.push({ url: u, init }); return new Response(null, { status: 204 }) }) as unknown as typeof fetch
  sendHit(new Request(url, { method, headers }), (p) => waits.push(p), env, NOW, f)
  return { calls, waits }
}

test('html GET sends exactly one hit, no ip, bearer key, 64-hex hash', async () => {
  const { calls, waits } = run('https://earnkit.com/grants?x=1#y', { ...html, referer: 'https://x.com/a?b=1' })
  assert.equal(calls.length, 1)
  assert.equal(waits.length, 1)
  assert.equal(calls[0].url, ENV.HIT_URL)
  assert.equal((calls[0].init.headers as Record<string, string>).authorization, 'Bearer k')
  const body = JSON.parse(calls[0].init.body as string)
  assert.deepEqual(Object.keys(body).sort(), ['hash', 'path', 'ref', 'site', 'ua'])
  assert.equal(body.site, 'earnkit')
  assert.equal(body.path, '/grants')
  assert.equal(body.ref, 'https://x.com')
  assert.match(body.hash, /^[0-9a-f]{64}$/)
  assert.ok(!JSON.stringify(body).includes('1.2.3.4'))
})

test('path truncated to 200 chars; same-host referer is dropped', () => {
  const { calls } = run('https://earnkit.com/' + 'a'.repeat(400), { ...html, host: 'earnkit.com', referer: 'https://earnkit.com/x' })
  const body = JSON.parse(calls[0].init.body as string)
  assert.equal(body.path.length, 200)
  assert.equal(body.ref, undefined)
})

test('skips assets, /api, /_next, non-GET, non-html, prefetch', () => {
  for (const p of ['/logo.png', '/robots.txt', '/api/x', '/_next/static/a.js', '/_next/data/x']) assert.equal(run('https://earnkit.com' + p).calls.length, 0, p)
  assert.equal(run('https://earnkit.com/', html, ENV, 'POST').calls.length, 0)
  assert.equal(run('https://earnkit.com/', { 'user-agent': 'x', accept: 'application/json' }).calls.length, 0)
  assert.equal(run('https://earnkit.com/', { ...html, 'next-router-prefetch': '1' }).calls.length, 0)
  assert.equal(run('https://earnkit.com/', { ...html, purpose: 'prefetch' }).calls.length, 0)
  assert.equal(run('https://earnkit.com/', { ...html, rsc: '1' }).calls.length, 0)
})

test('no-op when any env var is unset', () => {
  for (const k of Object.keys(ENV)) assert.equal(run('https://earnkit.com/', html, { ...ENV, [k]: undefined }).calls.length, 0, k)
})

test('x-real-ip is the fallback; ip changes the hash', () => {
  const a = run('https://earnkit.com/', { accept: 'text/html', 'user-agent': 'u', 'x-real-ip': '9.9.9.9' }).calls[0].init.body as string
  const b = run('https://earnkit.com/', { accept: 'text/html', 'user-agent': 'u', 'x-real-ip': '8.8.8.8' }).calls[0].init.body as string
  assert.notEqual(JSON.parse(a).hash, JSON.parse(b).hash)
})

test('same ip on two IST dates gives different hashes; IST day rolls at 18:30 UTC', () => {
  const d1 = new Date('2026-12-21T18:29:00Z')
  const d2 = new Date('2026-12-21T18:31:00Z')
  assert.equal(istDate(d1), '2026-12-21')
  assert.equal(istDate(d2), '2026-12-22')
  assert.notEqual(visitorHash('s', d1, '1.2.3.4', 'u'), visitorHash('s', d2, '1.2.3.4', 'u'))
  assert.equal(visitorHash('s', d1, '1.2.3.4', 'u'), visitorHash('s', new Date('2026-12-21T01:00:00Z'), '1.2.3.4', 'u'))
})

test('never throws when fetch fails or is slow to reject', async () => {
  const waits: Promise<unknown>[] = []
  const f = (() => Promise.reject(new Error('down'))) as unknown as typeof fetch
  sendHit(new Request('https://earnkit.com/', { headers: html }), (p) => waits.push(p), ENV, NOW, f)
  await Promise.all(waits)
  const g = (() => { throw new Error('sync') }) as unknown as typeof fetch
  sendHit(new Request('https://earnkit.com/', { headers: html }), (p) => waits.push(p), ENV, NOW, g)
})

test('www is ignored when comparing own host; ref is origin only', () => {
  const same = run('https://www.earnkit.com/', { ...html, host: 'www.earnkit.com', referer: 'https://earnkit.com/a' })
  assert.equal(JSON.parse(same.calls[0].init.body as string).ref, undefined)
  const other = run('https://earnkit.com/', { ...html, host: 'earnkit.com', referer: 'https://news.example.com/p/q?x=1#h' })
  assert.equal(JSON.parse(other.calls[0].init.body as string).ref, 'https://news.example.com')
})

test('ua is capped at 200 and the body stays within 1000 bytes (ref dropped, then ua cut)', () => {
  const c = run('https://earnkit.com/' + 'a'.repeat(400), { ...html, 'user-agent': 'é'.repeat(2000), referer: 'https://' + 'h'.repeat(60) + '.example.com' })
  const raw = c.calls[0].init.body as string
  assert.ok(new TextEncoder().encode(raw).length <= 1000)
  assert.ok(JSON.parse(raw).ua.length <= 200)
})

test('proxy matcher skips server actions and prefetches', () => {
  const src = readFileSync(new URL('../proxy.ts', import.meta.url), 'utf8')
  for (const k of ['next-action', 'next-router-prefetch', 'purpose']) assert.match(src, new RegExp(`missing:[^\\]]*key: '${k}'`))
})

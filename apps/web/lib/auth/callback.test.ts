import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { GET } from '../../app/x/callback/route'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { OAUTH_COOKIE } from './x-oauth'

const db = { skip: !isTestDb() }
const realFetch = globalThis.fetch
after(async () => {
  globalThis.fetch = realFetch
  await sql.end()
})

/** X, answering that this is Ana. */
const x = async (url: string | URL | Request) =>
  Response.json(String(url).includes('/oauth2/token') ? { access_token: 't' } : { data: { id: '900000000001', username: 'ana_callback', name: 'Ana', public_metrics: { followers_count: 1 } } })

const back = (state: string) =>
  GET(new Request('http://localhost/x/callback?code=c&state=s', { headers: { cookie: `${OAUTH_COOKIE}=${encodeURIComponent(JSON.stringify({ state, nonce: 'n', next: '/intros' }))}; kit_intro=a; kit_intro_waiting=b` } }))
const cleared = (res: Response) => res.headers.getSetCookie().filter((c) => /^kit_intro(_waiting)?=;.*Max-Age=0/i.test(c)).length

test('signing in with X ends the link and the waiting code of this browser; a sign-in that failed ends neither', db, async () => {
  await resetKitForTests()
  await migrate()
  globalThis.fetch = x as typeof fetch
  const ok = await back('s')
  assert.equal(new URL(ok.headers.get('location')!).pathname, '/intros')
  assert.ok(ok.headers.getSetCookie().some((c) => /^kit_session=[^;]+/.test(c)))
  assert.equal(cleared(ok), 2)
  assert.equal(cleared(await back('another')), 0)
})

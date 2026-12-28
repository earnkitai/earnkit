import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { signSession, verifySession, safeNext, signinFailedPath, upsertCreatorFromX, SESSION_MAX_AGE } from './session'
import { isTestDb, resetKitForTests } from '../test-db'
import { sql, migrate } from '../db'
import { GET as testSignin } from '../../app/x/test-signin/route'
import { largerAvatar } from './x-oauth'

const runDb = isTestDb()
const prof = (id: string, handle: string) => ({ id, handle, name: handle, avatarUrl: null, bio: 'b', followers: 1, verified: false, protected: false })

test('session round-trip', () => {
  const v = signSession({ xUserId: '1', handle: 'maya' })
  assert.deepEqual(verifySession(v), { xUserId: '1', handle: 'maya' })
})

test('tampered, malformed and expired cookies return null', () => {
  const v = signSession({ xUserId: '1', handle: 'maya' })
  const [body, sig] = v.split('.')
  const forged = Buffer.from(JSON.stringify({ xUserId: '2', handle: 'maya', iat: Date.now() })).toString('base64url')
  assert.equal(verifySession(`${forged}.${sig}`), null)
  assert.equal(verifySession(`${body}.x${sig}`), null)
  assert.equal(verifySession(body), null)
  assert.equal(verifySession(''), null)
  assert.equal(verifySession(undefined), null)
  const old = signSession({ xUserId: '1', handle: 'maya' }, Date.now() - (SESSION_MAX_AGE + 5) * 1000)
  assert.equal(verifySession(old), null)
})

test('safeNext allows only same-site paths', () => {
  assert.equal(safeNext('/home'), '/home')
  assert.equal(safeNext('//evil.com'), '/claim')
  assert.equal(safeNext('http://evil.com'), '/claim')
  assert.equal(safeNext('/\\evil.com'), '/claim')
  assert.equal(safeNext('/%2F%2Fevil'), '/claim')
  assert.equal(safeNext('/%5Cevil'), '/claim')
  assert.equal(safeNext('/\t/evil'), '/claim')
  assert.equal(safeNext(null), '/claim')
})

test('larger avatar', () => {
  assert.equal(largerAvatar('https://x/a_normal.jpg'), 'https://x/a_400x400.jpg')
  assert.equal(largerAvatar(null), null)
})

test('test-signin is 404 in production and without the fixture flag', async () => {
  const keys = ['KIT_FIXTURE_X', 'NODE_ENV'] as const
  const env = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  try {
    process.env.KIT_FIXTURE_X = '1'
    ;(process.env as any).NODE_ENV = 'production'
    assert.equal((await testSignin(new Request('http://x/x/test-signin?handle=maya_builds'))).status, 404)
    ;(process.env as any).NODE_ENV = 'test'
    process.env.KIT_FIXTURE_X = '0'
    assert.equal((await testSignin(new Request('http://x/x/test-signin?handle=maya_builds'))).status, 404)
  } finally {
    for (const k of keys) { if (env[k] === undefined) delete process.env[k]; else (process.env as any)[k] = env[k] }
  }
})

test('upsertCreatorFromX: same id, new handle is one updated row', { skip: !runDb }, async () => {
  await migrate()
  await resetKitForTests()
  await sql`insert into kit.creators (x_user_id, handle, handle_lc, live, price_post) values ('7','old','old',true,50)`
  const a = await upsertCreatorFromX(prof('7', 'Fresh'))
  const b = await upsertCreatorFromX(prof('7', 'Fresher'))
  assert.equal(a.id, b.id)
  const rows = await sql`select handle, handle_lc, live, price_post from kit.creators`
  assert.equal(rows.length, 1)
  assert.deepEqual({ ...rows[0] }, { handle: 'Fresher', handle_lc: 'fresher', live: true, price_post: 50 })
})

test('upsertCreatorFromX: a handle that moved parks the old holder', { skip: !runDb }, async () => {
  await resetKitForTests()
  await upsertCreatorFromX(prof('1', 'Maya'))
  await upsertCreatorFromX(prof('2', 'maya'))
  const rows = await sql`select x_user_id, handle_lc from kit.creators order by x_user_id`
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ x_user_id: '1', handle_lc: '~1' }, { x_user_id: '2', handle_lc: 'maya' }])
})

test('test-signin sets a session for a fixture user', { skip: !runDb }, async () => {
  await resetKitForTests()
  process.env.KIT_FIXTURE_X = '1'
  const res = await testSignin(new Request('http://x/x/test-signin?handle=maya_builds&next=/home'))
  assert.equal(res.status, 307)
  assert.equal(new URL(res.headers.get('location')!).pathname, '/home')
  const c = res.headers.get('set-cookie')!
  assert.match(c, /kit_session=/)
  assert.match(c, /HttpOnly/i)
  assert.equal((await sql`select 1 from kit.creators where x_user_id = 'fx-maya_builds'`).length, 1)
})

after(async () => {
  if (runDb) {
    await resetKitForTests()
    await sql.end()
  }
})

test('upsertCreatorFromX stores followers and verified and updates them next sign-in', { skip: !runDb }, async () => {
  await migrate()
  await resetKitForTests()
  await upsertCreatorFromX({ ...prof('9', 'zed'), followers: 1200, verified: true })
  const [a] = await sql`select x_followers, x_verified, x_seen_at from kit.creators where x_user_id = '9'`
  assert.equal(a.x_followers, 1200)
  assert.equal(a.x_verified, true)
  assert.ok(a.x_seen_at instanceof Date)
  await upsertCreatorFromX({ ...prof('9', 'zed'), followers: 800, verified: false })
  const [b] = await sql`select x_followers, x_verified from kit.creators where x_user_id = '9'`
  assert.deepEqual({ ...b }, { x_followers: 800, x_verified: false })
})

test('a sign-in that failed goes back to the page of an intro it began on, and nowhere else', () => {
  assert.equal(signinFailedPath('/intro?q=reach'), '/intro?q=reach&signin=failed')
  assert.equal(signinFailedPath('/intros'), '/intros?signin=failed')
  assert.equal(signinFailedPath('/i/abcdefghij'), '/i/abcdefghij?signin=failed')
  for (const next of [undefined, '/claim', '/home', '/introx', '//evil.example/intro', 'https://evil.example/intro', '/i/x/../../admin']) assert.equal(signinFailedPath(next), '/?signin=failed', String(next))
})

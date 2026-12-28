import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { migrate, sql } from '../db'
import type { Answer, Web } from '../safe-fetch'
import { isTestDb, resetKitForTests } from '../test-db'
import { asLogo, findLogo, iconsIn, keepLogo, logoResponse } from './logo'
import { savePerson, setShown } from './people'
import { shownLogo, shownPeople } from './shown'
import { linkTo, seedIntro, seedNeeder, seedPerson } from './test-people'
import { logoOfOther } from './view'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
before(async () => { if (!db.skip) await migrate() })
beforeEach(async () => { if (!db.skip) await resetKitForTests() })
after(async () => { if (!db.skip) await sql.end() })

const NOW = new Date('2027-02-01T10:00:00Z')
function png(w = 180, h = 180, extra = 0): Buffer {
  const b = Buffer.alloc(40 + extra)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(b)
  b.write('IHDR', 12, 'latin1')
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}
const jpeg = (w: number, h: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0, 0, 0])
const answer = (body: Buffer | string, type: string): Answer => ({ status: 200, type, body: (async function* () { yield Buffer.from(body as string) })(), close: () => {} })
/** pages: made anew for each visit. */
function web(pages: Record<string, () => Answer>): Web & { went: string[] } {
  const went: string[] = []
  return {
    went, resolve: async (h) => (h.startsWith('inside') ? ['10.0.0.1'] : ['93.184.216.34']),
    connect: async (u) => { went.push(u.href); return pages[u.href]?.() ?? { ...answer('', ''), status: 404 } },
  }
}
const HOME = '<head><link rel="icon" href="/small.png" sizes="32x32"><link rel="icon" type="image/svg+xml" href="/logo.svg"><LINK href=\'/big.png?a=1&amp;b=2\' rel=\'apple-touch-icon\'></head>'

test('only a PNG or JPEG by its own bytes, square enough and not too large', () => {
  assert.equal(asLogo(png())?.type, 'image/png')
  assert.equal(asLogo(jpeg(200, 200))?.type, 'image/jpeg')
  for (const [what, b] of Object.entries({
    svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), html: Buffer.from('<!doctype html><script>1</script>'), gif: Buffer.from('GIF89a'.padEnd(60)), empty: Buffer.alloc(0),
    tiny: png(16, 16), wide: png(600, 100), huge: png(5000, 5000), heavy: png(180, 180, 256 * 1024), 'cut off jpeg': jpeg(200, 200).subarray(0, 12), zero: png(0, 0),
  })) assert.equal(asLogo(b), null, what)
})

test('the icon for phones comes first, and SVG never', () => {
  assert.deepEqual(iconsIn(HOME, new URL('https://acme.example/x/')).map(String), ['https://acme.example/big.png?a=1&b=2', 'https://acme.example/small.png'])
  assert.deepEqual(iconsIn('<link rel="stylesheet" href="a.css"><link rel=icon><link rel="icon" href="https://[">', new URL('https://acme.example')), [])
})

test('a page made to be slow to read is read as fast as any other', () => {
  const full = (s: string) => s.repeat(Math.ceil((512 * 1024) / s.length))
  const slow = {
    'never closed': full('<link'), 'closed at the end': `${full('<link ')}>`, 'long tags': full(`<link ${'a '.repeat(990)}>`), spaces: full(`<link rel${' '.repeat(1990)}>`), quotes: full(`<link ${" a=' b=\"".repeat(240)}>`),
    'one name': full(`<link ${'a'.repeat(1990)}>`), 'no equals': full(`<link${' href'.repeat(390)}>`), icons: full('<link rel=icon href=a>'),
  }
  for (const [what, html] of Object.entries(slow)) {
    const from = performance.now()
    iconsIn(html, new URL('https://acme.example'))
    const ms = performance.now() - from
    assert.ok(ms < 250, `${what}: ${Math.round(ms)} ms`)
  }
})

test('finds the icon a page names, or the usual one, and gives up quietly', async () => {
  const ok = web({ 'https://acme.example/': () => answer(HOME, 'text/html; charset=utf-8'), 'https://acme.example/big.png?a=1&b=2': () => answer('<svg/>', 'image/png'), 'https://acme.example/small.png': () => answer(png(64, 64), 'text/plain') })
  assert.equal((await findLogo('https://acme.example', ok))?.type, 'image/png')
  const usual = web({ 'https://acme.example/': () => answer('<p>hi', 'text/html'), 'https://acme.example/apple-touch-icon.png': () => answer(png(), 'image/png') })
  assert.ok(await findLogo('https://acme.example', usual))
  const inside = web({ 'https://acme.example/': () => answer('<link rel=icon href=https://inside.example/a.png>', 'text/html') })
  assert.equal(await findLogo('https://acme.example', inside), null)
  assert.ok(!inside.went.some((u) => u.includes('inside')))
  assert.equal(await findLogo('https://gone.example', web({})), null)
})

test('a slow site is given up on', async () => {
  const slow: Web = { resolve: async () => ['93.184.216.34'], connect: (_u, _a, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))) }
  assert.equal(await findLogo('https://slow.example', slow, 30), null)
})

test('is fetched once for each website, and only after the address was confirmed', db, async () => {
  const w = web({ 'https://acme.example/': () => answer('', 'text/html'), 'https://acme.example/apple-touch-icon.png': () => answer(png(), 'image/png') })
  const waiting = await seedPerson({ x: null, site: 'https://acme.example', confirmed: false })
  await keepLogo({ link: await linkTo('waiting', waiting) }, w)
  assert.deepEqual(w.went, [])
  await seedPerson({ x: 'x-a', site: 'https://acme.example', email: 'a@acme.example' })
  await sql`insert into creators (x_user_id, handle, handle_lc, name, avatar_url, x_followers, x_verified) values ('x-a', 'a', 'a', 'First name', 'https://img.example/a.jpg', 1, false)`
  await keepLogo({ xUserId: 'x-a' }, w)
  const n = w.went.length
  await keepLogo({ xUserId: 'x-a' }, w)
  assert.equal(w.went.length, n)
  const stored = async () => (await sql`select logo_type, logo is not null as has from intro_people where x_user_id = 'x-a'`)[0]
  assert.deepEqual({ ...(await stored()) }, { logo_type: 'image/png', has: true })
  // The same form again keeps it; another website lets go of it.
  const form = { kind: 'founders' as const, meets: ['developers' as const], builds: 'security' as const, needs: [], email: 'a@acme.example' }
  assert.ok('ok' in (await savePerson({ ...form, site: 'acme.example' }, { xUserId: 'x-a', ip: 'logo-1' })))
  assert.equal((await stored()).has, true)
  assert.ok('ok' in (await savePerson({ ...form, site: 'other.example' }, { xUserId: 'x-a', ip: 'logo-1' })))
  assert.deepEqual({ ...(await stored()) }, { logo_type: null, has: false })
})

test('is served as an image that can do nothing', async () => {
  const res = logoResponse({ type: 'image/png', bytes: png() })
  assert.equal(res.headers.get('content-type'), 'image/png')
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.match(res.headers.get('content-security-policy')!, /default-src 'none'; sandbox/)
  assert.equal(logoResponse(null).status, 404)
})

test('on the home page: only who turned it on, with a confirmed address and a photo, and nothing about what they look for', db, async () => {
  const yes = await seedPerson({ name: 'First name', site: 'https://www.acme.example/x', needs: ['ai'], other: { builds: 'secret thing' } })
  const off = await seedPerson()
  await sql`update intro_people set shown = true where id <> ${off}`
  await seedPerson({ confirmed: false })
  await seedPerson({ x: null })
  await sql`update intro_people set shown = true where id <> ${off}`
  await sql`update intro_people set logo = ${png()}, logo_type = 'image/png'`
  const all = await shownPeople()
  assert.equal(all.length, 1)
  assert.deepEqual({ ...all[0], logo: all[0].logo?.split('?')[0], photo: 0 }, { name: 'First name', photo: 0, role: 'Startup founder', company: 'acme.example', logo: `/intro/logo/${yes}` })
  assert.ok(await shownLogo(yes))
  assert.equal(await shownLogo(off), null)
  await setShown({ link: await linkTo('person', yes) }, false)
  assert.deepEqual(await shownPeople(), [])
  assert.equal(await shownLogo(yes), null)
})

test('nobody stands on a tower while a founder is asked to guess: asked, or said yes and not paid for', db, async () => {
  const f = await seedPerson({ x: null })
  const p = await seedNeeder({ name: 'First name' })
  await sql`update intro_people set shown = true, logo = ${png()}, logo_type = 'image/png'`
  const code = await seedIntro(f, p, 'asked', NOW)
  const there = async () => [(await shownPeople()).length, !!(await shownLogo(p))]
  assert.deepEqual(await there(), [0, false])
  await sql`update intros set state = 'yes', answered_at = ${NOW}, kind = 'developers', team = 'small', timing = 'month' where code = ${code}`
  assert.deepEqual(await there(), [0, false])
  await sql`update intros set state = 'passed', ended_at = ${NOW} where code = ${code}`
  assert.deepEqual(await there(), [1, true])
  // The founder, who is not the one to be guessed, stays.
  await sql`update intro_people set photo_url = 'https://img.example/f.jpg' where id = ${f}`
  await sql`update intros set state = 'asked' where code = ${code}`
  assert.equal((await shownPeople()).length, 1)
})

test('never more people than the city has places for', db, async () => {
  for (let i = 0; i < 6; i++) await seedPerson()
  await sql`update intro_people set shown = true`
  assert.equal((await shownPeople()).length, 4)
})

test('the logo of the other side opens only with their name', db, async () => {
  const f = await seedPerson({ x: 'x-f' })
  const p = await seedNeeder({ x: 'x-p' })
  await sql`update intro_people set logo = ${png()}, logo_type = 'image/png'`
  const code = await seedIntro(f, p, 'yes', NOW)
  const sees = async (x: string) => !!(await logoOfOther(code, { xUserId: x }, NOW))
  assert.deepEqual([await sees('x-f'), await sees('x-p'), await sees('x-stranger')], [false, true, false])
  await sql`update intros set state = 'paid', paid_at = ${NOW}, payment_id = 'pay_1', founder_address = ${'a'.repeat(22)}, checkout_id = 'cs_1' where code = ${code}`
  assert.equal(await sees('x-f'), true)
})

import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { MAX_OTHER } from '../intro-terms'
import { SIGN_IN } from './base'
import { readLink, signLink, type Link } from './links'
import { confirmPerson, forgetIntroLimitsForTests, INTROS_PER_HOUR, personIdOf, savePerson, setNeeds, setShown, stopEmails, type PersonInput } from './people'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
const plus = (days: number) => new Date(NOW.getTime() + days * 86_400_000)
let ip = 0
/** A new visitor each time, so only the tests about limits meet one. */
const someone = () => ({ ip: `10.0.0.${++ip}` })
const FORM: PersonInput = { kind: 'founders', meets: ['developers', 'ai'], builds: 'security', needs: ['growth'], site: 'acme.example/', email: 'Ana@Example.com', name: 'Ana Test' }
const link = (kind: 'person' | 'confirm' | 'off', personId: number): Link => readLink(signLink({ kind, personId }))!
const all = () => sql`select * from intro_people order by id`

/** Sends the form without an account and returns the waiting row. */
async function send(o: Partial<PersonInput> = {}, now = NOW): Promise<number> {
  const r = await savePerson({ ...FORM, ...o }, someone(), now)
  assert.ok(!('error' in r), JSON.stringify(r))
  assert.equal(r.confirm, true)
  assert.deepEqual(r.emails, [{ kind: 'confirm', key: `confirm:${r.emails[0].to[0]}`, to: r.emails[0].to, code: null }])
  return r.emails[0].to[0]
}
async function join(o: Partial<PersonInput> = {}): Promise<number> {
  const r = await confirmPerson(link('confirm', await send(o)), NOW)
  assert.ok('ok' in r)
  return r.personId
}

beforeEach(async () => {
  forgetIntroLimitsForTests()
  if (db.skip) return
  await migrate()
  await resetKitForTests()
  await sql`insert into creators (x_user_id, handle, handle_lc, name, avatar_url) values ('x1', 'Ana_X', 'ana_x', 'Ana X', 'https://img.example/ana.jpg'), ('x2', 'ben', 'ben', null, null)`
})
after(async () => {
  if (!db.skip) await resetKitForTests()
  await sql.end()
})

test('what is wrong is said beside its box, and nothing is saved', db, async () => {
  const cases: [Partial<Record<keyof PersonInput, unknown>>, keyof PersonInput][] = [
    [{ meets: [] }, 'meets'], [{ meets: ['x'] }, 'meets'], [{ meets: ['founders', 'crypto', 'ai', 'shops'] }, 'meets'], [{ kind: null }, 'kind'], [{ kind: 'toString' }, 'kind'],
    [{ builds: 'x' }, 'builds'], [{ needs: ['x'] }, 'needs'], [{ needs: null }, 'needs'],
    [{ kind: 'other' }, 'kind'], [{ meets: ['other'] }, 'meets'], [{ builds: 'other', other: { builds: ' - ' } }, 'builds'], [{ needs: ['other'], other: { needs: 'a'.repeat(MAX_OTHER + 1) } }, 'needs'],
    [{ site: '' }, 'site'], [{ site: 'nowhere' }, 'site'], [{ site: 'javascript:alert(1)' }, 'site'], [{ site: 'https://a:b@acme.example' }, 'site'],
    [{ email: '' }, 'email'], [{ email: 'ana@' }, 'email'], [{ email: 'a@example.com, b@example.com' }, 'email'],
    [{ name: '' }, 'name'], [{ name: undefined }, 'name'], [{ name: 'a'.repeat(61) }, 'name'],
  ]
  for (const [o, field] of cases) {
    const r = await savePerson({ ...FORM, ...o } as PersonInput, someone(), NOW)
    assert.ok('error' in r && r.field === field, JSON.stringify([o, r]))
  }
  assert.ok('error' in (await savePerson(null as unknown as PersonInput, someone(), NOW)))
  assert.equal((await all()).length, 0)
})

test('an X account has one row, with the name and photo X gave, and saving again changes it', db, async () => {
  const who = { ...someone(), xUserId: 'x1' }
  assert.deepEqual(await savePerson({ ...FORM, name: 'Somebody Famous', other: { meets: 'not picked' } }, who, NOW), { ok: true, confirm: false, emails: [] })
  const [a] = await all()
  assert.equal(a.name, 'Ana X')
  assert.equal(a.handle, 'Ana_X')
  assert.equal(a.photo_url, 'https://img.example/ana.jpg')
  assert.equal(a.site, 'https://acme.example')
  assert.equal(a.email, 'Ana@example.com')
  assert.deepEqual(a.other, {}, 'words only where they picked other')
  assert.equal(a.shown, false)
  assert.ok(a.confirmed_at)
  await setShown({ xUserId: 'x1' }, true, NOW)
  assert.ok('ok' in (await savePerson({ ...FORM, builds: 'other', other: { builds: '  Code\n audits ' } }, who, plus(1))))
  const rows = await all()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, a.id)
  assert.deepEqual(rows[0].other, { builds: 'Code audits' })
  assert.equal(rows[0].shown, true, 'the switch stays as they left it')
  assert.deepEqual([rows[0].created_at, rows[0].updated_at], [NOW, plus(1)])
  assert.ok('ok' in (await savePerson(FORM, { ...someone(), xUserId: 'x2' }, NOW)))
  assert.equal((await all())[1].name, 'ben', 'no name on X: the handle')
  assert.deepEqual(await savePerson(FORM, { ...someone(), xUserId: 'gone' }, NOW), { error: SIGN_IN })
})

test('without an account nothing counts until the address is confirmed', db, async () => {
  const id = await send()
  assert.equal((await all())[0].confirmed_at, null)
  assert.equal(await personIdOf({ link: link('person', id) }), null)
  assert.deepEqual(await setShown({ link: link('person', id) }, true, NOW), { error: SIGN_IN })
  for (const l of [null, link('person', id), link('off', id), link('confirm', id + 1)]) assert.ok('error' in (await confirmPerson(l, NOW)))
  assert.equal((await all())[0].confirmed_at, null)
  assert.deepEqual(await confirmPerson(link('confirm', id), NOW), { ok: true, personId: id })
  assert.deepEqual(await confirmPerson(link('confirm', id), plus(1)), { ok: true, personId: id }, 'pressed twice')
  assert.deepEqual((await all())[0].confirmed_at, NOW)
  assert.equal(await personIdOf({ link: link('person', id) }), id)
  assert.equal(await personIdOf({ link: link('confirm', id) }), null, 'a confirm link only confirms')
})

test('a stranger who types a known address changes nothing, and gets the same answer', db, async () => {
  const id = await join()
  const waiting = await send({ email: 'ANA@example.com', name: 'Not Ana', builds: 'ai' })
  const [mine] = await sql`select * from intro_people where id = ${id}`
  assert.deepEqual([mine.name, mine.builds], ['Ana Test', 'security'])
  // Ana presses it herself: her row takes the new answers and stays her row.
  await setShown({ link: link('person', id) }, true, NOW)
  assert.deepEqual(await confirmPerson(link('confirm', waiting), NOW), { ok: true, personId: id })
  const rows = await all()
  assert.equal(rows.length, 1)
  assert.deepEqual([Number(rows[0].id), rows[0].name, rows[0].builds, rows[0].shown], [id, 'Not Ana', 'ai', true])
})

test('each link confirms what was sent with it, and then the older ones are gone', db, async () => {
  const [a, b] = [await send({ name: 'First' }), await send({ name: 'Second' })]
  assert.deepEqual(await confirmPerson(link('confirm', b), NOW), { ok: true, personId: b })
  assert.ok('error' in (await confirmPerson(link('confirm', a), NOW)))
  assert.deepEqual((await all()).map((r) => r.name), ['Second'])
})

test('two links for one address pressed at once leave one person', db, async () => {
  const ids = [await send({ name: 'First' }), await send({ name: 'Second' }), await send({ name: 'Third' })]
  const out = await Promise.all(ids.map((id) => confirmPerson(link('confirm', id), NOW)))
  assert.equal(out.filter((r) => 'ok' in r).length, 1)
  assert.equal((await all()).length, 1)
})

test('someone back through their own link edits at once, but not to another address', db, async () => {
  const id = await join()
  const who = { ...someone(), link: link('person', id) }
  assert.deepEqual(await savePerson({ ...FORM, builds: 'ai' }, who, NOW), { ok: true, confirm: false, emails: [] })
  assert.equal((await all())[0].builds, 'ai')
  const r = await savePerson({ ...FORM, email: 'new@example.com' }, who, NOW)
  assert.ok('ok' in r && r.confirm)
  assert.deepEqual((await all()).map((x) => [x.email, x.confirmed_at !== null]), [['Ana@example.com', true], ['new@example.com', false]])
})

test('what was never confirmed is deleted after a week', db, async () => {
  await send({ email: 'old@example.com' })
  await send({ email: 'week@example.com' }, plus(1))
  await send({}, plus(7.5))
  assert.deepEqual((await all()).map((r) => r.email), ['week@example.com', 'Ana@example.com'])
})

test('five an hour from one address, and five for one email', db, async () => {
  for (const same of ['ip', 'email'] as const) {
    forgetIntroLimitsForTests()
    const one = (i: number) => savePerson({ ...FORM, email: same === 'email' ? 'Same@example.com' : `n${i}@example.com` }, same === 'ip' ? { ip: '10.9.9.9' } : someone(), NOW)
    for (let i = 0; i < INTROS_PER_HOUR; i++) assert.ok('ok' in (await one(i)))
    assert.match(((await one(9)) as { error: string }).error, /in an hour/)
  }
})

test('needs, the switch and the emails are theirs alone to change', db, async () => {
  const id = await join({ builds: 'other', needs: ['other'], other: { builds: 'Audits', needs: 'A lawyer' } })
  const me = { link: link('person', id) }
  assert.deepEqual(await setNeeds(me, { needs: ['ai', 'ai', 'growth'] }, NOW), { ok: true })
  let [r] = await all()
  assert.deepEqual([r.needs, r.other], [['ai', 'growth'], { builds: 'Audits' }])
  assert.deepEqual(await setNeeds(me, { needs: ['other'], other: 'A designer' }, NOW), { ok: true })
  ;[r] = await all()
  assert.deepEqual(r.other, { builds: 'Audits', needs: 'A designer' })
  for (const bad of [{ needs: ['other'] }, { needs: ['x'] }, { needs: ['ai', 'growth', 'design', 'hiring'] }]) assert.ok('error' in (await setNeeds(me, bad as never, NOW)))
  assert.deepEqual(await setNeeds(me, { needs: [] }, NOW), { ok: true })
  for (const nobody of [{}, { xUserId: 'x1' }, { link: link('off', id) }, { link: link('confirm', id) }]) {
    assert.deepEqual(await setNeeds(nobody, { needs: [] }, NOW), { error: SIGN_IN })
    assert.deepEqual(await setShown(nobody, true, NOW), { error: SIGN_IN })
  }
  await setShown(me, true, NOW)
  assert.equal((await all())[0].shown, true)
  await setShown(me, false, NOW)
  assert.equal((await all())[0].shown, false)
})

test('a stop link stops that person, whoever is signed in, and the form turns emails on again', db, async () => {
  const id = await join()
  assert.ok('ok' in (await savePerson({ ...FORM, email: 'x1@example.com' }, { ...someone(), xUserId: 'x1' }, NOW)))
  assert.deepEqual(await stopEmails({ xUserId: 'x1', link: link('off', id) }, NOW), { ok: true })
  assert.deepEqual((await all()).map((r) => r.emails_off), [true, false])
  assert.deepEqual(await stopEmails({ link: link('off', 9999) }, NOW), { error: SIGN_IN })
  assert.deepEqual(await stopEmails({}, NOW), { error: SIGN_IN })
  assert.ok('ok' in (await savePerson(FORM, { ...someone(), link: link('person', id) }, NOW)))
  assert.equal((await all())[0].emails_off, false)
})

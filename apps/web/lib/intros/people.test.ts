import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { MAX_OTHER } from '../intro-terms'
import { SIGN_IN } from './base'
import { addressKey, readLink, signLink, type Link } from './links'
import { findMatches } from './match'
import { confirmAgain, confirmPerson, CONFIRMS_A_DAY, forgetIntroLimitsForTests, INTROS_PER_HOUR, mySettings, personIdOf, savePerson, setNeeds, setShown, stopEmails, stoppedOf, type PersonInput } from './people'
import { seedNeeder, seedPerson } from './test-people'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
const plus = (days: number) => new Date(NOW.getTime() + days * 86_400_000)
let ip = 0
/** A new visitor each time, so only the tests about limits meet one. */
const someone = () => ({ ip: `10.0.0.${++ip}` })
const MAIL = 'Ana@example.com'
const FORM: PersonInput = { kind: 'founders', meets: ['developers', 'ai'], builds: 'security', needs: ['growth'], site: 'acme.example/', email: MAIL, name: 'Ana Test' }
const personLink = (personId: number): Link => readLink(signLink({ kind: 'person', personId }))!
const confirmLink = (personId: number, email = MAIL): Link => readLink(signLink({ kind: 'confirm', personId, email }))!
const offLink = (personId: number, email = MAIL): Link => readLink(signLink({ kind: 'off', personId, email }))!
const all = () => sql`select * from intro_people order by id`
const good = <T extends object>(r: T): Exclude<T, { error: string }> => {
  assert.ok(!('error' in r), JSON.stringify(r))
  return r as Exclude<T, { error: string }>
}

/** Sends the form without an account and returns the waiting row. */
async function send(o: Partial<PersonInput> = {}, now = NOW): Promise<number> {
  const r = good(await savePerson({ ...FORM, ...o }, someone(), now))
  assert.equal(r.confirm, true)
  assert.deepEqual(r.emails.map((e) => [e.kind, e.address]), [['confirm', (o.email ?? MAIL)]])
  return r.emails[0].to[0]
}
async function join(o: Partial<PersonInput> = {}): Promise<number> {
  const id = await send(o)
  assert.deepEqual(await confirmPerson(confirmLink(id, o.email), NOW), { ok: true, personId: id })
  return id
}
/** An X account with a confirmed address. */
async function joinX(x: string, email: string): Promise<number> {
  const r = good(await savePerson({ ...FORM, email }, { ...someone(), xUserId: x }, NOW))
  good(await confirmPerson(confirmLink(r.emails[0].to[0], email), NOW))
  return r.emails[0].to[0]
}
const stops = async () => (await sql`select address from intro_addresses where stopped_at is not null`).map((r) => r.address)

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
  const r = good(await savePerson({ ...FORM, name: 'Somebody Famous', other: { meets: 'not picked' } }, who, NOW))
  const [a] = await all()
  assert.deepEqual(r, { ok: true, confirm: true, emails: [{ kind: 'confirm', key: `confirm:${a.id}:${addressKey(MAIL)}:${NOW.getTime()}`, to: [Number(a.id)], code: null, address: MAIL }] })
  assert.deepEqual([a.name, a.handle, a.photo_url, a.site, a.email, a.pending_email, a.shown], ['Ana X', 'Ana_X', 'https://img.example/ana.jpg', 'https://acme.example', null, MAIL, false])
  assert.deepEqual(a.other, {}, 'words only where they picked other')
  assert.deepEqual(await confirmPerson(confirmLink(Number(a.id)), NOW), { ok: true, personId: null }, 'they sign in with X')
  good(await setShown({ xUserId: 'x1' }, true, NOW))
  assert.deepEqual(await savePerson({ ...FORM, builds: 'other', other: { builds: '  Code\n audits ' }, email: 'ANA@example.com' }, who, plus(1)), { ok: true, confirm: false, emails: [] })
  const [b, more] = await all()
  assert.equal(more, undefined)
  assert.deepEqual([b.id, b.other, b.shown, b.email, b.pending_email], [a.id, { builds: 'Code audits' }, true, MAIL, null])
  assert.deepEqual([b.created_at, b.updated_at], [NOW, plus(1)])
  good(await savePerson(FORM, { ...someone(), xUserId: 'x2' }, NOW))
  assert.equal((await all())[1].name, 'ben', 'no name on X: the handle')
  assert.deepEqual(await savePerson(FORM, { ...someone(), xUserId: 'gone' }, NOW), { error: SIGN_IN })
})

test('without an account nothing counts until the address is confirmed', db, async () => {
  const id = await send()
  assert.equal((await all())[0].email, null)
  assert.equal(await personIdOf({ link: personLink(id) }), null)
  assert.deepEqual(await setShown({ link: personLink(id) }, true, NOW), { error: SIGN_IN })
  for (const l of [null, personLink(id), offLink(id), confirmLink(id + 1), confirmLink(id, 'ana@example.com'), confirmLink(id, 'eve@example.com')]) assert.ok('error' in (await confirmPerson(l, NOW)))
  assert.equal((await all())[0].email, null)
  assert.deepEqual(await confirmPerson(confirmLink(id), NOW), { ok: true, personId: id })
  assert.deepEqual(await confirmPerson(confirmLink(id), plus(1)), { ok: true, personId: id }, 'pressed twice')
  assert.equal((await all())[0].email, MAIL)
  assert.equal(await personIdOf({ link: personLink(id) }), id)
  assert.equal(await personIdOf({ link: confirmLink(id) }), null, 'a confirm link only confirms')
})

test("somebody else's address, typed by an X account, gets the confirm email and nothing else", db, async () => {
  await seedPerson({ meets: ['developers'], builds: 'growth' })
  await seedNeeder({ needs: ['security'] })
  const r = good(await savePerson({ ...FORM, kind: 'developers', email: 'victim@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
  assert.deepEqual(r.emails.map((e) => [e.kind, e.address]), [['confirm', 'victim@example.com']])
  // As a founder and as a person this row would fit; it is in no pair.
  assert.deepEqual(await findMatches(NOW), { made: [], emails: [] })
  const id = r.emails[0].to[0]
  good(await confirmPerson(confirmLink(id, 'victim@example.com'), NOW))
  assert.equal(good(await findMatches(NOW)).made.length, 2, 'only the confirmed address was missing')
})

test('a changed address waits, and the old one stays in use until it is confirmed', db, async () => {
  for (const kind of ['x', 'email'] as const) {
    await resetKitForTests()
    await sql`insert into creators (x_user_id, handle, handle_lc) values ('x1', 'ana', 'ana')`
    const id = kind === 'x' ? await joinX('x1', 'old@example.com') : await join({ email: 'old@example.com' })
    const who = () => ({ ...someone(), ...(kind === 'x' ? { xUserId: 'x1' } : { link: personLink(id) }) })
    const change = async (email: string) => good(await savePerson({ ...FORM, builds: 'ai', email }, who(), NOW))
    const now = async () => (await all()).map((r) => [r.builds, r.email, r.pending_email])
    assert.equal((await change('tpyo@example.com')).confirm, true)
    assert.deepEqual(await now(), [['ai', 'old@example.com', 'tpyo@example.com']])
    assert.equal((await change('new@example.com')).confirm, true)
    assert.ok('error' in (await confirmPerson(confirmLink(id, 'tpyo@example.com'), NOW)), 'only the address that waits')
    assert.deepEqual(await now(), [['ai', 'old@example.com', 'new@example.com']])
    good(await confirmPerson(confirmLink(id, 'new@example.com'), NOW))
    assert.deepEqual(await now(), [['ai', 'new@example.com', null]])
    await change('other@example.com')
    assert.equal((await change('new@example.com')).confirm, false)
    assert.deepEqual(await now(), [['ai', 'new@example.com', null]], 'back to their own: nothing waits')
    assert.ok('error' in (await confirmPerson(confirmLink(id, 'other@example.com'), NOW)))
  }
})

test('nobody moves to an address that has a profile of its own', db, async () => {
  const [a] = [await join({ email: 'a@example.com' }), await join({ email: 'b@example.com' })]
  good(await savePerson({ ...FORM, email: 'B@example.com' }, { ...someone(), link: personLink(a) }, NOW))
  assert.ok('error' in (await confirmPerson(confirmLink(a, 'B@example.com'), NOW)))
  assert.deepEqual((await all()).map((r) => r.email), ['a@example.com', 'b@example.com'])
})

test('a stranger who types a known address changes nothing, and gets the same answer', db, async () => {
  const id = await join()
  const waiting = await send({ email: 'ANA@example.com', name: 'Not Ana', builds: 'ai' })
  const [mine] = await sql`select * from intro_people where id = ${id}`
  assert.deepEqual([mine.name, mine.builds], ['Ana Test', 'security'])
  // Ana presses it herself: her row takes the new answers and stays her row.
  good(await setShown({ link: personLink(id) }, true, NOW))
  assert.deepEqual(await confirmPerson(confirmLink(waiting, 'ANA@example.com'), NOW), { ok: true, personId: id })
  const rows = await all()
  assert.equal(rows.length, 1)
  assert.deepEqual([Number(rows[0].id), rows[0].name, rows[0].builds, rows[0].shown], [id, 'Not Ana', 'ai', true])
})

test('each link confirms what was sent with it, and then the older ones are gone', db, async () => {
  const [a, b] = [await send({ name: 'First' }), await send({ name: 'Second' })]
  assert.deepEqual(await confirmPerson(confirmLink(b), NOW), { ok: true, personId: b })
  assert.ok('error' in (await confirmPerson(confirmLink(a), NOW)))
  assert.deepEqual((await all()).map((r) => r.name), ['Second'])
})

test('links for one address pressed at once leave one person', db, async () => {
  const ids = [await send({ name: 'First' }), await send({ name: 'Second' }), await send({ name: 'Third' })]
  const out = await Promise.all(ids.map((id) => confirmPerson(confirmLink(id), NOW)))
  assert.equal(out.filter((r) => 'ok' in r).length, 1)
  assert.equal((await all()).length, 1)
})

test('what was never confirmed is deleted after a week, but never an X account', db, async () => {
  good(await savePerson({ ...FORM, email: 'x@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
  await send({ email: 'old@example.com' })
  await send({ email: 'week@example.com' }, plus(1))
  await send({}, plus(7.5))
  assert.deepEqual((await all()).map((r) => r.pending_email), ['x@example.com', 'week@example.com', MAIL])
})

test('five an hour from one visitor, and five for one address', db, async () => {
  for (const same of ['ip', 'email'] as const) {
    forgetIntroLimitsForTests()
    const one = (i: number) => savePerson({ ...FORM, email: same === 'email' ? 'Same@example.com' : `n${i}@example.com` }, same === 'ip' ? { ip: '10.9.9.9' } : someone(), NOW)
    for (let i = 0; i < INTROS_PER_HOUR; i++) good(await one(i))
    assert.match(((await one(9)) as { error: string }).error, /in an hour/)
  }
})

test('a refused visitor never spends the count of an address', db, async () => {
  const bad = { ip: '10.9.9.9' }
  for (let i = 0; i < INTROS_PER_HOUR; i++) good(await savePerson({ ...FORM, email: `n${i}@example.com` }, bad, NOW))
  for (let i = 0; i < 2 * INTROS_PER_HOUR; i++) assert.ok('error' in (await savePerson(FORM, bad, NOW)))
  assert.equal((await sql`select 1 from intro_addresses where address = ${addressKey(MAIL.toLowerCase())}`).length, 0)
  for (let i = 0; i < INTROS_PER_HOUR; i++) good(await savePerson(FORM, someone(), NOW))
  assert.ok('error' in (await savePerson(FORM, someone(), NOW)))
})

test('three confirm emails a day to one address, whoever asks, also after a deploy', db, async () => {
  const asks = [{ xUserId: 'x1' }, {}, { xUserId: 'x2' }, {}, { xUserId: 'x1' }]
  const due = async (now: Date) => {
    let n = 0
    for (const [i, who] of asks.entries()) {
      forgetIntroLimitsForTests()
      const r = good(await savePerson({ ...FORM, email: i % 2 ? 'VICTIM@example.com' : 'victim@example.com' }, { ...someone(), ...who }, now))
      assert.equal(r.confirm, true, 'the answer is the same')
      n += r.emails.length
    }
    return n
  }
  assert.equal(await due(NOW), CONFIRMS_A_DAY)
  assert.equal(await due(plus(0.99)), 0)
  assert.equal(await due(plus(1)), CONFIRMS_A_DAY)
  await resetKitForTests()
  forgetIntroLimitsForTests()
  const out = await Promise.all(Array.from({ length: 5 }, () => savePerson(FORM, someone(), NOW)))
  assert.equal(out.flatMap((r) => good(r).emails).length, CONFIRMS_A_DAY, 'at once')
  assert.equal((await all()).length, CONFIRMS_A_DAY, 'and no row that nobody could confirm')
})

test('needs and the switch are theirs alone to change', db, async () => {
  const id = await join({ builds: 'other', needs: ['other'], other: { builds: 'Audits', needs: 'A lawyer' } })
  const me = { link: personLink(id) }
  assert.deepEqual(await setNeeds(me, { needs: ['ai', 'ai', 'growth'] }, NOW), { ok: true })
  let [r] = await all()
  assert.deepEqual([r.needs, r.other], [['ai', 'growth'], { builds: 'Audits' }])
  assert.deepEqual(await setNeeds(me, { needs: ['other'], other: 'A designer' }, NOW), { ok: true })
  ;[r] = await all()
  assert.deepEqual(r.other, { builds: 'Audits', needs: 'A designer' })
  for (const bad of [{ needs: ['other'] }, { needs: ['x'] }, { needs: ['ai', 'growth', 'design', 'hiring'] }]) assert.ok('error' in (await setNeeds(me, bad as never, NOW)))
  good(await setShown(me, true, NOW))
  assert.deepEqual(await mySettings(me), { needs: ['other'], otherNeeds: 'A designer', shown: true, email: MAIL, pendingEmail: null, emailsOff: false })
  good(await setShown(me, false, NOW))
  assert.deepEqual(await setNeeds(me, { needs: [] }, NOW), { ok: true })
  assert.deepEqual([(await mySettings(me))?.needs, (await mySettings(me))?.shown], [[], false])
  for (const nobody of [{}, { xUserId: 'x1' }, { link: offLink(id) }, { link: confirmLink(id) }]) {
    assert.deepEqual(await setNeeds(nobody, { needs: [] }, NOW), { error: SIGN_IN })
    assert.deepEqual(await setShown(nobody, true, NOW), { error: SIGN_IN })
    assert.equal(await mySettings(nobody), null)
  }
})

test('a stop belongs to the address: saving again, or another account, never undoes it', db, async () => {
  const id = await join()
  await joinX('x1', 'x1@example.com')
  assert.deepEqual(await stopEmails({ xUserId: 'x1', link: offLink(id) }, NOW), { ok: true })
  const key = addressKey(MAIL.toLowerCase())
  assert.deepEqual(await stops(), [key], 'the address of the link, whoever is signed in')
  assert.deepEqual([...(await stoppedOf(['ANA@example.com', 'x1@example.com']))], ['ana@example.com'])
  assert.deepEqual(await savePerson(FORM, { ...someone(), link: personLink(id) }, NOW), { ok: true, confirm: false, emails: [] })
  good(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW))
  good(await savePerson({ ...FORM, email: 'ANA@example.com' }, someone(), NOW))
  assert.deepEqual(await stops(), [key])
  // Pressing the first link once more is no new request.
  good(await confirmPerson(confirmLink(id), NOW))
  assert.deepEqual(await stops(), [key])
  assert.equal((await mySettings({ link: personLink(id) }))?.emailsOff, true)
})

test('only a link sent at their own request turns emails back on', db, async () => {
  const id = await join()
  const me = () => ({ ...someone(), link: personLink(id) })
  assert.deepEqual(await confirmAgain(me(), NOW), { ok: true, confirm: false, emails: [] }, 'nothing to confirm')
  good(await stopEmails(me(), NOW))
  assert.equal((await stops()).length, 1)
  const r = good(await confirmAgain(me(), NOW))
  assert.deepEqual(r.emails.map((e) => [e.kind, e.to, e.address]), [['confirm', [id], MAIL]])
  assert.equal((await stops()).length, 1, 'asking is not enough')
  good(await savePerson(FORM, me(), NOW))
  good(await confirmPerson(confirmLink(id), NOW))
  assert.deepEqual(await stops(), [])
  assert.deepEqual(await confirmAgain(someone(), NOW), { error: SIGN_IN })
})

test('the link can be sent again while an address waits', db, async () => {
  good(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW))
  for (const n of [1, 1, 0]) assert.equal(good(await confirmAgain({ ...someone(), xUserId: 'x1' }, NOW)).emails.length, n)
  const same = { ip: '10.9.9.9', xUserId: 'x1' }
  for (let i = 0; i < INTROS_PER_HOUR; i++) good(await confirmAgain(same, NOW))
  assert.ok('error' in (await confirmAgain(same, NOW)))
})

test('an X account cannot stop an address it only typed', db, async () => {
  good(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW))
  assert.deepEqual(await stopEmails({ xUserId: 'x1' }, NOW), { ok: true })
  assert.deepEqual(await stops(), [])
  assert.deepEqual(await stopEmails({}, NOW), { error: SIGN_IN })
  // The link in that first email works, though nothing was ever confirmed.
  good(await stopEmails({ link: offLink(9999) }, NOW))
  assert.equal((await stops()).length, 1)
})

test('no answer tells whether an address is known, waiting or stopped', db, async () => {
  await join({ email: 'known@example.com' })
  good(await stopEmails({ link: offLink(9999, 'stopped@example.com') }, NOW))
  await send({ email: 'waiting@example.com' })
  for (const who of [{}, { xUserId: 'x1' }]) {
    const said = []
    for (const email of ['new@example.com', 'known@example.com', 'stopped@example.com', 'waiting@example.com']) {
      const r = good(await savePerson({ ...FORM, email }, { ...someone(), ...who }, NOW))
      said.push(JSON.stringify({ ok: r.ok, confirm: r.confirm, n: r.emails.length }))
    }
    assert.equal(new Set(said).size, 1)
  }
})

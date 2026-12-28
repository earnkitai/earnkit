import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { MAX_OTHER } from '../intro-terms'
import { SIGN_IN } from '../home'
import { addressKey, readLink, signLink, type Link } from './links'
import { findMatches } from './match'
import { ALREADY_HERE, confirmAgain, confirmPerson, CONFIRMS_A_DAY, forgetIntroLimitsForTests, INTROS_PER_HOUR, LINKS_USED, mySettings, personIdOf, savePerson, setNeeds, setShown, stopEmails, stoppedOf, toConfirm, type PersonInput } from './people'
import { linkTo, seedIntro, seedNeeder, seedPerson, whileHeld } from './test-people'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
const plus = (days: number) => new Date(NOW.getTime() + days * 86_400_000)
let ip = 0
/** A new visitor each time, so only the tests about limits meet one. */
const someone = () => ({ ip: `10.0.0.${++ip}` })
const MAIL = 'Ana@example.com'
const FORM: PersonInput = { kind: 'founders', meets: ['developers', 'ai'], builds: 'security', needs: ['growth'], site: 'acme.example/', email: MAIL, name: 'Ana Test' }
const linkFor = (kind: 'person' | 'confirm' | 'off', personId: number, email: string): Link => readLink(signLink({ kind, personId, email }))!
const personLink = (personId: number, email = MAIL) => linkFor('person', personId, email)
const confirmLink = (personId: number, email = MAIL) => linkFor('confirm', personId, email)
const offLink = (personId: number, email = MAIL) => linkFor('off', personId, email)
/** The confirm emails that are due, as the row and address they are for. */
const due = async () => (await sql`select person_id, address from intro_emails where kind = 'confirm' order by created_at, person_id`).map((r) => [Number(r.person_id), r.address])
const newest = async () => Number((await sql`select id from intro_people order by id desc limit 1`)[0].id)
const all = () => sql`select * from intro_people order by id`
const good = <T extends object>(r: T): Exclude<T, { error: string }> => {
  assert.ok(!('error' in r), JSON.stringify(r))
  return r as Exclude<T, { error: string }>
}

/** Sends the form without an account and returns the waiting row. */
async function send(o: Partial<PersonInput> = {}, now = NOW): Promise<number> {
  assert.deepEqual(await savePerson({ ...FORM, ...o }, someone(), now), { ok: true, confirm: true })
  const id = await newest()
  assert.ok((await due()).some(([to, address]) => to === id && address === addressKey(o.email ?? MAIL)))
  return id
}
async function join(o: Partial<PersonInput> = {}): Promise<number> {
  const id = await send(o)
  assert.equal(good(await confirmPerson(confirmLink(id, o.email), NOW)).personId, id)
  return id
}
const idOfX = async (x: string) => Number((await sql`select id from intro_people where x_user_id = ${x}`)[0].id)
/** An X account with a confirmed address. */
async function joinX(x: string, email: string): Promise<number> {
  good(await savePerson({ ...FORM, email }, { ...someone(), xUserId: x }, NOW))
  const id = await idOfX(x)
  good(await confirmPerson(confirmLink(id, email), NOW))
  return id
}
const stops = async () => (await sql`select address from intro_addresses where stopped_at is not null`).map((r) => r.address)

async function fresh() {
  forgetIntroLimitsForTests()
  await resetKitForTests()
  await sql`insert into creators (x_user_id, handle, handle_lc, name, avatar_url) values ('x1', 'Ana_X', 'ana_x', 'Ana X', 'https://img.example/ana.jpg'), ('x2', 'ben', 'ben', null, null)`
}
beforeEach(async () => {
  if (db.skip) return
  await migrate()
  await fresh()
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
    ...['acme.com', 'Ana (acme.io)', 'www.acme', 'http://x', 'ana@acme', 'Win at ac\u200bme.com', 'Ana acme．com', 'a/b', '\u202e\u0007'].map((name): [{ name: string }, 'name'] => [{ name }, 'name']),
  ]
  for (const [o, field] of cases) {
    const r = await savePerson({ ...FORM, ...o } as PersonInput, someone(), NOW)
    assert.ok('error' in r && r.field === field, JSON.stringify([o, r]))
  }
  assert.ok('error' in (await savePerson(null as unknown as PersonInput, someone(), NOW)))
  assert.equal((await all()).length, 0)
})

test('a name keeps what names have, and loses what cannot be seen', db, async () => {
  for (const [typed, name] of [['J.R. Smith', 'J.R. Smith'], ["  Ana\n O'Neil-Paz Jr. ", "Ana O'Neil-Paz Jr."], ['\u202eAna\u0000 \u200bTest', 'Ana Test'], ['李雷', '李雷']]) {
    await send({ name: typed, email: `n${ip}@example.com` })
    assert.equal((await sql`select name from intro_people order by id desc limit 1`)[0].name, name)
  }
})

test('an X account has one row, with the name and photo X gives now, and saving again changes it', db, async () => {
  const who = { ...someone(), xUserId: 'x1' }
  assert.deepEqual(await savePerson({ ...FORM, name: 'Somebody Famous', other: { meets: 'not picked' } }, who, NOW), { ok: true, confirm: true })
  const [a] = await all()
  assert.deepEqual(await due(), [[Number(a.id), addressKey(MAIL)]])
  assert.deepEqual([a.name, a.handle, a.photo_url, a.site, a.email, a.pending_email, a.shown], ['Ana X', 'Ana_X', 'https://img.example/ana.jpg', 'https://acme.example', null, MAIL, false])
  assert.deepEqual(a.other, {}, 'words only where they picked other')
  assert.deepEqual(await confirmPerson(confirmLink(Number(a.id)), NOW), { ok: true, personId: null, name: 'Ana X', site: 'https://acme.example' }, 'they sign in with X')
  good(await setShown({ xUserId: 'x1' }, true, NOW))
  await sql`update creators set name = 'Ana New', avatar_url = 'https://img.example/new.jpg', handle = 'ana_new' where x_user_id = 'x1'`
  assert.deepEqual(await savePerson({ ...FORM, builds: 'other', other: { builds: '  Code\n audits ' }, email: 'ANA@example.com' }, who, plus(1)), { ok: true, confirm: false })
  const [b, more] = await all()
  assert.equal(more, undefined)
  assert.deepEqual([b.id, b.name, b.photo_url, b.handle], [a.id, 'Ana New', 'https://img.example/new.jpg', 'ana_new'])
  assert.deepEqual([b.other, b.email, b.pending_email, b.created_at, b.updated_at], [{ builds: 'Code audits' }, MAIL, null, NOW, plus(1)])
  assert.equal((await due()).length, 1)
  assert.deepEqual(await savePerson(FORM, { ...someone(), xUserId: 'gone' }, NOW), { error: SIGN_IN })
})

test('a first form sent twice at once is one person', db, async () => {
  const out = await Promise.all([1, 2].map(() => savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW)))
  assert.deepEqual(out, Array(2).fill({ ok: true, confirm: true }))
  assert.equal((await all()).length, 1)
})

test('an X name that is a web address, or missing, gives way to the handle', db, async () => {
  for (const name of [null, 'ben.eth', 'Ben at acme.com', '\u200b']) {
    await sql`update creators set name = ${name} where x_user_id = 'x2'`
    good(await savePerson({ ...FORM, email: `${ip}@example.com` }, { ...someone(), xUserId: 'x2' }, NOW))
    assert.equal((await all())[0].name, 'ben')
  }
})

test('without an account nothing counts until the address is confirmed', db, async () => {
  const id = await send()
  assert.equal((await all())[0].email, null)
  assert.equal(await personIdOf({ link: personLink(id) }), null)
  assert.deepEqual(await setShown({ link: personLink(id) }, true, NOW), { error: SIGN_IN })
  for (const l of [null, personLink(id), offLink(id), confirmLink(id + 1), confirmLink(id, 'eve@example.com')]) {
    assert.ok('error' in (await confirmPerson(l, NOW)))
    assert.equal(await toConfirm(l), null)
  }
  assert.equal((await all())[0].email, null)
  assert.deepEqual(await toConfirm(confirmLink(id)), { name: 'Ana Test', site: 'https://acme.example' }, 'shown before the button is pressed')
  for (const at of [NOW, plus(1)]) assert.deepEqual(await confirmPerson(confirmLink(id), at), { ok: true, personId: id, name: 'Ana Test', site: 'https://acme.example' })
  assert.deepEqual(await toConfirm(confirmLink(id)), { name: 'Ana Test', site: 'https://acme.example' })
  assert.equal((await all())[0].email, MAIL)
  assert.equal(await personIdOf({ link: personLink(id) }), id)
})

test('a confirm link only confirms, and an intro link never edits the form', db, async () => {
  const id = await join()
  assert.equal(await personIdOf({ link: confirmLink(id) }), null)
  assert.equal(await mySettings({ link: confirmLink(id) }), null)
  for (const link of [confirmLink(id), await linkTo('intro', id, 'aaaaaaaaaa'), offLink(id)]) {
    assert.deepEqual(await savePerson({ ...FORM, name: 'Changed', email: `${ip}@example.com` }, { ...someone(), link }, NOW), { ok: true, confirm: true })
    assert.equal((await sql`select name from intro_people where id = ${id}`)[0].name, 'Ana Test')
    assert.equal((await sql`select email from intro_people order by id desc limit 1`)[0].email, null, 'a form like any other')
  }
})

test('links stop working when the address changes', db, async () => {
  const id = await join({ email: 'old@example.com' })
  const old = [personLink(id, 'old@example.com'), await linkTo('intro', id, 'aaaaaaaaaa')]
  for (const link of old) assert.equal(await personIdOf({ link }), id)
  good(await savePerson({ ...FORM, email: 'new@example.com' }, { ...someone(), link: old[0] }, NOW))
  good(await confirmPerson(confirmLink(id, 'new@example.com'), NOW))
  for (const link of old) assert.equal(await personIdOf({ link }), null)
  assert.equal(await personIdOf({ link: personLink(id, 'NEW@example.com') }), id)
})

test('an opened person link wins over an X account that is somebody else', db, async () => {
  const [id, x] = [await join(), await joinX('x1', 'x1@example.com')]
  const who = { xUserId: 'x1', link: personLink(id) }
  assert.equal(await personIdOf(who), id)
  assert.equal(await personIdOf({ xUserId: 'x1', link: await linkTo('intro', id, 'aaaaaaaaaa') }), x, 'an intro link is for one intro')
  assert.equal(await personIdOf({ xUserId: 'x1', link: personLink(id, 'other@example.com') }), x, 'a dead link is no link')
  good(await savePerson({ ...FORM, name: 'Changed' }, { ...someone(), ...who }, NOW))
  assert.deepEqual((await all()).map((r) => [r.name, r.x_user_id]), [['Changed', null], ['Ana X', 'x1']])
  // The link of an X account keeps the name X gave.
  good(await savePerson({ ...FORM, name: 'Changed', email: 'x1@example.com' }, { ...someone(), link: personLink(x, 'x1@example.com') }, NOW))
  assert.equal((await all())[1].name, 'Ana X')
})

test("somebody else's address, typed by an X account, gets the confirm email and nothing else", db, async () => {
  await seedPerson({ meets: ['developers'], builds: 'growth' })
  await seedNeeder({ needs: ['security'] })
  good(await savePerson({ ...FORM, kind: 'developers', email: 'victim@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
  const id = await idOfX('x1')
  assert.deepEqual(await due(), [[id, addressKey('victim@example.com')]])
  // As a founder and as a person this row would fit; it is in no pair.
  assert.deepEqual(await findMatches(NOW), { made: [], dropped: 0 })
  good(await confirmPerson(confirmLink(id, 'victim@example.com'), NOW))
  assert.equal(good(await findMatches(NOW)).made.length, 2, 'only the confirmed address was missing')
})

test('a changed address waits, and the old one stays in use until it is confirmed', db, async () => {
  for (const kind of ['x', 'email'] as const) {
    await resetKitForTests()
    await sql`insert into creators (x_user_id, handle, handle_lc) values ('x1', 'ana', 'ana')`
    const id = kind === 'x' ? await joinX('x1', 'old@example.com') : await join({ email: 'old@example.com' })
    const change = async (email: string) => good(await savePerson({ ...FORM, builds: 'ai', email }, { ...someone(), ...(kind === 'x' ? { xUserId: 'x1' } : { link: await linkTo('person', id) }) }, NOW))
    const now = async () => (await all()).map((r) => [r.builds, r.email, r.pending_email])
    assert.equal((await change('tpyo@example.com')).confirm, true)
    assert.deepEqual(await now(), [['ai', 'old@example.com', 'tpyo@example.com']])
    assert.equal((await change('new@example.com')).confirm, true)
    assert.ok('error' in (await confirmPerson(confirmLink(id, 'tpyo@example.com'), NOW)), 'only the address that waits')
    good(await confirmPerson(confirmLink(id, 'new@example.com'), NOW))
    assert.deepEqual(await now(), [['ai', 'new@example.com', null]])
    await change('other@example.com')
    assert.equal((await change('new@example.com')).confirm, false)
    assert.deepEqual(await now(), [['ai', 'new@example.com', null]], 'back to their own: nothing waits')
    assert.ok('error' in (await confirmPerson(confirmLink(id, 'other@example.com'), NOW)))
  }
})

// ---- one address, one person ----

test('the database holds one row for an address', db, async () => {
  await seedPerson({ email: 'one@example.com' })
  await assert.rejects(seedPerson({ email: 'ONE@example.com' }), /unique/)
  await assert.rejects(seedPerson({ x: null, email: 'one@example.com' }), /unique/)
})

test('an X account that confirms the address of a row without one becomes that row', db, async () => {
  const id = await join({ email: 'ana@example.com' })
  await seedIntro(id, await seedPerson(), 'refunded', NOW)
  good(await setShown({ link: personLink(id) }, true, NOW))
  good(await savePerson({ ...FORM, builds: 'ai' }, { ...someone(), xUserId: 'x1' }, NOW))
  const x = await idOfX('x1')
  assert.notEqual(x, id)
  const link = confirmLink(x)
  for (const at of [NOW, plus(1)]) assert.deepEqual(await confirmPerson(link, at), { ok: true, personId: null, name: 'Ana X', site: 'https://acme.example' }, 'twice')
  assert.equal(await idOfX('x1'), id, 'one person, with their intros and refunds')
  const [r] = await sql`select * from intro_people where id = ${id}`
  assert.deepEqual([r.name, r.handle, r.photo_url, r.builds, r.email, r.pending_email], ['Ana X', 'Ana_X', 'https://img.example/ana.jpg', 'ai', MAIL, null])
  assert.equal(r.shown, false, 'the new name and photo were never turned on')
  assert.equal((await sql`select 1 from intro_people where id = ${x}`).length, 0)
})

test('nothing moves when either side is somebody already', db, async () => {
  const cases: [string, () => Promise<[number, string]>][] = [
    ['the address has an X account', async () => {
      await joinX('x2', 'held@example.com')
      good(await savePerson({ ...FORM, email: 'held@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
      return [await idOfX('x1'), 'held@example.com']
    }],
    ['a form without an account, for the address of an X account', async () => {
      await joinX('x2', 'held@example.com')
      return [await send({ email: 'held@example.com' }), 'held@example.com']
    }],
    ['the X account has intros', async () => {
      await join({ email: 'held@example.com' })
      const x = await joinX('x1', 'mine@example.com')
      await seedIntro(await seedPerson(), x, 'dropped', NOW)
      good(await savePerson({ ...FORM, email: 'held@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
      return [x, 'held@example.com']
    }],
    ['a person without an account moves to it', async () => {
      await join({ email: 'held@example.com' })
      const id = await join({ email: 'mine@example.com' })
      good(await savePerson({ ...FORM, email: 'held@example.com' }, { ...someone(), link: personLink(id, 'mine@example.com') }, NOW))
      return [id, 'held@example.com']
    }],
  ]
  for (const [what, make] of cases) {
    await fresh()
    const [id, email] = await make()
    const before = await all()
    for (let i = 0; i < 2; i++) assert.deepEqual(await confirmPerson(confirmLink(id, email), NOW), { error: ALREADY_HERE }, what)
    assert.deepEqual(await all(), before, what)
  }
})

test('a stranger who types a known address changes nothing until its owner presses the link', db, async () => {
  const id = await join()
  good(await setShown({ link: personLink(id) }, true, NOW))
  const waiting = await send({ email: 'ANA@example.com', name: 'Not Ana', builds: 'ai' })
  const [mine] = await sql`select * from intro_people where id = ${id}`
  assert.deepEqual([mine.name, mine.builds, mine.shown], ['Ana Test', 'security', true])
  assert.deepEqual(await toConfirm(confirmLink(waiting)), { name: 'Not Ana', site: 'https://acme.example' }, 'she sees what it says first')
  for (const at of [NOW, plus(1)]) assert.deepEqual(await confirmPerson(confirmLink(waiting), at), { ok: true, personId: id, name: 'Not Ana', site: 'https://acme.example' })
  const rows = await all()
  assert.deepEqual(rows.map((r) => [Number(r.id), r.name, r.builds, r.shown]), [[id, 'Not Ana', 'ai', false]])
})

test('confirming turns the switch off only when the name, photo or website changed', db, async () => {
  for (const [o, shown] of [[{ builds: 'ai', needs: [] }, true], [{ name: 'Ana Other' }, false], [{ site: 'other.example' }, false]] as [Partial<PersonInput>, boolean][]) {
    await fresh()
    const id = await join()
    good(await setShown({ link: personLink(id) }, true, NOW))
    good(await confirmPerson(confirmLink(await send(o)), NOW))
    assert.equal((await all())[0].shown, shown, JSON.stringify(o))
  }
})

test('each link confirms what was sent with it, and then the older ones are gone', db, async () => {
  const [a, b] = [await send({ name: 'First' }), await send({ name: 'Second' })]
  assert.equal(good(await confirmPerson(confirmLink(b), NOW)).personId, b)
  assert.ok('error' in (await confirmPerson(confirmLink(a), NOW)))
  assert.deepEqual((await all()).map((r) => r.name), ['Second'])
})

test('confirming waits its turn, and then sees who took the address meanwhile', db, async () => {
  const id = await send()
  const r = await whileHeld('people', () => confirmPerson(confirmLink(id), NOW), (tx) =>
    tx`insert into intro_people (x_user_id, name, kind, meets, builds, site, email) values ('x9', 'Nine', 'ai', '{ai}', 'ai', 'https://nine.example', ${MAIL})`)
  assert.deepEqual(r, { error: ALREADY_HERE })
})

test('what was never confirmed is deleted after a week, but never an X account', db, async () => {
  good(await savePerson({ ...FORM, email: 'x@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
  await send({ email: 'old@example.com' })
  await send({ email: 'week@example.com' }, plus(1))
  await send({}, plus(7.5))
  assert.deepEqual((await all()).map((r) => r.pending_email), ['x@example.com', 'week@example.com', MAIL])
})

// ---- limits ----

test('five an hour from one visitor, and a refused one spends nothing of an address', db, async () => {
  const one = { ip: '10.9.9.9' }
  for (let i = 0; i < INTROS_PER_HOUR; i++) good(await savePerson({ ...FORM, email: `n${i}@example.com` }, one, NOW))
  for (let i = 0; i < INTROS_PER_HOUR; i++) assert.match(((await savePerson(FORM, one, NOW)) as { error: string }).error, /in an hour/)
  assert.equal((await sql`select 1 from intro_addresses where address = ${addressKey(MAIL)}`).length, 0)
  for (let i = 0; i < CONFIRMS_A_DAY; i++) good(await savePerson(FORM, someone(), NOW))
})

test('three links a day to one address, whoever asks, also after a deploy', db, async () => {
  const asks = [{ xUserId: 'x1' }, {}, { xUserId: 'x2' }, {}, { xUserId: 'x1' }]
  const said = async (now: Date) => {
    const out = []
    for (const [i, who] of asks.entries()) {
      forgetIntroLimitsForTests()
      const r = await savePerson({ ...FORM, email: i % 2 ? 'VICTIM@example.com' : 'victim@example.com' }, { ...someone(), ...who }, now)
      out.push('error' in r ? r.error : r.confirm)
    }
    return out
  }
  const three = [true, true, true, LINKS_USED, LINKS_USED]
  assert.deepEqual(await said(NOW), three)
  assert.equal((await due()).length, CONFIRMS_A_DAY)
  assert.deepEqual(await said(plus(0.99)), Array(5).fill(LINKS_USED))
  assert.deepEqual(await said(plus(1)), three)
  await fresh()
  const out = await Promise.all(Array.from({ length: 5 }, () => savePerson(FORM, someone(), NOW)))
  assert.equal(out.filter((r) => 'ok' in r).length, CONFIRMS_A_DAY, 'at once')
  assert.equal((await all()).length, CONFIRMS_A_DAY)
  assert.equal((await due()).length, CONFIRMS_A_DAY)
})

test('someone with a confirmed address can always edit, whatever others did to it', db, async () => {
  await joinX('x1', MAIL)
  for (let i = 0; i < CONFIRMS_A_DAY + 1; i++) await savePerson(FORM, someone(), NOW)
  assert.deepEqual(await savePerson(FORM, someone(), NOW), { error: LINKS_USED, field: 'email' })
  assert.deepEqual(await savePerson({ ...FORM, builds: 'ai' }, { ...someone(), xUserId: 'x1' }, NOW), { ok: true, confirm: false })
  assert.equal((await all())[0].builds, 'ai')
})

// ---- settings ----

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

test('a stop belongs to the address: no form and no other account undoes it, or gets it an email', db, async () => {
  const id = await join()
  await joinX('x1', 'x1@example.com')
  const old = confirmLink(await send({ email: 'ANA@example.com' }))
  const before = await due()
  assert.deepEqual(await stopEmails({ xUserId: 'x1', link: offLink(id) }, plus(0.1)), { ok: true })
  const key = addressKey(MAIL)
  assert.deepEqual(await stops(), [key], 'the address of the link, whoever is signed in')
  assert.deepEqual([...(await stoppedOf(['ANA@example.com', 'x1@example.com']))], ['ana@example.com'])
  const rows = (await all()).length
  assert.deepEqual(await savePerson(FORM, someone(), plus(2)), { ok: true, confirm: true })
  assert.equal((await all()).length, rows, 'nothing could confirm it, so it is not kept')
  assert.deepEqual(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, plus(2)), { ok: true, confirm: true })
  assert.deepEqual(await confirmAgain({ ...someone(), xUserId: 'x1' }, plus(2)), { ok: true, confirm: true }, 'not their address')
  assert.deepEqual(await savePerson(FORM, { ...someone(), link: personLink(id) }, plus(2)), { ok: true, confirm: false })
  assert.deepEqual(await due(), before)
  // A link sent before the stop still proves the address, and undoes nothing.
  good(await confirmPerson(old, plus(3)))
  assert.deepEqual(await stops(), [key])
  assert.equal((await mySettings({ link: personLink(id) }))?.emailsOff, true)
})

test('only a link they asked for themselves turns emails back on', db, async () => {
  const id = await join()
  const me = () => ({ ...someone(), link: personLink(id) })
  assert.deepEqual(await confirmAgain(me(), NOW), { ok: true, confirm: false }, 'nothing to confirm')
  good(await stopEmails(me(), plus(0.1)))
  assert.equal((await stops()).length, 1)
  assert.deepEqual(await confirmAgain(me(), plus(0.2)), { ok: true, confirm: true })
  assert.deepEqual((await due()).at(-1), [id, addressKey(MAIL)])
  assert.equal((await due()).length, 2)
  assert.equal((await stops()).length, 1, 'asking is not enough')
  good(await savePerson(FORM, me(), plus(0.3)))
  good(await confirmPerson(confirmLink(id), plus(0.4)))
  assert.deepEqual(await stops(), [])
  assert.deepEqual(await confirmAgain(someone(), NOW), { error: SIGN_IN })
})

test('they come back to their own address, also while a stopped one waits', db, async () => {
  const id = await join()
  good(await savePerson({ ...FORM, email: 'other@example.com' }, { ...someone(), link: personLink(id) }, NOW))
  for (const email of [MAIL, 'other@example.com']) good(await stopEmails({ link: offLink(id, email) }, plus(0.1)))
  good(await confirmAgain({ ...someone(), link: personLink(id) }, plus(0.2)))
  assert.deepEqual((await due()).at(-1), [id, addressKey(MAIL)])
})

test('the link can be sent again while an address waits, three a day', db, async () => {
  good(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW))
  const again = () => confirmAgain({ ...someone(), xUserId: 'x1' }, NOW)
  good(await again())
  good(await again())
  assert.deepEqual(await again(), { error: LINKS_USED })
  assert.equal((await due()).length, 3)
  const same = { ip: '10.9.9.9', xUserId: 'x1' }
  for (let i = 0; i < INTROS_PER_HOUR; i++) await confirmAgain(same, NOW)
  assert.match(((await confirmAgain(same, NOW)) as { error: string }).error, /in an hour/)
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

test('no answer tells whether an address is known, waiting or stopped, not even the fourth', db, async () => {
  for (const who of [{}, { xUserId: 'x1' }]) {
    await fresh()
    await join({ email: 'known@example.com' })
    await send({ email: 'waiting@example.com' })
    good(await stopEmails({ link: offLink(9999, 'stopped@example.com') }, NOW))
    const said = []
    for (const email of ['new@example.com', 'known@example.com', 'stopped@example.com', 'waiting@example.com']) {
      // One was used above, a day ago.
      const out = []
      for (let i = 0; i < CONFIRMS_A_DAY + 1; i++) out.push(await savePerson({ ...FORM, email }, { ...someone(), ...who }, plus(1.5)))
      said.push(JSON.stringify(out))
    }
    assert.equal(new Set(said).size, 1)
    assert.match(said[0], /at most three/)
  }
})

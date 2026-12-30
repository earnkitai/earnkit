import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { MAX_OTHER } from '../intro-terms'
import { SIGN_IN } from '../home'
import type { Asker } from './base'
import { addressKey, readLink, signLink, type Link } from './links'
import { findMatches } from './match'
import { ALREADY_HERE, CODE_MINUTES, CODE_TRIES, codeFor, CODES_USED, confirmAgain, confirmPerson, CONFIRMS_A_DAY, confirmToSend, forgetIntroLimitsForTests, INTROS_PER_HOUR, mySettings, personIdOf, savePerson, setNeeds, setShown, stopEmails, stoppedOf, WRONG_CODE, type PersonInput } from './people'
import { codeIn, linkTo, seedIntro, seedNeeder, seedPerson, whileHeld } from './test-people'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
const plus = (days: number) => new Date(NOW.getTime() + days * 86_400_000)
const min = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
let ip = 0
/** A new visitor each time, so only the tests about limits meet one. */
const someone = () => ({ ip: `10.0.0.${++ip}` })
const MAIL = 'Ana@example.com'
const FORM: PersonInput = { kind: 'founders', meets: ['developers', 'ai'], builds: 'security', needs: ['growth'], site: 'acme.example/', email: MAIL, name: 'Ana Test' }
const linkFor = (kind: 'person' | 'waiting' | 'off', personId: number, email: string): Link => readLink(signLink({ kind, personId, email }))!
const personLink = (personId: number, email = MAIL) => linkFor('person', personId, email)
const waitLink = (personId: number, email = MAIL) => linkFor('waiting', personId, email)
const offLink = (personId: number, email = MAIL) => linkFor('off', personId, email)
/** The confirm emails that are due, as the row and address they are for. */
const due = async () => (await sql`select person_id, address from intro_emails where kind = 'confirm' order by created_at, person_id`).map((r) => [Number(r.person_id), r.address])
const newest = async () => Number((await sql`select id from intro_people order by id desc limit 1`)[0].id)
const all = () => sql`select * from intro_people order by id`
const good = <T extends object>(r: T): Exclude<T, { error: string }> => {
  assert.ok(!('error' in r), JSON.stringify(r))
  return r as Exclude<T, { error: string }>
}
/** What the page may know of an answer: the rest is a cookie. */
const told = (r: Awaited<ReturnType<typeof savePerson>>) => ('ok' in r ? { ok: r.ok, confirm: r.confirm } : r)
const ASKS = { ok: true, confirm: true }
const wrongOf = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')
/** Types the code of the newest email, in the browser that sent the form. */
const typeIn = async (id: number, email = MAIL, now = NOW) => confirmPerson({ link: waitLink(id, email) }, await codeIn(id, now), now)
const typeX = async (x: string, now = NOW) => confirmPerson({ xUserId: x }, await codeIn(await idOfX(x), now), now)
/** Whose row the person link in signIn opens. */
const signedInAs = (r: Awaited<ReturnType<typeof confirmPerson>>, now = NOW) => personIdOf({ link: readLink(good(r).signIn, now) })

/** Sends the form without an account and returns the waiting row. */
async function send(o: Partial<PersonInput> = {}, now = NOW): Promise<number> {
  const r = good(await savePerson({ ...FORM, ...o }, someone(), now))
  const id = await newest()
  assert.deepEqual([r.confirm, readLink(r.waiting, now)], [true, waitLink(id, o.email)])
  assert.ok((await due()).some(([to, address]) => to === id && address === addressKey(o.email ?? MAIL)))
  return id
}
async function join(o: Partial<PersonInput> = {}): Promise<number> {
  const id = await send(o)
  assert.equal(await signedInAs(await typeIn(id, o.email)), id)
  return id
}
const idOfX = async (x: string) => Number((await sql`select id from intro_people where x_user_id = ${x}`)[0].id)
/** An X account with a confirmed address. */
async function joinX(x: string, email: string): Promise<number> {
  good(await savePerson({ ...FORM, email }, { ...someone(), xUserId: x }, NOW))
  assert.deepEqual(await typeX(x), { ok: true, signIn: null }, 'they sign in with X')
  return idOfX(x)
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

test('of several things that are wrong, the first from the top is said', db, async () => {
  const wrong = { meets: ['other'], kind: 'other', builds: 'other', needs: ['other'], other: {}, name: '', site: '', email: '' } as unknown as PersonInput
  const right: Partial<PersonInput>[] = [{ meets: ['ai'] }, { kind: 'founders' }, { builds: 'security' }, { needs: [] }, { name: 'Ana' }, { site: 'acme.example' }]
  let now = wrong
  for (const field of ['meets', 'kind', 'builds', 'needs', 'name', 'site', 'email']) {
    const r = await savePerson(now, someone(), NOW)
    assert.equal('field' in r && r.field, field)
    now = { ...now, ...right.shift() }
  }
})

test('a name keeps what names have, and loses what cannot be seen', db, async () => {
  for (const [typed, name] of [['J.R. Smith', 'J.R. Smith'], ["  Ana\n O'Neil-Paz Jr. ", "Ana O'Neil-Paz Jr."], ['\u202eAna\u0000 \u200bTest', 'Ana Test'], ['李雷', '李雷']]) {
    await send({ name: typed, email: `n${ip}@example.com` })
    assert.equal((await sql`select name from intro_people order by id desc limit 1`)[0].name, name)
  }
})

test('an X account has one row, with the name and photo X gives now, and saving again changes it', db, async () => {
  const who = { ...someone(), xUserId: 'x1' }
  assert.deepEqual(await savePerson({ ...FORM, name: 'Somebody Famous', other: { meets: 'not picked' } }, who, NOW), { ok: true, confirm: true, waiting: null })
  const [a] = await all()
  assert.deepEqual(await due(), [[Number(a.id), addressKey(MAIL)]])
  assert.deepEqual([a.name, a.handle, a.photo_url, a.site, a.email, a.pending_email, a.shown], ['Ana X', 'Ana_X', 'https://img.example/ana.jpg', 'https://acme.example', null, MAIL, false])
  assert.deepEqual(a.other, {}, 'words only where they picked other')
  assert.deepEqual(await typeX('x1'), { ok: true, signIn: null })
  good(await setShown({ xUserId: 'x1' }, true, NOW))
  await sql`update creators set name = 'Ana New', avatar_url = 'https://img.example/new.jpg', handle = 'ana_new' where x_user_id = 'x1'`
  assert.deepEqual(await savePerson({ ...FORM, builds: 'other', other: { builds: '  Code\n audits ' }, email: 'ANA@example.com' }, who, plus(1)), { ok: true, confirm: false, waiting: null })
  const [b, more] = await all()
  assert.equal(more, undefined)
  assert.deepEqual([b.id, b.name, b.photo_url, b.handle], [a.id, 'Ana New', 'https://img.example/new.jpg', 'ana_new'])
  assert.deepEqual([b.other, b.email, b.pending_email, b.created_at, b.updated_at], [{ builds: 'Code audits' }, MAIL, null, NOW, plus(1)])
  assert.equal((await due()).length, 1)
  assert.deepEqual(await savePerson(FORM, { ...someone(), xUserId: 'gone' }, NOW), { error: SIGN_IN })
})

test('a first form sent twice at once is one person', db, async () => {
  const out = await Promise.all([1, 2].map(() => savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW)))
  assert.deepEqual(out, Array(2).fill({ ok: true, confirm: true, waiting: null }))
  assert.equal((await all()).length, 1)
})

test('an X name that is a web address, or missing, gives way to the handle', db, async () => {
  for (const name of [null, 'ben.eth', 'Ben at acme.com', '\u200b']) {
    await sql`update creators set name = ${name} where x_user_id = 'x2'`
    good(await savePerson({ ...FORM, email: `${ip}@example.com` }, { ...someone(), xUserId: 'x2' }, NOW))
    assert.equal((await all())[0].name, 'ben')
  }
})

test('without an account nothing counts until the code is typed', db, async () => {
  const id = await send()
  assert.equal((await all())[0].email, null)
  for (const link of [personLink(id), waitLink(id)]) {
    assert.equal(await personIdOf({ link }), null)
    assert.deepEqual(await setShown({ link }, true, NOW), { error: SIGN_IN })
  }
  assert.equal(await signedInAs(await typeIn(id)), id)
  assert.deepEqual((await all()).map((r) => [r.email, r.pending_email]), [[MAIL, null]])
})

test('a waiting row opens nothing', db, async () => {
  const id = await join()
  for (const link of [waitLink(id), offLink(id)]) assert.deepEqual([await personIdOf({ link }), await mySettings({ link })], [null, null])
})

// ---- what an emailed link may change ----

test('a form sent with somebody else\'s link open is a form of its own, and shows them nothing', db, async () => {
  const theirs = await join({ email: 'sender@example.com', name: 'Sender' })
  const before = await all()
  const link = personLink(theirs, 'sender@example.com')
  const r = good(await savePerson(FORM, { ...someone(), link }, NOW))
  const id = await newest()
  assert.deepEqual([...(await all())].slice(0, 1), [...before])
  assert.deepEqual([r.confirm, readLink(r.waiting, NOW)], [true, waitLink(id)])
  assert.deepEqual(await mySettings({ link }), { name: 'Sender', makes: null, makesDraft: null, own: false, viaX: false, photo: false, builds: 'security', needs: ['growth'], otherNeeds: null, shown: false, email: 'sender@example.com', pendingEmail: null, emailsOff: false })
  assert.equal(await signedInAs(await typeIn(id)), id, 'and whoever sent it gets their own row')
  assert.deepEqual([...(await all())].slice(0, 1), [...before])
})

test('a forwarded link does not hand over the row or its paid intro', db, async () => {
  const id = await join()
  const code = await seedIntro(id, await seedPerson(), 'paid', NOW)
  const [before] = await sql`select * from intro_people where id = ${id}`
  for (const link of [personLink(id), await linkTo('intro', id, code)]) {
    const email = `other${ip}@example.com`
    good(await savePerson({ ...FORM, email }, { ...someone(), link }, NOW))
    const mine = await newest()
    assert.notEqual(mine, id)
    assert.equal(await signedInAs(await typeIn(mine, email)), mine)
    assert.equal(Number((await sql`select founder_id from intros`)[0].founder_id), id)
    assert.deepEqual((await sql`select * from intro_people where id = ${id}`)[0], before)
  }
})

test('with a link, even their own address does not change the name, the website or the rest before the code', db, async () => {
  for (const [o, shown] of [[{ name: 'Ana Other' }, false], [{ site: 'other.example' }, false], [{ builds: 'ai' }, true]] as [Partial<PersonInput>, boolean][]) {
    for (const kind of ['person', 'intro'] as const) {
      await fresh()
      const id = await join()
      const link = kind === 'person' ? personLink(id) : await linkTo('intro', id, 'aaaaaaaaaa')
      good(await setShown({ link }, true, NOW))
      const row = async () => (await sql`select * from intro_people where id = ${id}`)[0]
      const before = await row()
      assert.deepEqual(told(await savePerson({ ...FORM, ...o }, { ...someone(), link }, NOW)), ASKS)
      assert.deepEqual(await row(), before)
      assert.equal(await signedInAs(await typeIn(await newest())), id, 'the code takes it into their row')
      const after = await row()
      assert.deepEqual([after.name, after.site, after.builds, after.shown], [o.name ?? 'Ana Test', o.site ? 'https://other.example' : 'https://acme.example', o.builds ?? 'security', shown])
    }
  }
})

test('a link alone changes needs, being shown and emails, an intro link like a person link', db, async () => {
  for (const kind of ['person', 'intro'] as const) {
    await fresh()
    const id = await join()
    const who = { link: kind === 'person' ? personLink(id) : await linkTo('intro', id, 'aaaaaaaaaa') }
    good(await setNeeds(who, { needs: ['design'] }, NOW))
    good(await setShown(who, true, NOW))
    good(await stopEmails(who, NOW))
    const s = await mySettings(who)
    assert.deepEqual([s?.needs, s?.shown, s?.emailsOff], [['design'], true, true])
  }
})

test('an address that waits is shown to the X session that typed it, not to a link', db, async () => {
  const x = await joinX('x1', 'x1@example.com')
  good(await savePerson({ ...FORM, email: 'typed@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
  const seen = async (who: Asker) => (await mySettings(who))?.pendingEmail
  const link = personLink(x, 'x1@example.com')
  for (const who of [{ link }, { link, xUserId: 'x2' }, { link: await linkTo('intro', x, 'aaaaaaaaaa') }]) assert.equal(await seen(who), null)
  for (const who of [{ xUserId: 'x1' }, { link, xUserId: 'x1' }]) assert.equal(await seen(who), 'typed@example.com')
})

// ---- the code ----

test("an X account that types somebody's address gets nothing, with what she does in her own browser", db, async () => {
  for (const known of [true, false]) {
    await fresh()
    const victim = known ? await join() : null
    if (victim) await seedIntro(victim, await seedPerson(), 'paid', NOW)
    good(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW))
    const theirs = await idOfX('x1')
    const code = await codeIn(theirs, NOW)
    const before = await all()
    // The code reaches her, and she types it wherever she can.
    const hers = [{}, { xUserId: 'x2' }, { link: waitLink(theirs) }, { link: personLink(theirs) }, ...(victim ? [{ link: personLink(victim) }, { link: waitLink(victim) }] : [])]
    for (const who of hers) assert.deepEqual(await confirmPerson(who, code, NOW), { error: WRONG_CODE })
    assert.deepEqual(await all(), before)
    assert.equal(await personIdOf({ xUserId: 'x1' }), theirs)
    // Her address is still hers to use.
    if (!victim) assert.ok(await join())
    assert.equal((await sql`select x_user_id from intro_people where lower(email) = lower(${MAIL})`)[0].x_user_id, null)
  }
})

test('a code is for the one row it was sent for', db, async () => {
  const [a, b] = [await send(), await send({ email: 'b@example.com' })]
  const code = await codeIn(a, NOW)
  assert.notEqual(code, await codeIn(b, NOW))
  for (const who of [{}, { xUserId: 'x1' }, { link: waitLink(b, 'b@example.com') }, { link: waitLink(a, 'b@example.com') }, { link: personLink(a) }, { link: offLink(a) }]) {
    assert.deepEqual(await confirmPerson(who, code, NOW), { error: WRONG_CODE })
  }
  for (const typed of ['', '12345', '1234567', 'abcdef', null, 123456, {}]) assert.deepEqual(await confirmPerson({ link: waitLink(a) }, typed as string, NOW), { error: WRONG_CODE })
  good(await confirmPerson({ link: waitLink(a) }, ` ${code.slice(0, 3)} ${code.slice(3)} `, NOW))
})

test('five tries, and the sixth is too late also when it is right', db, async () => {
  const id = await send()
  const code = await codeIn(id, NOW)
  const type = (c: string) => confirmPerson({ link: waitLink(id) }, c, NOW)
  for (let i = 0; i < CODE_TRIES; i++) assert.deepEqual(await type(wrongOf(code)), { error: WRONG_CODE })
  assert.deepEqual(await type(code), { error: WRONG_CODE })
  // A new one starts again, and its fifth try still counts.
  good(await confirmAgain({ ...someone(), link: waitLink(id) }, NOW))
  const next = await codeIn(id, NOW)
  for (let i = 0; i < CODE_TRIES - 1; i++) await type(wrongOf(next))
  good(await type(next))
})

test('an old, a replaced and a used code get the answer of a wrong one', db, async () => {
  const id = await send()
  const who = { link: waitLink(id) }
  const first = await codeIn(id, NOW)
  assert.deepEqual(await confirmPerson(who, first, min(CODE_MINUTES)), { error: WRONG_CODE })
  const again = good(await confirmAgain({ ...someone(), ...who }, min(1)))
  assert.deepEqual([again.confirm, readLink(again.waiting, min(1))], [true, waitLink(id)])
  const second = await codeIn(id, min(1))
  assert.notEqual(first, second)
  assert.deepEqual(await confirmPerson(who, first, min(2)), { error: WRONG_CODE })
  good(await confirmPerson(who, second, min(CODE_MINUTES + 0.9)))
  // Used for an answer that changed nothing, it is used too.
  await joinX('x2', 'held@example.com')
  const other = await send({ email: 'held@example.com' })
  const used = await codeIn(other, NOW)
  assert.deepEqual(await confirmPerson({ link: waitLink(other, 'held@example.com') }, used, NOW), { error: ALREADY_HERE })
  assert.deepEqual(await confirmPerson({ link: waitLink(other, 'held@example.com') }, used, NOW), { error: WRONG_CODE })
})

test('the right code twice at once works once', db, async () => {
  good(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW))
  const code = await codeIn(await idOfX('x1'), NOW)
  const out = await Promise.all([1, 2].map(() => confirmPerson({ xUserId: 'x1' }, code, NOW)))
  assert.deepEqual(out.filter((r) => 'ok' in r), [{ ok: true, signIn: null }])
  assert.deepEqual(out.filter((r) => 'error' in r), [{ error: WRONG_CODE }])
})

test('no code is kept, and its email is made from the queued row only while it works', db, async () => {
  const id = await send()
  const [e] = await sql`select * from intro_emails`
  const code = await codeIn(id, NOW)
  assert.deepEqual(await confirmToSend(e.dedupe_key, NOW), { to: MAIL, code })
  assert.match(code, /^\d{6}$/)
  assert.ok(!JSON.stringify([e, await all()]).includes(code))
  // Made from the row, the address and the nonce, each of them.
  assert.equal(new Set([[id, MAIL, e.nonce], [id + 1, MAIL, e.nonce], [id, 'b@example.com', e.nonce], [id, MAIL, 'other']].map(([i, m, n]) => codeFor(i, m, n))).size, 4)
  assert.equal(await confirmToSend(e.dedupe_key, min(CODE_MINUTES)), null, 'too old')
  good(await stopEmails({ link: offLink(id) }, min(1)))
  assert.equal(await confirmToSend(e.dedupe_key, min(2)), null, 'stopped since')
  await sql`delete from intro_addresses`
  good(await confirmAgain({ ...someone(), link: waitLink(id) }, min(3)))
  assert.equal(await confirmToSend(e.dedupe_key, min(4)), null, 'replaced')
  good(await typeIn(id, MAIL, min(4)))
  for (const r of await sql`select dedupe_key from intro_emails`) assert.equal(await confirmToSend(r.dedupe_key, min(5)), null, 'used')
})

test('links stop working when the address changes', db, async () => {
  const id = await joinX('x1', 'old@example.com')
  const old = [personLink(id, 'old@example.com'), await linkTo('intro', id, 'aaaaaaaaaa')]
  for (const link of old) assert.equal(await personIdOf({ link }), id)
  good(await savePerson({ ...FORM, email: 'new@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
  good(await typeX('x1'))
  for (const link of old) assert.equal(await personIdOf({ link }), null)
  assert.equal(await personIdOf({ link: personLink(id, 'NEW@example.com') }), id)
})

test('an opened person link shows its person, and an X account still saves its own row', db, async () => {
  const id = await join()
  const mine = { ...FORM, email: 'x1@example.com' }
  const open = { xUserId: 'x1', link: personLink(id) }
  // Also the first time, when the account has no row yet.
  good(await savePerson(mine, { ...someone(), ...open }, NOW))
  good(await confirmPerson(open, await codeIn(await idOfX('x1'), NOW), NOW))
  const x = await idOfX('x1')
  assert.notEqual(x, id)
  assert.equal(await personIdOf(open), id)
  assert.equal(await personIdOf({ xUserId: 'x1', link: await linkTo('intro', id, 'aaaaaaaaaa') }), x, 'an intro link is for one intro')
  assert.equal(await personIdOf({ xUserId: 'x1', link: personLink(id, 'other@example.com') }), x, 'a dead link is no link')
  assert.deepEqual(told(await savePerson({ ...mine, builds: 'ai' }, { ...someone(), ...open }, NOW)), { ok: true, confirm: false })
  assert.deepEqual((await all()).map((r) => [r.name, r.builds, r.email]), [['Ana Test', 'security', MAIL], ['Ana X', 'ai', 'x1@example.com']])
  // The settings change the row they show.
  assert.equal((await mySettings(open))?.name, 'Ana Test')
  good(await setNeeds(open, { needs: ['design'] }, NOW))
  good(await setShown(open, true, NOW))
  good(await stopEmails(open, NOW))
  assert.deepEqual((await all()).map((r) => [r.needs, r.shown]), [[['design'], true], [['growth'], false]])
  assert.deepEqual(await stops(), [addressKey(MAIL)])
})

test('the row of an X account is changed by that account only, not by its link', db, async () => {
  const x = await joinX('x1', 'x1@example.com')
  const before = await all()
  const who = () => ({ ...someone(), link: personLink(x, 'x1@example.com') })
  assert.deepEqual(told(await savePerson({ ...FORM, email: 'x1@example.com' }, who(), NOW)), ASKS)
  assert.deepEqual(await typeIn(await newest(), 'x1@example.com'), { error: ALREADY_HERE })
  await sql`delete from intro_people where id <> ${x}`
  good(await stopEmails(who(), NOW))
  assert.deepEqual(await confirmAgain(who(), NOW), { error: SIGN_IN }, 'it could not type the code')
  assert.deepEqual(await all(), before)
})

test("somebody else's address, typed by an X account, gets one email and nothing else", db, async () => {
  await seedPerson({ meets: ['developers'], builds: 'growth' })
  await seedNeeder({ needs: ['security'] })
  good(await savePerson({ ...FORM, kind: 'developers', email: 'victim@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
  const id = await idOfX('x1')
  assert.deepEqual(await due(), [[id, addressKey('victim@example.com')]])
  // As a founder and as a person this row would fit; it is in no pair.
  assert.deepEqual(await findMatches(NOW), { made: [], dropped: 0 })
  good(await typeX('x1'))
  assert.equal(good(await findMatches(NOW)).made.length, 2, 'only the confirmed address was missing')
})

test('a changed address waits, and the old one stays in use until it is confirmed', db, async () => {
  const id = await joinX('x1', 'old@example.com')
  const change = async (email: string) => good(await savePerson({ ...FORM, builds: 'ai', email }, { ...someone(), xUserId: 'x1' }, NOW))
  const now = async () => (await all()).map((r) => [r.builds, r.email, r.pending_email])
  const type = (code: string) => confirmPerson({ xUserId: 'x1' }, code, NOW)
  assert.equal((await change('tpyo@example.com')).confirm, true)
  const typo = await codeIn(id, NOW)
  assert.deepEqual(await now(), [['ai', 'old@example.com', 'tpyo@example.com']])
  assert.equal((await change('new@example.com')).confirm, true)
  assert.deepEqual(await type(typo), { error: WRONG_CODE }, 'only the address that waits')
  good(await type(await codeIn(id, NOW)))
  assert.deepEqual(await now(), [['ai', 'new@example.com', null]])
  await change('other@example.com')
  const other = await codeIn(id, NOW)
  assert.equal((await change('new@example.com')).confirm, false)
  assert.deepEqual(await now(), [['ai', 'new@example.com', null]], 'back to their own: nothing waits')
  assert.deepEqual(await type(other), { error: WRONG_CODE })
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
  assert.deepEqual(await typeX('x1'), { ok: true, signIn: null })
  assert.equal(await idOfX('x1'), id, 'one person, with their intros and refunds')
  const [r] = await sql`select * from intro_people where id = ${id}`
  assert.deepEqual([r.name, r.handle, r.photo_url, r.builds, r.email, r.pending_email], ['Ana X', 'Ana_X', 'https://img.example/ana.jpg', 'ai', MAIL, null])
  assert.equal(r.shown, false, 'the new name and photo were never turned on')
  assert.equal((await sql`select 1 from intro_people where id = ${x}`).length, 0)
})

test('nothing moves when either side is somebody already', db, async () => {
  const cases: [string, () => Promise<[number, Asker]>][] = [
    ['the address has an X account', async () => {
      await joinX('x2', 'held@example.com')
      good(await savePerson({ ...FORM, email: 'held@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
      return [await idOfX('x1'), { xUserId: 'x1' }]
    }],
    ['a form without an account, for the address of an X account', async () => {
      await joinX('x2', 'held@example.com')
      const id = await send({ email: 'held@example.com' })
      return [id, { link: waitLink(id, 'held@example.com') }]
    }],
    ['the X account has intros', async () => {
      await join({ email: 'held@example.com' })
      const x = await joinX('x1', 'mine@example.com')
      await seedIntro(await seedPerson(), x, 'dropped', NOW)
      good(await savePerson({ ...FORM, email: 'held@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
      return [x, { xUserId: 'x1' }]
    }],
  ]
  for (const [what, make] of cases) {
    await fresh()
    const [id, who] = await make()
    const before = await all()
    assert.deepEqual(await confirmPerson(who, await codeIn(id, NOW), NOW), { error: ALREADY_HERE }, what)
    assert.deepEqual([...(await all())], before.map((r) => (Number(r.id) === id ? { ...r, code_nonce: null } : r)), what)
  }
})

test('the same person comes back without their link: their row takes the new answers once the code is typed', db, async () => {
  const id = await join()
  good(await setShown({ link: personLink(id) }, true, NOW))
  const waiting = await send({ email: 'ANA@example.com', name: 'Ana Other', builds: 'ai' })
  const [mine] = await sql`select * from intro_people where id = ${id}`
  assert.deepEqual([mine.name, mine.builds, mine.shown], ['Ana Test', 'security', true])
  assert.equal(await signedInAs(await typeIn(waiting, 'ANA@example.com')), id)
  assert.deepEqual((await all()).map((r) => [Number(r.id), r.name, r.builds, r.shown]), [[id, 'Ana Other', 'ai', false]])
})

test('confirming turns the switch off only when the name, photo or website changed', db, async () => {
  for (const [o, shown] of [[{ builds: 'ai', needs: [] }, true], [{ name: 'Ana Other' }, false], [{ site: 'other.example' }, false]] as [Partial<PersonInput>, boolean][]) {
    await fresh()
    const id = await join()
    good(await setShown({ link: personLink(id) }, true, NOW))
    good(await typeIn(await send(o)))
    assert.equal((await all())[0].shown, shown, JSON.stringify(o))
  }
})

test('each code confirms what was sent with it, and then the older forms are gone', db, async () => {
  const [a, b] = [await send({ name: 'First' }), await send({ name: 'Second' })]
  const old = await codeIn(a, NOW)
  assert.equal(await signedInAs(await typeIn(b)), b)
  assert.deepEqual(await confirmPerson({ link: waitLink(a) }, old, NOW), { error: WRONG_CODE })
  assert.deepEqual(await confirmAgain({ ...someone(), link: waitLink(a) }, NOW), { error: SIGN_IN })
  assert.deepEqual((await all()).map((r) => r.name), ['Second'])
})

test('a new code for a row that is deleted meanwhile says to sign in again', db, async () => {
  const id = await send()
  const r = await whileHeld((tx) => tx`select 1 from intro_people where id = ${id} for update`, () => confirmAgain({ ...someone(), link: waitLink(id) }, NOW), (tx) => tx`delete from intro_people where id = ${id}`)
  assert.deepEqual(r, { error: SIGN_IN })
})

test('confirming waits its turn, and then sees who took the address meanwhile', db, async () => {
  const id = await send()
  const code = await codeIn(id, NOW)
  const r = await whileHeld('people', () => confirmPerson({ link: waitLink(id) }, code, NOW), (tx) =>
    tx`insert into intro_people (x_user_id, name, kind, meets, builds, site, email) values ('x9', 'Nine', 'ai', '{ai}', 'ai', 'https://nine.example', ${MAIL})`)
  assert.deepEqual(r, { error: ALREADY_HERE })
})

test('what was never confirmed is deleted after a day, but never an X account', db, async () => {
  good(await savePerson({ ...FORM, email: 'x@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
  await send({ email: 'old@example.com' })
  await send({ email: 'later@example.com' }, plus(0.2))
  await send({}, plus(1.1))
  assert.deepEqual((await all()).map((r) => r.pending_email), ['x@example.com', 'later@example.com', MAIL])
})

// ---- limits ----

test('five an hour from one visitor, and a refused one spends nothing of an address', db, async () => {
  const one = { ip: '10.9.9.9' }
  for (let i = 0; i < INTROS_PER_HOUR; i++) good(await savePerson({ ...FORM, email: `n${i}@example.com` }, one, NOW))
  for (let i = 0; i < INTROS_PER_HOUR; i++) assert.match(((await savePerson(FORM, one, NOW)) as { error: string }).error, /in an hour/)
  assert.equal((await sql`select 1 from intro_addresses where address = ${addressKey(MAIL)}`).length, 0)
  for (let i = 0; i < CONFIRMS_A_DAY; i++) good(await savePerson(FORM, someone(), NOW))
})

test('three codes a day to one address, whoever asks, also after a deploy', db, async () => {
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
  const three = [true, true, true, CODES_USED, CODES_USED]
  assert.deepEqual(await said(NOW), three)
  assert.equal((await due()).length, CONFIRMS_A_DAY)
  assert.deepEqual(await said(plus(0.99)), Array(5).fill(CODES_USED))
  assert.deepEqual(await said(plus(1)), three)
  await fresh()
  const out = await Promise.all(Array.from({ length: 5 }, () => savePerson(FORM, someone(), NOW)))
  assert.equal(out.filter((r) => 'ok' in r).length, CONFIRMS_A_DAY, 'at once')
  assert.equal((await all()).length, CONFIRMS_A_DAY)
  assert.equal((await due()).length, CONFIRMS_A_DAY)
})

test('an X account with a confirmed address can always edit, whatever others did to it', db, async () => {
  await joinX('x1', MAIL)
  for (let i = 0; i < CONFIRMS_A_DAY + 1; i++) await savePerson(FORM, someone(), NOW)
  assert.deepEqual(await savePerson(FORM, someone(), NOW), { error: CODES_USED, field: 'email' })
  assert.deepEqual(await savePerson({ ...FORM, builds: 'ai' }, { ...someone(), xUserId: 'x1' }, NOW), { ok: true, confirm: false, waiting: null })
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
  assert.deepEqual(await mySettings(me), { name: 'Ana Test', makes: null, makesDraft: null, own: false, viaX: false, photo: false, builds: 'other', needs: ['other'], otherNeeds: 'A designer', shown: true, email: MAIL, pendingEmail: null, emailsOff: false })
  good(await setShown(me, false, NOW))
  assert.deepEqual(await setNeeds(me, { needs: [] }, NOW), { ok: true })
  assert.deepEqual([(await mySettings(me))?.needs, (await mySettings(me))?.shown], [[], false])
  for (const nobody of [{}, { xUserId: 'x1' }, { link: offLink(id) }, { link: waitLink(id) }]) {
    assert.deepEqual(await setNeeds(nobody, { needs: [] }, NOW), { error: SIGN_IN })
    assert.deepEqual(await setShown(nobody, true, NOW), { error: SIGN_IN })
    assert.equal(await mySettings(nobody), null)
  }
})

test('a stop belongs to the address: no form and no other account undoes it, or gets it an email', db, async () => {
  const id = await join()
  await joinX('x1', 'x1@example.com')
  const waiting = await send({ email: 'ANA@example.com' })
  const old = await codeIn(waiting, NOW)
  assert.deepEqual(await stopEmails({ xUserId: 'x1', link: offLink(id) }, min(5)), { ok: true })
  const key = addressKey(MAIL)
  assert.deepEqual(await stops(), [key], 'the address of the link, whoever is signed in')
  assert.deepEqual([...(await stoppedOf(['ANA@example.com', 'x1@example.com']))], ['ana@example.com'])
  // A code sent before the stop still proves the address, and undoes nothing.
  assert.equal(await signedInAs(await confirmPerson({ link: waitLink(waiting) }, old, min(10)), min(10)), id)
  assert.deepEqual(await stops(), [key])
  const before = await due()
  const sent = good(await savePerson(FORM, someone(), plus(2)))
  assert.ok(sent.confirm && sent.waiting, 'the usual answer')
  assert.deepEqual(await confirmPerson({ link: readLink(sent.waiting, plus(2)) }, '000000', plus(2)), { error: WRONG_CODE })
  assert.deepEqual(told(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, plus(2))), ASKS)
  assert.deepEqual(told(await confirmAgain({ ...someone(), xUserId: 'x1' }, plus(2)) as never), ASKS, 'not their address')
  assert.deepEqual(told(await savePerson(FORM, { ...someone(), link: personLink(id) }, plus(3.5))), ASKS)
  assert.deepEqual(await due(), before)
  assert.equal((await mySettings({ link: personLink(id) }))?.emailsOff, true)
})

test('only a code they asked for themselves turns emails back on', db, async () => {
  const id = await join()
  const me = () => ({ ...someone(), link: personLink(id) })
  assert.deepEqual(await confirmAgain(me(), NOW), { ok: true, confirm: false, waiting: null }, 'nothing to confirm')
  good(await stopEmails(me(), min(1)))
  const r = good(await confirmAgain(me(), min(2)))
  assert.deepEqual([r.confirm, readLink(r.waiting, min(2))], [true, waitLink(id)])
  assert.deepEqual((await due()).at(-1), [id, addressKey(MAIL)])
  assert.equal((await due()).length, 2)
  assert.equal((await stops()).length, 1, 'asking is not enough')
  good(await savePerson(FORM, me(), min(3)))
  assert.equal(await signedInAs(await typeIn(id, MAIL, min(4)), min(4)), id)
  assert.deepEqual(await stops(), [])
  assert.deepEqual(await confirmAgain(someone(), NOW), { error: SIGN_IN })
})

test('they come back to their own address, also while a stopped one waits', db, async () => {
  const id = await joinX('x1', MAIL)
  good(await savePerson({ ...FORM, email: 'other@example.com' }, { ...someone(), xUserId: 'x1' }, NOW))
  for (const email of [MAIL, 'other@example.com']) good(await stopEmails({ link: offLink(id, email) }, plus(0.1)))
  good(await confirmAgain({ ...someone(), xUserId: 'x1' }, plus(0.2)))
  assert.deepEqual((await due()).at(-1), [id, addressKey(MAIL)])
})

test('the code can be sent again while an address waits, three a day', db, async () => {
  good(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW))
  const again = () => confirmAgain({ ...someone(), xUserId: 'x1' }, NOW)
  good(await again())
  good(await again())
  assert.deepEqual(await again(), { error: CODES_USED })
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
  // The stop link in that first email works, though nothing was ever confirmed.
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
      for (let i = 0; i < CONFIRMS_A_DAY + 1; i++) {
        const r = await savePerson({ ...FORM, email }, { ...someone(), ...who }, plus(1.5))
        out.push([told(r), 'ok' in r && r.waiting !== null, await confirmPerson({ ...who, link: 'ok' in r ? readLink(r.waiting, plus(1.5)) : null }, 'ok' in r ? '000000' : '', plus(1.5))])
      }
      said.push(JSON.stringify(out))
    }
    assert.equal(new Set(said).size, 1)
    assert.match(said[0], /at most three/)
  }
})

test('a typed name holds no digit, no money, not our own name and one alphabet', db, async () => {
  const own = 'Just your own name here, in letters.'
  const one = 'Please write your name in one alphabet.'
  const bad: [string, string[]][] = [
    [own, ['Free $500 bonus', 'Free \u20ac bonus', 'Call 415 now', 'Ana \u0665']],
    [own, ['EarnKit', 'The EARNKIT team', 'Earn Kit support', 'E.a.r.n-K.i.t', 'E\u200Barnkit', 'Ear\u0301nk\u00eet', '\uff25\uff41\uff52\uff4e\uff2b\uff49\uff54', 'MyEarnKit', 'MyEa\u0301rnKit', 'Earn\u3164Kit']],
    ['Put a space after the dot.', ['S.Ravi', 'Md.Rahman', 'acme.com']],
    [one, ['\u0410na Test', 'E\u0430rnKit', 'Ana T\u03b5st']],
  ]
  for (const [error, names] of bad) for (const name of names) assert.deepEqual(await savePerson({ ...FORM, name }, someone(), NOW), { error, field: 'name' }, name)
  assert.deepEqual(await savePerson({ ...FORM, name: '\u3164' }, someone(), NOW), { error: 'Add your name.', field: 'name' })
})
test('made-up names in any one script pass', db, async () => {
  const names = ['Ana Test', "J.R. O'Neverly", 'Zo\u00eb A\u011fao\u011flutest', 'Anne-Marie d\u2019Exemple', '\u0141ucja \u017b\u00f3\u0142tkowa', 'Nguy\u1ec5n Th\u1eed', '\u0130pek \u0131\u015f\u0131k', 'Ahearn Kitson', 'Earn Kittipong', 'S. Ravi',
    '\u0410\u043d\u043d\u0430 \u041f\u0440\u0438\u043c\u0435\u0440\u043e\u0432\u0430-\u0419\u043e\u0432\u0430', '\u0386\u03bd\u03bd\u03b1 \u03a0\u03b1\u03c1\u03ac\u03b4\u03b5\u03b9\u03b3\u03bc\u03b1', '\u674e\u4f8b\u5b50', '\u5c71\u7530 \u30c6\u30b9\u30c8', '\uae40\uc608\uc2dc', '\u0906\u0936\u093e \u0928\u092e\u0942\u0928\u093e', '\u0644\u064a\u0644\u0649 \u0645\u062b\u0627\u0644', '\u05d3\u05e0\u05d4 \u05d3\u05d5\u05d2\u05de\u05d4', '\u0e2a\u0e21\u0e0a\u0e32\u0e22 \u0e15\u0e31\u0e27\u0e2d\u0e22\u0e48\u0e32\u0e07', '\u0531\u0576\u0576\u0561 \u0555\u0580\u056b\u0576\u0561\u056f']
  for (const [i, name] of names.entries()) assert.equal('error' in (await savePerson({ ...FORM, name, email: `n${i}@example.com` }, { ...someone(), ip: `n${i}` }, NOW)), false, name)
})
test('an X name with money, our name or two alphabets gives way to the handle; digits stay', db, async () => {
  for (const [i, [name, shown]] of [['Win $500', 'plain'], ['Earn Kit Support', 'plain'], ['\u0410na', 'plain'], ['Ana 2049', 'Ana 2049']].entries()) {
    await sql`insert into creators ${sql({ x_user_id: `xn${i}`, handle: `plain${i}`, handle_lc: `plain${i}`, name, avatar_url: null } as any)}`
    assert.equal('error' in (await savePerson({ ...FORM, email: `x${i}@example.com` }, { ...someone(), xUserId: `xn${i}`, ip: `x${i}` }, NOW)), false)
    assert.equal((await sql`select name from intro_people where x_user_id = ${`xn${i}`}`)[0].name, shown === 'plain' ? `plain${i}` : shown)
  }
})

test('a joiner stays where the spelling needs it, and nowhere else', db, async () => {
  const kept = ['\u0639\u0644\u06cc\u200c\u0646\u0645\u0648\u0646\u0647', '\u0dc1\u0dca\u200d\u0dbb\u0dd3 \u0db4\u0dbb']
  const cases = [...kept.map((n) => [n, n]), ['An\u200da T\u200cest\u200d', 'Ana Test'], ['\u0410\u200d\u043d\u043d\u0430', '\u0410\u043d\u043d\u0430'], ['\u0639\u200c\u200c\u0639\u200c', '\u0639\u0639']]
  for (const [i, [typed, name]] of cases.entries()) {
    good(await savePerson({ ...FORM, name: typed, email: `j${i}@example.com` }, someone(), NOW))
    assert.equal((await sql`select name from intro_people where id = ${await newest()}`)[0].name, name)
  }
})
test('someone turned away stays so when their X account takes over the row', db, async () => {
  const mine = await join()
  await sql`update intro_people set turned_away_at = ${NOW} where id = ${mine}`
  good(await savePerson(FORM, { ...someone(), xUserId: 'x1' }, NOW))
  good(await typeX('x1'))
  assert.equal((await sql`select turned_away_at from intro_people where id = ${mine}`)[0].turned_away_at !== null, true)
  // And the other way round: it was the X account's own row that was turned away.
  const other = await join({ email: 'other@example.com' })
  await joinX('x2', 'x2@example.com')
  await sql`update intro_people set turned_away_at = ${NOW} where x_user_id = 'x2'`
  good(await savePerson({ ...FORM, email: 'other@example.com' }, { ...someone(), xUserId: 'x2' }, NOW))
  good(await typeX('x2'))
  const [r] = await sql`select id, turned_away_at from intro_people where x_user_id = 'x2'`
  assert.deepEqual([Number(r.id), r.turned_away_at !== null], [other, true])
})

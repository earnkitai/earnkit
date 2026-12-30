import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { saidTheyMet, type IntroState } from './intro'
import { lookOf } from './people'
import { approveNow, later, linkTo, lookNow, OWNER, seedIntro, seedNeeder, seedPerson, stop } from './test-people'
import { logoOfOther, myIntros, viewIntro, viewOrLook, type FounderView, type OwnerView, type PersonView } from './view'

const db = { skip: isTestDb() ? false : 'needs a local earnkit_test database' }
const NOW = new Date('2027-01-10T10:00:00Z')
process.env.KIT_OWNER_X_IDS = OWNER
const STATES: IntroState[] = ['found', 'asked', 'yes', 'paid', 'introduced', 'met', 'dropped', 'no', 'expired', 'passed', 'refund_asked', 'refunding', 'refunded']
const REVEALED = ['paid', 'introduced', 'met', 'refund_asked']
const FOUNDER = { xUserId: 'x-f' }
const PERSON = { xUserId: 'marker-xid' }

let f = 0
let p = 0
/** Everything about the person that could say who they are, each with a word no other field has. */
async function fresh() {
  await resetKitForTests()
  f = await seedPerson({ x: 'x-f', name: 'Fay Founder', email: 'fay@example.com', builds: 'security', other: { meets: 'fay-private-words' } })
  // An id that no price or count can be mistaken for.
  await sql`select setval('kit.intro_people_id_seq', 987654320)`
  p = await seedNeeder({ x: 'marker-xid', name: 'Marker Name', email: 'marker-email@marker-host.example', site: 'https://marker-site.example', kind: 'other', needs: ['security', 'other'], other: { kind: 'marker-kind', meets: 'marker-meets', builds: 'marker-builds', needs: 'marker-needs' } })
  await sql`update intro_people set handle = 'marker_handle', photo_url = 'https://img.example/marker-photo.jpg', logo = 'marker-logo', logo_type = 'image/marker' where id = ${p}`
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

test('before the founder pays, nothing they get says who it is', db, async () => {
  assert.equal(p, 987654321)
  for (const state of STATES) {
    await fresh()
    const code = await seedIntro(f, p, state, NOW)
    const views = [await viewIntro(code, FOUNDER, NOW), await viewIntro(code, { link: await linkTo('intro', f, code) }, NOW), await myIntros(FOUNDER, NOW), await myIntros({ link: await linkTo('person', f) }, NOW)]
    for (const v of views) {
      const text = JSON.stringify(v)
      if (REVEALED.includes(state)) assert.match(text, /Marker Name/, state)
      else assert.doesNotMatch(text, /marker|987654321/i, state)
      // Not even after paying: the two meet in the email we send them both.
      assert.doesNotMatch(text, /marker-(email|xid|kind|meets|builds|needs|logo)|987654321/, state)
    }
  }
})

test('a payment that came too late shows nobody', db, async () => {
  for (const state of ['refunding', 'refunded'] as const) {
    await fresh()
    assert.doesNotMatch(JSON.stringify(await viewIntro(await seedIntro(f, p, state, NOW, { why: 'late' }), FOUNDER, NOW)), /marker/i)
  }
})

test('what the founder sees, before and after', db, async () => {
  const code = await seedIntro(f, p, 'yes', NOW)
  const before: FounderView = { side: 'founder', code, state: 'yes', kind: 'developers', need: 'security', team: 'small', timing: 'month', priceCents: 40_000, refundWhy: null, checking: false, moneyBack: null, bookingLink: null, unreachable: false, paymentReturned: false, person: null }
  assert.deepEqual(await viewIntro(code, FOUNDER, NOW), before)
  await sql`update intros set state = 'paid', payment_id = 'pi_1', founder_address = '0123456789012345678901', paid_at = ${NOW}`
  assert.deepEqual(await viewIntro(code, FOUNDER, NOW), { ...before, state: 'paid', person: { name: 'Marker Name', photoUrl: 'https://img.example/marker-photo.jpg', handle: 'marker_handle', site: 'https://marker-site.example', logo: true } })
})

test('a payment that went back is told while they can still pay, and only then', db, async () => {
  const code = await seedIntro(f, p, 'yes', NOW)
  await sql`insert into intro_returns (payment_id, intro_id, why, cents) select 'pi_0', id, 'amount', 100 from intros`
  const told = async () => ((await viewIntro(code, FOUNDER, NOW)) as { paymentReturned?: boolean }).paymentReturned
  assert.equal(await told(), true)
  assert.equal(((await myIntros(FOUNDER, NOW))[0] as { paymentReturned?: boolean }).paymentReturned, true)
  await sql`update intros set state = 'paid', payment_id = 'pi_1', founder_address = '0123456789012345678901', paid_at = ${NOW}`
  assert.equal(await told(), false)
  assert.doesNotMatch(JSON.stringify(await viewIntro(code, PERSON, NOW)), /eturned/)
})

test('each side sees its own state, and nothing before anyone is asked', db, async () => {
  const seen: Record<string, [string | undefined, string | undefined]> = {}
  for (const state of STATES) {
    await fresh()
    const code = await seedIntro(f, p, state, NOW)
    seen[state] = [((await viewIntro(code, FOUNDER, NOW)) as FounderView | null)?.state, ((await viewIntro(code, PERSON, NOW)) as PersonView | null)?.state]
    assert.equal((await myIntros(FOUNDER, NOW)).length, seen[state][0] && seen[state][0] !== 'over' ? 1 : 0, state)
    assert.equal((await myIntros(PERSON, NOW)).length, seen[state][1] ? 1 : 0)
  }
  assert.deepEqual(seen, {
    found: [undefined, undefined], dropped: [undefined, undefined], asked: ['waiting', 'asked'], yes: ['yes', 'yes'], paid: ['paid', 'yes'], introduced: ['introduced', 'introduced'],
    met: ['met', 'introduced'], no: ['over', 'no'], expired: ['over', 'over'], passed: ['over', 'over'], refund_asked: ['refund_asked', 'over'], refunding: ['refunding', 'over'], refunded: ['refunded', 'over'],
  })
})

test('the person sees who would like to meet them, and nothing about money or private words', db, async () => {
  const code = await seedIntro(f, p, 'asked', NOW)
  const v = (await viewIntro(code, PERSON, NOW)) as PersonView
  assert.deepEqual([v.side, v.state, v.need, v.builds, v.buildsWords, v.founder.name], ['person', 'asked', 'security', 'security', null, 'Fay Founder'])
  assert.doesNotMatch(JSON.stringify(v), /fay@|fay-private|x-f|price|refund/i)
})

test('the person sees the founder as the owner approved them, whatever changed since', db, async () => {
  for (const state of ['asked', 'yes', 'paid', 'introduced', 'met'] as const) {
    await fresh()
    await sql`update intro_people set other = ${sql.json({ builds: 'Audits' })} where id = ${f}`
    const code = await seedIntro(f, p, state, NOW)
    const seen = async () => [(await viewIntro(code, PERSON, NOW)) as PersonView, (await myIntros(PERSON, NOW))[0] as PersonView]
    const before = await seen()
    assert.equal(before[0].buildsWords, 'Audits')
    await sql`update intro_people set name = 'Changed', handle = 'changed', site = 'https://changed.example', photo_url = 'https://img.example/changed.jpg', builds = 'ai', other = ${sql.json({ builds: 'Changed' })} where id = ${f}`
    assert.deepEqual(await seen(), before, state)
    assert.equal(((await viewIntro(code, { xUserId: OWNER }, NOW)) as OwnerView).founder.name, 'Changed', 'the owner sees the change')
    const owners = (await viewIntro(code, { xUserId: OWNER }, NOW)) as OwnerView
    assert.equal(lookOf(owners.founder), await lookNow(f), 'what the page makes is what ask compares')
    await approveNow(f)
    for (const v of await seen()) {
      assert.deepEqual([v.builds, v.buildsWords, v.founder], ['ai', 'Changed', { name: 'Changed', photoUrl: 'https://img.example/changed.jpg', handle: 'changed', site: 'https://changed.example', logo: false }], state)
    }
  }
})
test('while they are asked whether they met, the person sees the question for three days, and never a word about money', db, async () => {
  const code = await seedIntro(f, p, 'refund_asked', NOW, { why: 'not_met', by: 'person' })
  const person = async (at = NOW) => (await viewIntro(code, PERSON, at)) as PersonView
  assert.deepEqual([(await person()).state, (await person(later(NOW, 3, -1))).state, (await person(later(NOW, 3))).state], ['did_you_meet', 'did_you_meet', 'over'])
  assert.doesNotMatch(JSON.stringify([await person(), await myIntros(PERSON, NOW)]), /money|refund|price|40000|not_met|checking/i)
  const founder = async () => (await viewIntro(code, FOUNDER, NOW)) as Extract<FounderView, { checking: boolean }>
  assert.deepEqual([(await founder()).checking, (await founder()).person?.name], [true, 'Marker Name'])
  await saidTheyMet(code, PERSON, 'met', NOW)
  assert.equal((await person()).state, 'told')
  assert.equal((await founder()).checking, false)
  assert.doesNotMatch(JSON.stringify(await founder()), /says|"met"/, 'what the other said is the owner’s to know')
  const o = (await viewIntro(code, { xUserId: OWNER }, NOW)) as OwnerView
  assert.deepEqual([o.refundBy, o.personAsked, o.personSays], ['owner', true, 'met'])
})
test('a new logo waits for the owner with the new website', db, async () => {
  const code = await seedIntro(f, p, 'asked', NOW)
  await sql`update intro_people set logo = '\\x01', logo_type = 'image/png' where id = ${f}`
  const logo = async () => [((await viewIntro(code, PERSON, NOW)) as PersonView).founder.logo, (await logoOfOther(code, PERSON, NOW)) !== null]
  assert.deepEqual(await logo(), [true, true])
  await sql`update intro_people set site = 'https://changed.example' where id = ${f}`
  assert.deepEqual(await logo(), [false, false])
  await approveNow(f)
  assert.deepEqual(await logo(), [true, true])
})
test('a founder nobody approved is shown to nobody', db, async () => {
  const code = await seedIntro(f, p, 'asked', NOW)
  await sql`update intro_people set approved = null`
  assert.equal(await viewIntro(code, PERSON, NOW), null)
  assert.deepEqual(await myIntros(PERSON, NOW), [])
})

test('the booking link reaches the person only with the introduction', db, async () => {
  const code = await seedIntro(f, p, 'introduced', NOW)
  await sql`update intros set booking_link = 'https://calendly.com/fay/intro'`
  assert.equal(((await viewIntro(code, PERSON, NOW)) as PersonView).bookingLink, 'https://calendly.com/fay/intro')
  await sql`update intros set state = 'refunding', refund_why = 'not_met'`
  assert.equal(((await viewIntro(code, PERSON, NOW)) as PersonView).bookingLink, null)
})

test('time that ran out shows before the sweep has been', db, async () => {
  const code = await seedIntro(f, p, 'yes', NOW)
  assert.equal(((await viewIntro(code, FOUNDER, later(NOW, 7, -1))) as FounderView).state, 'yes')
  assert.equal(((await viewIntro(code, FOUNDER, later(NOW, 7))) as FounderView).state, 'over')
  assert.equal((await myIntros(FOUNDER, later(NOW, 7, -1))).length, 1)
  assert.equal((await myIntros(FOUNDER, later(NOW, 7))).length, 0)
  assert.equal(((await myIntros(PERSON, later(NOW, 7)))[0]).state, 'over')
})

test('while we wait the founder sees the kind of person only, and of an end only that it is over', db, async () => {
  const waiting = await seedIntro(f, p, 'asked', NOW)
  assert.deepEqual(await viewIntro(waiting, FOUNDER, NOW), { side: 'founder', code: waiting, state: 'waiting', kind: 'other' })
  assert.deepEqual(await myIntros(FOUNDER, NOW), [{ side: 'founder', code: waiting, state: 'waiting', kind: 'other' }])
  for (const state of ['no', 'expired', 'passed'] as const) {
    await fresh()
    const code = await seedIntro(f, p, state, NOW)
    assert.deepEqual(await viewIntro(code, FOUNDER, NOW), { side: 'founder', code, state: 'over' })
    assert.deepEqual(await myIntros(FOUNDER, NOW), [])
  }
  await fresh()
  // Sold to nobody: the person stopped our emails after their yes, and that ended it.
  const code = await seedIntro(f, p, 'yes', NOW)
  await sql`update intros set state = 'dropped', ended_at = ${NOW}`
  assert.deepEqual(await viewIntro(code, FOUNDER, NOW), { side: 'founder', code, state: 'over' })
})

test('a need the person never stated is claimed to nobody', db, async () => {
  const code = await seedIntro(f, p, 'yes', NOW, { byHand: true, need: null })
  assert.equal(((await viewIntro(code, FOUNDER, NOW)) as { need: unknown }).need, null)
  assert.equal(((await viewIntro(code, PERSON, NOW)) as PersonView).need, null)
})

test('a founder who paid for someone who then stopped our emails is offered the money back', db, async () => {
  const code = await seedIntro(f, p, 'paid', NOW)
  const unreachable = async () => [((await viewIntro(code, FOUNDER, NOW)) as { unreachable: boolean }).unreachable, ((await myIntros(FOUNDER, NOW))[0] as { unreachable: boolean }).unreachable]
  assert.deepEqual(await unreachable(), [false, false])
  await stop('MARKER-email@marker-host.example')
  assert.deepEqual(await unreachable(), [true, true])
})

test('the owner sees both in every state; nobody else sees anything', db, async () => {
  for (const state of STATES) {
    await fresh()
    const code = await seedIntro(f, p, state, NOW)
    const v = (await viewIntro(code, { xUserId: OWNER }, NOW)) as OwnerView
    assert.deepEqual([v.side, v.state, v.founder.name, v.person.name, v.person.other.kind], ['owner', state, 'Fay Founder', 'Marker Name', 'marker-kind'])
    assert.doesNotMatch(JSON.stringify(v), /marker-(logo|xid)/)
    const strangers = [{}, { xUserId: 'x-else' }, { link: await linkTo('off', p) }, { link: await linkTo('waiting', p) }, { link: await linkTo('waiting', f) }, { link: await linkTo('intro', p, 'aaaaaaaaaa') }, { link: { ...(await linkTo('person', p)), personId: f } }]
    for (const who of strangers) {
      assert.equal(await viewIntro(code, who, NOW), null)
      assert.deepEqual(await myIntros(who, NOW), [])
    }
  }
  assert.equal(await viewIntro('aaaaaaaaaa', { xUserId: OWNER }, NOW), null)
  assert.equal(await viewIntro('nope', { xUserId: OWNER }, NOW), null)
})

test('over a link that has no part in it the owner still looks, and nobody else sees their own', db, async () => {
  const code = await seedIntro(f, p, 'yes', NOW)
  const link = await linkTo('person', await seedPerson({ name: 'Third' }))
  const see = async (who: Parameters<typeof viewIntro>[1], x: string | null) => (await viewOrLook(code, who, x, NOW))?.side
  assert.equal(await see({ xUserId: null, link }, OWNER), 'owner')
  for (const x of ['x-f', 'marker-xid', 'x-else', null]) assert.equal(await see({ xUserId: null, link }, x), undefined, String(x))
  assert.equal(await see({ xUserId: null, link: await linkTo('person', p) }, OWNER), 'person', 'whose link it is comes first')
  await sql`update intro_people set x_user_id = ${OWNER} where id = ${f}`
  assert.equal(await see({ xUserId: null, link }, OWNER), undefined, 'their own side is not mixed in either')
})

test('an owner who is the founder still learns the name by paying', db, async () => {
  await sql`update intro_people set x_user_id = ${OWNER} where id = ${f}`
  const v = await viewIntro(await seedIntro(f, p, 'yes', NOW), { xUserId: OWNER }, NOW)
  assert.equal(v?.side, 'founder')
  assert.doesNotMatch(JSON.stringify(v), /marker/i)
})

test('an intro link opens that intro, and no list', db, async () => {
  const code = await seedIntro(f, p, 'paid', NOW)
  const link = await linkTo('intro', f, code)
  assert.ok(await viewIntro(code, { link }, NOW))
  assert.deepEqual(await myIntros({ link }, NOW), [])
})

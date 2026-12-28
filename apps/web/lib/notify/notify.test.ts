import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { act, authorizeAndFund, noticeKind, settle } from '../booking/store'
import { seedAccept, seedPayment, seedRequest } from '../booking/test-seed'
import type { Booking } from '../booking/machine'
import { sweep } from '../booking/sweep'
import {
  emailOffToken,
  hasUnseen,
  listNotifications,
  markSeen,
  notificationsIdle,
  setEmailSender,
  turnOffEmails,
  type OutgoingEmail,
} from '.'
import { GET as emailOffGet, POST as emailOffPost } from '../../app/email/off/route'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const MAYA = { xUserId: 'fx-maya' }
const saved = { owners: process.env.KIT_OWNER_X_IDS, ownerEmail: process.env.KIT_OWNER_EMAIL }

let sent: OutgoingEmail[] = []
let failNext = 0
const fakeSender = async (m: OutgoingEmail) => {
  if (failNext > 0) {
    failNext--
    throw Object.assign(new Error('Mail failed: 500'), { status: 500 })
  }
  sent.push(m)
}

let ids: { maya: number; tom: number } | null = null
async function person(xId: string, handle: string, name: string, email: string | null, payout: string | null = null): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, email, payout_address, live) values (${xId}, ${handle}, ${handle}, ${name}, ${email}, ${payout}, true) returning id`
  return Number(r.id)
}
async function cast() {
  ids ??= { maya: await person('fx-maya', 'maya_builds', 'Maya', 'maya@example.com', WALLET), tom: await person('fx-tom', 'draftbase', 'Draftbase', 'tom@example.com') }
  return ids
}
/** Tom's request to Maya at `t` (insertRequest sends the `requested` notice to Maya). */
async function requested(t: Date): Promise<Booking> {
  const { maya, tom } = await cast()
  return seedRequest({ creatorId: maya, founderId: tom, now: t })
}

/**
 * Requested, accepted and paid at `t` (due t + 10d). The request and the yes are set up quietly (their notices
 * and emails are cleared, and a queued send failure waits), so the only notice is the one funding sends:
 * `locked` to the creator. The request and accept notices have their own tests.
 */
async function funded(t: Date): Promise<Booking> {
  const failures = failNext
  failNext = 0
  const b = await requested(t)
  await sql`update bookings set state = 'accepted', accepted_at = ${t}, due_at = ${new Date(t.getTime() + 10 * D)}, receiver = ${WALLET},
    reply_by = ${new Date(t.getTime() + 48 * H)} where id = ${b.id}`
  await seedPayment(b.code, t, { payer: PAYER })
  await notificationsIdle()
  await sql`delete from notifications where booking_code = ${b.code}`
  sent = []
  failNext = failures
  const r = await authorizeAndFund(b.code, 'fx-tom', '0x1234', PAYER, t)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  await notificationsIdle()
  return r
}
const rows = async (xId: string) => sql`select * from notifications where user_x_id = ${xId} order by id`

beforeEach(async () => {
  fakeEscrowControl.reset()
  ids = null
  sent = []
  failNext = 0
  setEmailSender(fakeSender)
  process.env.KIT_OWNER_X_IDS = 'fx-owner'
  delete process.env.KIT_OWNER_EMAIL
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  setEmailSender(null)
  for (const [k, v] of [['KIT_OWNER_X_IDS', saved.owners], ['KIT_OWNER_EMAIL', saved.ownerEmail]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  if (run) {
    await notificationsIdle()
    await resetKitForTests()
    await sql.end()
  }
})

test('locked: one bell item for the creator and one branded email after commit', db, async () => {
  const b = await funded(clockNow())
  const [n] = await rows('fx-maya')
  assert.equal(n.kind, 'locked')
  assert.equal(n.booking_code, b.code)
  assert.equal(n.title, 'Draftbase locked $540 for your video')
  assert.equal(n.body, '$540')
  assert.ok(n.emailed_at)
  assert.equal(n.email_error, null)
  assert.equal(n.email_tries, 1)
  assert.equal(sent.length, 1)
  const m = sent[0]
  assert.equal(m.to, 'maya@example.com')
  assert.equal(m.from, 'EarnKit <bookings@earnkit.com>')
  assert.match(m.subject, /^\$540 locked\. Post by [A-Z][a-z]{2} \d{1,2}\.$/)
  assert.match(m.headers['List-Unsubscribe']!, /^<https:\/\/earnkit\.com\/email\/off\?u=fx-maya&t=[\w-]+>$/)
  assert.equal(m.idempotencyKey, `notification-${n.id}`)
  // The founder gets nothing for their own booking.
  assert.equal((await rows('fx-tom')).length, 0)
})

test('email_bookings=false: no email, the bell item stays', db, async () => {
  await cast()
  await sql`update creators set email_bookings = false where x_user_id = 'fx-maya'`
  await funded(clockNow())
  const [n] = await rows('fx-maya')
  assert.equal(n.title, 'Draftbase locked $540 for your video')
  assert.equal(n.emailed_at, null)
  assert.equal(n.email_error, 'off')
  assert.equal(sent.length, 0)
})

test('no RESEND_API_KEY: nothing sends, email_error is "no key", the bell stays', db, async () => {
  setEmailSender(null)
  const saveKey = process.env.RESEND_API_KEY
  process.env.RESEND_API_KEY = 'ignored-in-fake-mode'
  try {
    await funded(clockNow())
  } finally {
    if (saveKey === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = saveKey
  }
  const [n] = await rows('fx-maya')
  assert.equal(n.email_error, 'no key')
  assert.equal(n.emailed_at, null)
  assert.equal(sent.length, 0)
})

test('no address: "no email", bell only', db, async () => {
  await cast()
  await sql`update creators set email = null where x_user_id = 'fx-maya'`
  await funded(clockNow())
  const [n] = await rows('fx-maya')
  assert.equal(n.email_error, 'no email')
})

test('a failed send never blocks the booking, and the daily sweep retries it once', db, async () => {
  failNext = 3
  const t = clockNow()
  const b = await funded(t)
  assert.equal(b.state, 'funded')
  let [n] = await rows('fx-maya')
  assert.equal(n.email_error, 'failed: 500')
  assert.equal(n.email_tries, 1)
  await sweep(new Date(t.getTime() + H))
  await notificationsIdle()
  ;[n] = await rows('fx-maya')
  assert.equal(n.email_tries, 2)
  assert.equal(n.email_error, 'failed: 500')
  await sweep(new Date(t.getTime() + 2 * H))
  await notificationsIdle()
  ;[n] = await rows('fx-maya')
  assert.equal(n.email_tries, 2, 'retried once only')
  assert.equal(sent.length, 0)

  // A retry that works clears the error.
  failNext = 1
  const c = await funded(t)
  await sweep(new Date(t.getTime() + H))
  await notificationsIdle()
  const [m] = await sql`select * from notifications where booking_code = ${c.code}`
  assert.ok(m.emailed_at)
  assert.equal(m.email_error, null)
  assert.equal(sent.length, 1)
})

test('the bell: latest first, unseen until marked, per person', db, async () => {
  const t = clockNow()
  const a = await funded(t)
  const b = await funded(t)
  assert.equal(await hasUnseen('fx-maya'), true)
  assert.equal(await hasUnseen('fx-tom'), false)
  const list = await listNotifications('fx-maya')
  assert.deepEqual(list.map((x) => x.code), [b.code, a.code])
  assert.equal(list[0].title, 'Draftbase locked $540 for your video')
  assert.equal(list[0].body, '$540')
  assert.equal(list[0].seen, false)
  await markSeen('fx-maya')
  assert.equal(await hasUnseen('fx-maya'), false)
  assert.equal((await listNotifications('fx-maya'))[0].seen, true)
  assert.deepEqual(await listNotifications('fx-nobody'), [])
})

test('a new request: one bell row and one email for the creator, deduped by <code>:requested', db, async () => {
  const t = clockNow()
  const b = await requested(t)
  await notificationsIdle()
  const maya = await rows('fx-maya')
  assert.deepEqual(maya.map((r) => [r.kind, r.booking_code, r.dedupe_key]), [['requested', b.code, `${b.code}:requested`]])
  assert.equal(maya[0].title, 'Draftbase wants a video')
  assert.equal(maya[0].body, '$540')
  assert.deepEqual(sent.map((m) => m.subject), ['Request: $540 video from Draftbase'])
  assert.equal((await rows('fx-tom')).length, 0)
  assert.deepEqual((await listNotifications('fx-maya')).map((i) => [i.title, i.body]), [['Draftbase wants a video', '$540']])
})

test('an offer to a placeholder: no bell row or email for the creator, and no reply reminder', db, async () => {
  const t = clockNow()
  const { maya, tom } = await cast()
  await sql`update creators set live = false, placeholder = true where id = ${maya}`
  const b = await seedRequest({ creatorId: maya, founderId: tom, now: t, unclaimed: true })
  await notificationsIdle()
  assert.equal((await rows('fx-maya')).length, 0)
  assert.equal(sent.length, 0)
  // 7 days to reply: the first sweep within 12h of it writes nothing for a placeholder.
  await sweep(new Date(t.getTime() + 7 * D - 11 * H))
  await notificationsIdle()
  assert.equal((await sql`select 1 from notifications where booking_code = ${b.code}`).length, 0)
  assert.equal(sent.length, 0)
})

test('an offer to a signed-in person who is not live: the creator gets the bell, the email and the reminder', db, async () => {
  const t = clockNow()
  const { maya, tom } = await cast()
  await sql`update creators set live = false, placeholder = false where id = ${maya}`
  const b = await seedRequest({ creatorId: maya, founderId: tom, now: t, unclaimed: true })
  await notificationsIdle()
  assert.deepEqual((await rows('fx-maya')).map((r) => [r.kind, r.booking_code]), [['requested', b.code]])
  assert.deepEqual(sent.map((m) => m.to), ['maya@example.com'])
  await sweep(new Date(t.getTime() + 7 * D - 11 * H))
  await notificationsIdle()
  assert.deepEqual((await rows('fx-maya')).map((r) => r.kind), ['requested', 'reminder'])
})

test('a placeholder who signs in later gets the reply reminder', db, async () => {
  const t = clockNow()
  const { maya, tom } = await cast()
  await sql`update creators set live = false, placeholder = true where id = ${maya}`
  const b = await seedRequest({ creatorId: maya, founderId: tom, now: t, unclaimed: true })
  await notificationsIdle()
  assert.equal((await rows('fx-maya')).length, 0)
  // Sign-in clears placeholder (auth/session.ts upsertCreatorFromX).
  await sql`update creators set placeholder = false where id = ${maya}`
  await sweep(new Date(t.getTime() + 7 * D - 11 * H))
  await notificationsIdle()
  assert.deepEqual((await rows('fx-maya')).map((r) => [r.kind, r.booking_code]), [['reminder', b.code]])
  assert.deepEqual(sent.map((m) => m.to), ['maya@example.com'])
})

test('accept tells the founder to pay, and never says money is held or locked (M3); only locked does', db, async () => {
  const t = clockNow()
  const a = await requested(t)
  await seedAccept(a.code, MAYA.xUserId, WALLET, new Date(t.getTime() + H))
  await notificationsIdle()
  const tom = await rows('fx-tom')
  assert.deepEqual(tom.map((r) => [r.kind, r.booking_code]), [['accepted', a.code]])
  // Tom's first booking: no fee, so the email says what the pay card asks for ($540, not $594).
  assert.equal(tom[0].title, '@maya_builds said yes. Pay $540 to lock it.')
  assert.equal(tom[0].body, '$540')
  const m = sent.find((x) => x.to === 'tom@example.com')!
  assert.equal(m.subject, '@maya_builds said yes. Pay $540 to lock it.')
  assert.match(m.text, /Pay by [A-Z][a-z]{2} \d{1,2} or the request closes\./)
  assert.doesNotMatch(`${m.subject}\n${m.text}`, /\b(held|hold|locked|escrow)\b/i)
  // Taking a counter says the same, at the countered price.
  const c = await requested(t)
  const k = await act(c.code, MAYA, 'counter', { priceCents: 45000, receiver: WALLET }, new Date(t.getTime() + H))
  assert.ok(!('error' in k), 'error' in k ? k.error : '')
  const taken = await act(c.code, { xUserId: 'fx-tom' }, 'take_counter', {}, new Date(t.getTime() + 2 * H))
  assert.ok(!('error' in taken), 'error' in taken ? taken.error : '')
  await notificationsIdle()
  const mine = (await rows('fx-tom')).filter((r) => r.booking_code === c.code)
  assert.deepEqual(mine.map((r) => r.kind), ['countered', 'accepted'])
  assert.match(mine[0].title, /^@maya_builds suggests \$450 by [A-Z][a-z]{2} \d{1,2}$/)
  assert.equal(mine[1].title, '@maya_builds said yes. Pay $450 to lock it.')
  for (const r of mine.slice(1)) assert.doesNotMatch(`${r.title} ${JSON.stringify(r.email)}`, /\b(held|hold|locked|escrow)\b/i)
  assert.equal(sent.filter((x) => x.subject.includes('Pay $450')).length, 1)
  // Locked is the first notice that says so.
  const l = await funded(t)
  assert.match((await rows('fx-maya')).find((r) => r.booking_code === l.code)!.title, /locked/)
})

test('I-2: the said-yes email and its reminder state the pay card total: $180 on the free first booking, $198 after', db, async () => {
  const t = clockNow()
  const { maya, tom } = await cast()
  const first = await seedRequest({ creatorId: maya, founderId: tom, format: 'post', priceCents: 18000, now: t })
  await seedAccept(first.code, MAYA.xUserId, WALLET, t)
  await notificationsIdle()
  const yes = (await rows('fx-tom')).find((r) => r.booking_code === first.code && r.kind === 'accepted')!
  assert.equal(yes.title, '@maya_builds said yes. Pay $180 to lock it.')
  assert.ok(sent.some((m) => m.subject === '@maya_builds said yes. Pay $180 to lock it.'))
  assert.ok(!sent.some((m) => m.subject.includes('$198')))
  await sweep(new Date(t.getTime() + 37 * H))
  await notificationsIdle()
  assert.ok(sent.some((m) => m.subject.startsWith('$180 to lock your post: pay by')))

  // Tom's free booking is used (another one funded): the next yes asks $198, and so does its reminder.
  await funded(t)
  sent = []
  const second = await seedRequest({ creatorId: maya, founderId: tom, format: 'post', priceCents: 18000, now: t })
  await seedAccept(second.code, MAYA.xUserId, WALLET, new Date(t.getTime() + H))
  await notificationsIdle()
  const yes2 = (await rows('fx-tom')).find((r) => r.booking_code === second.code && r.kind === 'accepted')!
  assert.equal(yes2.title, '@maya_builds said yes. Pay $198 to lock it.')
  assert.ok(sent.some((m) => m.subject === '@maya_builds said yes. Pay $198 to lock it.'))
  await sweep(new Date(t.getTime() + 38 * H))
  await notificationsIdle()
  assert.ok(sent.some((m) => m.subject.startsWith('$198 to lock your post: pay by')))
})

test('the other outcomes: declined, expired, cancelled and a refused counter each tell the right person', db, async () => {
  const t = clockNow()
  const d = await requested(t)
  await act(d.code, MAYA, 'decline', { reason: 'Not a fit' }, new Date(t.getTime() + H))
  const e = await requested(t)
  await settle(e.code, new Date(t.getTime() + 73 * H))
  const w = await requested(t)
  await act(w.code, { xUserId: 'fx-tom' }, 'withdraw', {}, new Date(t.getTime() + H))
  const r = await requested(t)
  await act(r.code, MAYA, 'counter', { priceCents: 45000, receiver: WALLET }, new Date(t.getTime() + H))
  await act(r.code, { xUserId: 'fx-tom' }, 'refuse_counter', {}, new Date(t.getTime() + 2 * H))
  await notificationsIdle()
  const kinds = async (x: string) => (await rows(x)).filter((n) => n.kind !== 'requested' && n.kind !== 'countered').map((n) => [n.kind, n.booking_code, n.title])
  assert.deepEqual(await kinds('fx-tom'), [
    ['declined', d.code, '@maya_builds declined your video'],
    ['expired', e.code, "@maya_builds didn't answer in time"],
  ])
  assert.deepEqual(await kinds('fx-maya'), [
    ['cancelled', w.code, 'Draftbase withdrew the request'],
    ['cancelled', r.code, 'Draftbase passed on your counter'],
  ])
})

test('lapsed (a yes nobody paid for in 48h) tells both people', db, async () => {
  const t = clockNow()
  const b = await requested(t)
  await seedAccept(b.code, MAYA.xUserId, WALLET, t)
  await settle(b.code, new Date(t.getTime() + 49 * H))
  await notificationsIdle()
  const pick = async (x: string) => (await rows(x)).filter((n) => n.kind === 'lapsed').map((n) => [n.title, n.dedupe_key])
  assert.deepEqual(await pick('fx-tom'), [['Request closed. No payment in 48h.', `${b.code}:lapsed`]])
  assert.deepEqual(await pick('fx-maya'), [["Draftbase didn't pay. Nothing to do.", `${b.code}:lapsed`]])
})

test('paid and refunded tell both people, from the owner', db, async () => {
  const t = clockNow()
  const flagged = async () => {
    const b = await funded(t)
    const l = await act(b.code, MAYA, 'live', { liveUrl: 'https://x.com/maya_builds/status/71', postId: `71${b.id}` }, new Date(t.getTime() + 2 * D))
    assert.ok(!('error' in l), 'error' in l ? l.error : '')
    const f = await act(b.code, { xUserId: 'fx-tom' }, 'flag', { flagReason: 'missing_must_have', note: 'No label' }, new Date(t.getTime() + 2 * D + H))
    assert.ok(!('error' in f), 'error' in f ? f.error : '')
    return b
  }
  const p = await flagged()
  const rel = await act(p.code, { xUserId: 'fx-owner' }, 'release', {}, new Date(t.getTime() + 4 * D))
  assert.ok(!('error' in rel), 'error' in rel ? rel.error : '')
  const q = await flagged()
  const ref = await act(q.code, { xUserId: 'fx-owner' }, 'refund', {}, new Date(t.getTime() + 4 * D))
  assert.ok(!('error' in ref), 'error' in ref ? ref.error : '')
  await notificationsIdle()
  const pick = async (x: string, kind: string) => (await rows(x)).filter((n) => n.kind === kind).map((n) => [n.booking_code, n.title, n.body])
  assert.deepEqual(await pick('fx-maya', 'paid'), [[p.code, 'Draftbase paid you', '$540']])
  assert.deepEqual(await pick('fx-tom', 'paid'), [[p.code, "Paid. @maya_builds's post stayed up.", '$540']])
  assert.deepEqual(await pick('fx-tom', 'refunded'), [[q.code, 'Your video with @maya_builds was refunded', '$594']])
  assert.deepEqual(await pick('fx-maya', 'refunded'), [[q.code, 'Refunded to Draftbase.', '$540']])
  assert.equal(((await rows('fx-maya')).find((n) => n.kind === 'paid')!.email as { subject: string }).subject, 'Paid: $540 from Draftbase')
  assert.ok((await rows('fx-owner')).some((n) => n.kind === 'flagged_owner'))
})

test('noticeKind: one assertion per row of the brief table', () => {
  const table: [string, Parameters<typeof noticeKind>[1], Parameters<typeof noticeKind>[2], string | null][] = [
    ['insert', 'requested', 'requested', 'requested'],
    ['counter', 'requested', 'countered', 'countered'],
    ['accept', 'requested', 'accepted', 'accepted'],
    ['take_counter', 'countered', 'accepted', 'accepted'],
    ['decline', 'requested', 'declined', 'declined'],
    ['clock', 'requested', 'expired', 'expired'],
    ['clock', 'countered', 'lapsed', 'lapsed'],
    ['clock', 'accepted', 'lapsed', 'lapsed'],
    ['withdraw', 'requested', 'cancelled', 'cancelled'],
    ['withdraw', 'accepted', 'cancelled', 'cancelled'],
    ['refuse_counter', 'countered', 'cancelled', 'cancelled'],
    ['authorized', 'accepted', 'funded', 'locked'],
    ['live', 'funded', 'live', 'live'],
    ['release', 'flagged', 'released', 'paid'],
    ['clock', 'live', 'released', 'paid'],
    ['refund', 'flagged', 'refunded', 'refunded'],
    ['clock', 'funded', 'missed', 'refunded'],
    ['flag', 'live', 'flagged', 'flagged_owner'],
    ['clock', 'funded', 'funded', null],
  ]
  for (const [kind, from, to, want] of table) assert.equal(noticeKind(kind, from, to), want, `${kind} ${from} to ${to}`)
})

test('reminders: once per deadline, from the first hourly sweep within 12h of it', db, async () => {
  const t = clockNow()
  const reminders = async (xId: string, code: string) => (await rows(xId)).filter((x) => x.kind === 'reminder' && x.booking_code === code)
  // Requested: the creator replies by reply_by (t + 72h).
  const b = await requested(t)
  await sweep(new Date(t.getTime() + 50 * H)) // 22h left: too early
  await notificationsIdle()
  assert.equal((await reminders('fx-maya', b.code)).length, 0)
  await sweep(new Date(t.getTime() + 61 * H)) // 11h left
  await sweep(new Date(t.getTime() + 62 * H)) // again: no second reminder
  await notificationsIdle()
  const r = await reminders('fx-maya', b.code)
  assert.equal(r.length, 1)
  assert.equal(r[0].title, 'Draftbase is waiting for your answer')
  assert.ok(sent.some((m) => /^\$540 video from Draftbase: reply by /.test(m.subject)))

  // Countered: the founder answers by reply_by.
  const c = await requested(t)
  await act(c.code, MAYA, 'counter', { priceCents: 45000, receiver: WALLET }, new Date(t.getTime() + H))
  const [{ reply_by: counterBy }] = await sql`select reply_by from bookings where id = ${c.id}`
  await sweep(new Date((counterBy as Date).getTime() - 13 * H))
  await sweep(new Date((counterBy as Date).getTime() - 11 * H))
  await notificationsIdle()
  const cr = await reminders('fx-tom', c.code)
  assert.deepEqual(cr.map((x) => x.title), ['@maya_builds is waiting for your answer'])
  assert.ok(sent.some((m) => /^\$450 counter from @maya_builds: answer by /.test(m.subject)))

  // Accepted: the founder pays by reply_by (48h after the yes). Never says held or locked.
  const a = await requested(t)
  await seedAccept(a.code, MAYA.xUserId, WALLET, t)
  await sweep(new Date(t.getTime() + 37 * H)) // 11h left
  await notificationsIdle()
  const ar = await reminders('fx-tom', a.code)
  assert.equal(ar.length, 1)
  assert.equal(ar[0].title, '@maya_builds said yes. Pay to lock it.')
  // Tom's first booking: no fee in the reminder either.
  const am = sent.find((m) => m.subject.startsWith('$540 to lock your video: pay by'))!
  assert.ok(am)
  assert.doesNotMatch(`${am.subject}\n${am.text}`, /\b(held|hold|locked|escrow)\b/i)

  // Paid (funded), no waiting link: the creator posts by due_at (t + 10d).
  const f = await funded(t)
  await sweep(new Date(t.getTime() + 9 * D + 11 * H))
  await sweep(new Date(t.getTime() + 9 * D + 12 * H))
  await notificationsIdle()
  const post = await reminders('fx-maya', f.code)
  assert.equal(post.length, 1)
  assert.equal(post[0].title, 'Your video for Draftbase is due')
})

test('needs_owner: the owner is emailed once per booking at KIT_OWNER_EMAIL, and the owner bell gets it', db, async () => {
  process.env.KIT_OWNER_EMAIL = 'owner@example.com'
  const t = clockNow()
  const b = await funded(t)
  // Retries ran out on a void (store writes needs_owner); the sweep's backstop finds it.
  await sql`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'needs_owner', ${t}, '{}')`
  await sweep(new Date(t.getTime() + H))
  await sweep(new Date(t.getTime() + 2 * H))
  await notificationsIdle()
  const mail = sent.filter((m) => m.to === 'owner@example.com')
  assert.equal(mail.length, 1)
  assert.equal(mail[0].subject, `$594 booking ${b.code} needs you`)
  assert.equal(mail[0].headers['List-Unsubscribe'], undefined)
  const bell = await rows('fx-owner')
  assert.deepEqual(bell.map((r) => [r.kind, r.email_error]), [['owner_alert', 'bell only']])
})

test('needs_owner: a second stuck write alerts again; what an alert from before v8.0 covered does not', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const stuck = (nonce: number, at: Date) => sql`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'needs_owner', ${at}, ${sql.json({ nonce })})`
  await stuck(900001, t)
  await sql`insert into notifications (user_x_id, booking_code, kind, title, body, dedupe_key, created_at)
    values ('fx-owner', ${b.code}, 'owner_alert', 'Old', '', ${`${b.code}:owner_alert`}, ${new Date(t.getTime() + 1)})`
  await sweep(new Date(t.getTime() + H))
  assert.equal((await rows('fx-owner')).length, 1)
  for (const nonce of [900002, 900003]) {
    await stuck(nonce, new Date(t.getTime() + H))
    await sweep(new Date(t.getTime() + 2 * H))
    await sweep(new Date(t.getTime() + 3 * H))
  }
  await notificationsIdle()
  assert.equal((await rows('fx-owner')).length, 3)
})

test('needs_owner: a booking that finished long ago never alerts; one that finished still owing a write does', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const stuck = (at: Date, nonce: number) => sql`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'needs_owner', ${at}, ${sql.json({ nonce })})`
  for (const state of ['released', 'refunded', 'missed', 'lapsed']) {
    await sql`update bookings set state = ${state}, closed_at = ${t} where id = ${b.id}`
    await sql`delete from booking_events where booking_id = ${b.id} and kind = 'needs_owner'`
    await stuck(new Date(t.getTime() - 2 * D), 900001)
    await sweep(new Date(t.getTime() + H))
  }
  assert.equal((await rows('fx-owner')).length, 0)
  await stuck(t, 900002)
  await sweep(new Date(t.getTime() + H))
  await notificationsIdle()
  assert.equal((await rows('fx-owner')).length, 1)
})

test('needs_owner without KIT_OWNER_EMAIL: no email, the owner bell still gets it', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await sql`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'needs_owner', ${t}, '{}')`
  await sweep(new Date(t.getTime() + H))
  await notificationsIdle()
  assert.equal(sent.filter((m) => m.to !== 'maya@example.com').length, 0)
  assert.equal((await rows('~owner')).length, 0)
  assert.equal((await rows('fx-owner')).length, 1)
})

test('turn off booking emails: a signed link only; GET only confirms, POST (the button or one-click) turns off', db, async () => {
  await cast()
  const tok = emailOffToken('fx-maya')
  assert.notEqual(tok, emailOffToken('fx-tom'))
  assert.equal(await turnOffEmails('fx-maya', 'bad'), false)
  const bad = await emailOffGet(new Request('http://localhost/email/off?u=fx-maya&t=nope'))
  assert.equal(bad.status, 400)
  assert.equal((await sql`select email_bookings from creators where x_user_id = 'fx-maya'`)[0].email_bookings, true)
  // r1: GET is a confirm page with a button that POSTs; it changes nothing (a mail scanner's prefetch is safe).
  const ok = await emailOffGet(new Request(`http://localhost/email/off?u=fx-maya&t=${tok}`))
  assert.equal(ok.status, 200)
  const page = await ok.text()
  assert.match(page, /Turn off booking emails\?/)
  assert.match(page, /<form method="post" action="\/email\/off\?u=fx-maya&amp;t=[\w-]+">/)
  assert.equal((await sql`select email_bookings from creators where x_user_id = 'fx-maya'`)[0].email_bookings, true)
  const done = await emailOffPost(new Request(`http://localhost/email/off?u=fx-maya&t=${tok}`, { method: 'POST' }))
  assert.equal(done.status, 200)
  assert.match(await done.text(), /Booking emails are off/)
  assert.equal((await sql`select email_bookings from creators where x_user_id = 'fx-maya'`)[0].email_bookings, false)
  const badPost = await emailOffPost(new Request('http://localhost/email/off?u=fx-maya&t=nope', { method: 'POST' }))
  assert.equal(badPost.status, 400)
  const post = await emailOffPost(new Request(`http://localhost/email/off?u=fx-tom&t=${emailOffToken('fx-tom')}`, { method: 'POST', body: 'List-Unsubscribe=One-Click' }))
  assert.equal(post.status, 200)
  assert.equal((await sql`select email_bookings from creators where x_user_id = 'fx-tom'`)[0].email_bookings, false)
})

// ---- fix round 1 ----

test('r1: a failed send is retried only with a non-zero status, or while under 24h old (the idempotency window)', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const id = Number((await rows('fx-maya'))[0].id)
  const reset = (err: string, ageH: number) =>
    sql`update notifications set emailed_at = null, email_error = ${err}, email_tries = 1, created_at = ${new Date(t.getTime() - ageH * H)} where id = ${id}`
  sent = []
  // Status 0 (timeout or network: maybe sent), 30h old: past the window, never retried.
  await reset('failed: 0', 30)
  await sweep(t)
  await notificationsIdle()
  assert.equal(sent.length, 0)
  assert.equal((await rows('fx-maya'))[0].email_tries, 1)
  // Status 0 under 24h: retried with the same idempotency key.
  await reset('failed: 0', 2)
  await sweep(t)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].idempotencyKey, `notification-${id}`)
  // A non-zero status (Resend refused it, so nothing was sent): retried even at 30h.
  sent = []
  await reset('failed: 500', 30)
  await sweep(t)
  assert.equal(sent.length, 1)
  assert.equal(b.code, (await rows('fx-maya'))[0].booking_code)
})

test('r1: a crashed send (tried, no error, not emailed, over 10 minutes old) is retried within the cap', db, async () => {
  const t = clockNow()
  await funded(t)
  const id = Number((await rows('fx-maya'))[0].id)
  sent = []
  await sql`update notifications set emailed_at = null, email_error = null, email_tries = 1, created_at = ${new Date(t.getTime() - 5 * 60_000)} where id = ${id}`
  await sweep(t)
  assert.equal(sent.length, 0, 'under 10 minutes: may still be sending')
  await sql`update notifications set created_at = ${new Date(t.getTime() - 11 * 60_000)} where id = ${id}`
  await sweep(t)
  assert.equal(sent.length, 1)
  assert.equal((await rows('fx-maya'))[0].email_tries, 2)
  // At the cap: never again.
  await sql`update notifications set emailed_at = null, email_error = null where id = ${id}`
  await sweep(t)
  assert.equal(sent.length, 1)
})

test('r1: bell items carry their link: /b/<code>, and /admin for owner alerts', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  assert.equal((await listNotifications('fx-maya'))[0].href, `/b/${b.code}`)
  await sql`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'needs_owner', ${t}, '{}')`
  await sweep(new Date(t.getTime() + H))
  const owner = await listNotifications('fx-owner')
  assert.deepEqual(owner.map((i) => [i.kind, i.href]), [['owner_alert', '/admin']])
})

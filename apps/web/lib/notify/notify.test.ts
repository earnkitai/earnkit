import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { act, authorizeAndFund, settle } from '../booking/store'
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
/** Tom's request to Maya at `t` (no notice until Task 7 adds the request kinds). */
async function requested(t: Date): Promise<Booking> {
  const { maya, tom } = await cast()
  return seedRequest({ creatorId: maya, founderId: tom, now: t })
}

/**
 * Requested, accepted and paid at `t` (due t + 10d). The yes is written straight to the row, so the only
 * notice is the one funding sends ('booked' to the creator); the accept notice has its own test.
 */
async function funded(t: Date): Promise<Booking> {
  const b = await requested(t)
  await sql`update bookings set state = 'accepted', accepted_at = ${t}, due_at = ${new Date(t.getTime() + 10 * D)}, receiver = ${WALLET},
    reply_by = ${new Date(t.getTime() + 48 * H)} where id = ${b.id}`
  await seedPayment(b.code, t, { payer: PAYER })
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

test('booked: one bell item for the creator and one branded email after commit', db, async () => {
  const b = await funded(clockNow())
  const [n] = await rows('fx-maya')
  assert.equal(n.kind, 'booked')
  assert.equal(n.booking_code, b.code)
  assert.equal(n.title, 'Draftbase booked you')
  assert.equal(n.body, '$540')
  assert.ok(n.emailed_at)
  assert.equal(n.email_error, null)
  assert.equal(n.email_tries, 1)
  assert.equal(sent.length, 1)
  const m = sent[0]
  assert.equal(m.to, 'maya@example.com')
  assert.equal(m.from, 'EarnKit <bookings@earnkit.com>')
  assert.equal(m.subject, 'Booked: $540 video from Draftbase')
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
  assert.equal(n.title, 'Draftbase booked you')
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
  assert.equal(list[0].title, 'Draftbase booked you')
  assert.equal(list[0].body, '$540')
  assert.equal(list[0].seen, false)
  await markSeen('fx-maya')
  assert.equal(await hasUnseen('fx-maya'), false)
  assert.equal((await listNotifications('fx-maya'))[0].seen, true)
  assert.deepEqual(await listNotifications('fx-nobody'), [])
})

test('accept tells the founder; a missed clock sends expired (M-6), not refunded', db, async () => {
  const t = clockNow()
  const a = await requested(t)
  await seedAccept(a.code, MAYA.xUserId, WALLET, new Date(t.getTime() + H))
  await notificationsIdle()
  const b = await funded(t)
  await settle(b.code, new Date(t.getTime() + 10 * D + H))
  await notificationsIdle()
  const tom = await rows('fx-tom')
  assert.deepEqual(tom.map((r) => [r.kind, r.booking_code]), [['accepted', a.code], ['expired', b.code]])
  assert.equal(tom[1].title, `Booking ${b.code} expired. Your money is back.`)
  assert.equal(tom[1].body, '$594')
  assert.deepEqual(sent.map((m) => m.subject), ['Accepted: $594 video with Maya', 'Booked: $540 video from Draftbase', 'Expired: $594 back to you'])
})

test('reminders: one per deadline, from the first sweep within 36h of it', db, async () => {
  const t = clockNow()
  const b = await requested(t) // reply_by = t + 72h
  await sweep(new Date(t.getTime() + 30 * H)) // 42h left: too early
  await notificationsIdle()
  assert.equal((await rows('fx-maya')).filter((r) => r.kind === 'reminder').length, 0)
  await sweep(new Date(t.getTime() + 44 * H)) // 28h left
  await sweep(new Date(t.getTime() + 54 * H)) // again: no second reminder
  await notificationsIdle()
  const r = (await rows('fx-maya')).filter((x) => x.kind === 'reminder')
  assert.equal(r.length, 1)
  assert.equal(r[0].booking_code, b.code)
  assert.equal(r[0].title, 'Draftbase is waiting for your answer')
  assert.ok(sent.some((m) => /^\$540 video from Draftbase: reply by /.test(m.subject)))

  // Paid (funded): a reminder to post, for the due date.
  const yes = new Date(t.getTime() + 55 * H)
  await seedAccept(b.code, MAYA.xUserId, WALLET, yes, new Date(t.getTime() + 10 * D))
  await seedPayment(b.code, yes, { payer: PAYER })
  const f = await authorizeAndFund(b.code, 'fx-tom', '0x1234', PAYER, yes)
  assert.ok(!('error' in f) && f.state === 'funded')
  await sweep(new Date(t.getTime() + 9 * D)) // due at t + 10d
  await notificationsIdle()
  const post = (await rows('fx-maya')).filter((x) => x.kind === 'reminder')
  assert.equal(post.length, 2)
  assert.equal(post[1].title, 'Your video for Draftbase is due')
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

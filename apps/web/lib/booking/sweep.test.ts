import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { buildPaymentInfo } from '../chain/payment-info'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getEscrow } from '../chain/escrow'
import { chargeX } from '../x/spend'
import type { XTweet } from '../x/provider'
import { act, authorizeAndFund, getBooking, insertBooking, settle } from './store'
import { pastePost } from './post-check'
import { newCode, newSalt } from './code'
import type { Booking } from './machine'
import { sweep, sweepAuth } from './sweep'
import { bookingsNeedingOwner } from './admin'
import { viewFor } from './view'
import { setNotifyHook, type NotifyKind } from '../notify'
import { creatorEarnings, creatorNeedsYou } from '../home'
import { POST as sweepRoute } from '../../app/api/sweep/route'
import * as sweepRouteModule from '../../app/api/sweep/route'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const MAYA = { xUserId: 'fx-maya' }
const TOM = { xUserId: 'fx-tom' }
const OWNER = { xUserId: 'fx-owner' }
const savedOwners = process.env.KIT_OWNER_X_IDS
const savedSecret = process.env.KIT_CRON_SECRET

let people: { maya: number; tom: number } | null = null
async function person(xId: string, handle: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, payout_address, live) values (${xId}, ${handle}, ${handle}, ${handle}, ${payout}, true)
    on conflict (x_user_id) do update set handle = excluded.handle returning id`
  return Number(r.id)
}
async function cast() {
  people ??= { maya: await person('fx-maya', 'maya', WALLET), tom: await person('fx-tom', 'draftbase') }
  return people
}

/** A funded Video booking ($540 + $54), through authorizeAndFund. */
async function funded(t: Date): Promise<Booking> {
  const { maya, tom } = await cast()
  const salt = newSalt()
  const pi = buildPaymentInfo({ payer: PAYER, receiver: WALLET, totalCents: 59400, salt, now: t })
  const b = await insertBooking({ code: newCode(), creatorId: maya, founderId: tom, format: 'video', brief: 'Show the app', link: null, goCode: null, priceCents: 54000, salt: salt.toString(), paymentInfo: pi, payer: PAYER, now: t })
  const r = await authorizeAndFund(b.code, TOM.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  return r
}
async function accepted(t: Date): Promise<Booking> {
  const b = await funded(t)
  const a = await act(b.code, MAYA, 'accept', {}, new Date(t.getTime() + H))
  assert.ok(!('error' in a))
  return a
}
let postId = 1870000000000000100n
async function live(t: Date): Promise<Booking> {
  const b = await accepted(t)
  const id = String(postId++)
  const l = await act(b.code, MAYA, 'live', { liveUrl: `https://x.com/maya/status/${id}`, postId: id, impressions: 100 }, new Date(t.getTime() + 2 * D))
  assert.ok(!('error' in l), 'error' in l ? l.error : '')
  return l
}

const ops = (op: string) => fakeEscrowControl.calls.filter((c) => c.op === op).length
const kinds = async (id: number) => (await sql`select kind from booking_events where booking_id = ${id} order by id`).map((e) => e.kind as string)

function provider(post: XTweet | 'not_found' | null) {
  const p = {
    reads: 0,
    ready: () => true,
    async tweetById(_id: string) {
      p.reads++
      if (post === null) throw new Error('x down')
      return post
    },
  }
  return p
}

beforeEach(async () => {
  fakeEscrowControl.reset()
  setNotifyHook(null)
  people = null
  process.env.KIT_OWNER_X_IDS = 'fx-owner'
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  setNotifyHook(null)
  if (savedOwners === undefined) delete process.env.KIT_OWNER_X_IDS
  else process.env.KIT_OWNER_X_IDS = savedOwners
  if (savedSecret === undefined) delete process.env.KIT_CRON_SECRET
  else process.env.KIT_CRON_SECRET = savedSecret
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

// ---- the sweep ----

test('sweep releases a live booking past flag_by: one capture of the total with the fee', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const before = await sweep(new Date(t.getTime() + 3 * D)) // flag window still open
  assert.equal(before.moved, 0)
  assert.equal((await getBooking(b.code))!.state, 'live')
  const c = await sweep(new Date(t.getTime() + 4 * D + H))
  assert.equal((await getBooking(b.code))!.state, 'released')
  const cap = fakeEscrowControl.calls.find((x) => x.op === 'capture')!
  assert.deepEqual(cap.args, [594_000000n, 54_000000n])
  assert.equal(c.moved, 1)
  assert.ok(c.settled >= 1)
})

test('sweep expires a lapsed funded booking with a void, and leaves flagged ones alone', db, async () => {
  const t = clockNow()
  const lapsed = await funded(t)
  const flagged = await live(t)
  const f = await act(flagged.code, TOM, 'flag', { note: 'Wrong product' }, new Date(t.getTime() + 2 * D + H))
  assert.ok(!('error' in f) && f.state === 'flagged')
  const c = await sweep(new Date(t.getTime() + 30 * D))
  assert.equal((await getBooking(lapsed.code))!.state, 'expired')
  assert.ok((await getBooking(lapsed.code))!.voidTx)
  assert.equal((await getBooking(flagged.code))!.state, 'flagged')
  assert.equal(ops('void'), 1)
  assert.equal(ops('capture'), 0)
  assert.equal(c.moved, 1)
})

test('sweep is idempotent: a second run moves and sends nothing', db, async () => {
  const t = clockNow()
  await live(t)
  await funded(t)
  const now = new Date(t.getTime() + 5 * D)
  const first = await sweep(now)
  assert.equal(first.moved, 2)
  const calls = fakeEscrowControl.calls.length
  const second = await sweep(now)
  assert.equal(second.moved, 0)
  assert.equal(fakeEscrowControl.calls.length, calls)
})

test('two sweeps at once move each booking once (concurrent settles skip locked rows)', db, async () => {
  const t = clockNow()
  const a = await live(t)
  const b = await funded(t)
  const now = new Date(t.getTime() + 5 * D)
  const [x, y] = await Promise.all([sweep(now), sweep(now)])
  assert.equal(ops('capture'), 1)
  assert.equal(ops('void'), 1)
  assert.equal((await getBooking(a.code))!.state, 'released')
  assert.equal((await getBooking(b.code))!.state, 'expired')
  assert.ok(x.moved + y.moved <= 2)
})

test('sweep checks a waiting post before settling: X confirms after due + 72h, so it goes live, never missed', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  const r = await pastePost(b, MAYA, 'https://x.com/maya/status/1870000000000000001', { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  assert.ok(!('error' in r))
  const late = new Date(b.dueAt!.getTime() + 80 * H)
  // A page view past the hold does not expire it: only the sweep does, after checking X.
  assert.equal((await settle(b.code, late)).state, 'accepted')
  const post = { authorId: 'fx-maya', createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase in one minute', impressions: 700, kind: 'post' as const }
  const c = await sweep(late, { provider: provider(post) })
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'live')
  assert.equal(s.postId, '1870000000000000001')
  assert.equal(c.live, 1)
  assert.equal(ops('void'), 0)
  assert.ok(!(await kinds(b.id)).includes('submission_expired'))
})

test('sweep: X still down past the hold, the submission expires and the booking is missed (void)', db, async () => {
  const t = clockNow()
  const b = await accepted(t)
  await pastePost(b, MAYA, 'https://x.com/maya/status/1870000000000000002', { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  const c = await sweep(new Date(b.dueAt!.getTime() + 80 * H), { provider: provider(null) })
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'missed')
  assert.equal(c.waiting, 1)
  assert.ok((await kinds(b.id)).includes('submission_expired'))
  assert.equal(ops('void'), 1)
  // The creator is told why: the post could not be confirmed in time.
  const v = await viewFor(b.code, MAYA, new Date(b.dueAt!.getTime() + 81 * H))
  assert.equal(v?.submissionExpired, true)
})

test('sweep finishes a released booking that still owes the remainder void', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await act(b.code, MAYA, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: 45000 }, new Date(t.getTime() + H))
  await act(b.code, TOM, 'approve_change', {}, new Date(t.getTime() + 2 * H))
  await act(b.code, MAYA, 'accept', {}, new Date(t.getTime() + 3 * H))
  await act(b.code, MAYA, 'live', { liveUrl: 'https://x.com/maya/status/9', postId: '9' }, new Date(t.getTime() + 2 * D))
  fakeEscrowControl.failNext('void')
  const due = new Date(t.getTime() + 4 * D + H)
  await settle(b.code, due)
  assert.equal((await getBooking(b.code))!.pendingTx?.effect, 'void_rest')
  await sweep(due)
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'released')
  assert.equal(s.pendingTx, null)
  assert.ok(s.voidTx)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 495_000000n })
})

test('sweep settles a closed booking that still holds a stale payment', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await sweep(new Date(t.getTime() + 3 * D)) // expired, voided
  assert.equal((await getBooking(b.code))!.state, 'expired')
  // A replaced authorization left on the closed booking (nothing capturable on it any more).
  await sql`update bookings set stale_payment_info = payment_info where id = ${b.id}`
  const c = await sweep(new Date(t.getTime() + 3 * D + H))
  assert.equal((await getBooking(b.code))!.stalePaymentInfo, null)
  assert.ok((await kinds(b.id)).includes('stale_voided'))
  assert.ok(c.settled >= 1)
})

test('sweep reads impressions at day 7 through the post lane, once', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const liveAt = (await getBooking(b.code))!.liveAt!
  const post = { authorId: 'fx-maya', createdAt: liveAt, text: 'x', impressions: 24600, kind: 'post' as const }
  const p = provider(post)
  await sweep(new Date(liveAt.getTime() + 6 * D), { provider: p })
  assert.equal(p.reads, 0) // not day 7 yet
  // The public and member lanes are used up; the post lane still reads.
  const day7 = new Date(liveAt.getTime() + 7 * D + H)
  while (await chargeX(1, 'member', day7)) {
    /* fill to 90% */
  }
  const c = await sweep(day7, { provider: p })
  assert.equal(p.reads, 1)
  assert.equal(c.impressions, 1)
  const s = (await getBooking(b.code))!
  assert.equal(s.impressionsD7, 24600)
  assert.equal(s.impressions, 24600)
  await sweep(new Date(day7.getTime() + D), { provider: p })
  assert.equal(p.reads, 1)
})

// ---- /api/sweep ----

test('POST /api/sweep: 503 without the secret set, 401 without or with a wrong Bearer, POST only', db, async () => {
  const req = (auth?: string) => new Request('http://localhost/api/sweep', { method: 'POST', headers: auth ? { authorization: auth } : {} })
  delete process.env.KIT_CRON_SECRET
  assert.equal((await sweepRoute(req('Bearer anything'))).status, 503)
  process.env.KIT_CRON_SECRET = 's3cret-value'
  assert.equal((await sweepRoute(req())).status, 401)
  assert.equal((await sweepRoute(req('Bearer wrong'))).status, 401)
  assert.equal((await sweepRoute(req('s3cret-value'))).status, 401)
  assert.equal((await sweepRoute(req('bearer s3cret-value'))).status, 401)
  const ok = await sweepRoute(req('Bearer s3cret-value'))
  assert.equal(ok.status, 200)
  assert.equal(typeof (await ok.json()).moved, 'number')
  assert.equal('GET' in sweepRouteModule, false)
  assert.equal(sweepAuth('Bearer s3cret-value', 's3cret-value'), 'ok')
  assert.equal(sweepAuth('Bearer s3cret-valuf', 's3cret-value'), 'bad')
  assert.equal(sweepAuth(null, ''), 'unset')
})

// ---- notifications (a no-op hook in Task 6) ----

test('notify runs after each transition commits; a failing hook never blocks or rolls back', db, async () => {
  const seen: [NotifyKind, string][] = []
  setNotifyHook(async (kind, b) => {
    seen.push([kind, b.state])
  })
  const t = clockNow()
  const b = await live(t)
  await sweep(new Date(t.getTime() + 5 * D))
  assert.deepEqual(seen, [
    ['booked', 'funded'],
    ['accepted', 'accepted'],
    ['live', 'live'],
    ['released', 'released'],
  ])
  setNotifyHook(async () => {
    throw new Error('mail down')
  })
  const d = await funded(t)
  const r = await act(d.code, MAYA, 'decline', {}, new Date(t.getTime() + H))
  assert.ok(!('error' in r) && r.state === 'declined')
  assert.equal((await getBooking(d.code))!.state, 'declined')
  assert.ok((await getBooking(b.code))!.releasedAt)
})

test('notify: a change, its answer, a flag, a refund and a lapse each map to one kind', db, async () => {
  const seen: NotifyKind[] = []
  setNotifyHook(async (kind) => {
    seen.push(kind)
  })
  const t = clockNow()
  const a = await funded(t)
  await act(a.code, MAYA, 'change', { dueAt: new Date(t.getTime() + 12 * D) }, new Date(t.getTime() + H))
  await act(a.code, TOM, 'cancel_change', {}, new Date(t.getTime() + 2 * H))
  const b = await live(t)
  await act(b.code, TOM, 'flag', {}, new Date(t.getTime() + 2 * D + H))
  await act(b.code, OWNER, 'refund', {}, new Date(t.getTime() + 3 * D))
  const c = await funded(t)
  await settle(c.code, new Date(t.getTime() + 3 * D))
  assert.deepEqual(seen, ['booked', 'change', 'change_answered', 'booked', 'accepted', 'live', 'flagged_owner', 'refunded', 'booked', 'refunded'])
})

// ---- the grace is recorded only when granted (store rejectSubmission) is covered in post-check.test.ts ----

// ---- creator home ----

test('creator home: Earned sums released prices; Needs you lists funded (reply by) and accepted (post by)', db, async () => {
  const t = clockNow()
  assert.equal(await creatorEarnings('fx-maya'), 0)
  const r = await live(t)
  await sweep(new Date(t.getTime() + 5 * D))
  assert.equal((await getBooking(r.code))!.state, 'released')
  assert.equal(await creatorEarnings('fx-maya'), 54000)
  const f = await funded(new Date(t.getTime() + 5 * D))
  const a = await accepted(new Date(t.getTime() + 5 * D))
  const items = await creatorNeedsYou('fx-maya', new Date(t.getTime() + 5 * D + 2 * H))
  assert.deepEqual(
    items.map((i) => [i.code, i.what, i.by.getTime()]),
    [
      [f.code, 'reply', f.replyBy!.getTime()],
      [a.code, 'post', a.dueAt!.getTime()],
    ],
  )
  assert.equal(items[0].priceCents, 54000)
  assert.equal(items[0].founder, 'draftbase')
  assert.deepEqual(await creatorNeedsYou('fx-tom', new Date(t.getTime() + 5 * D)), [])
})

// ---- /admin ----

test('/admin lists stuck retries over a day old and closed bookings holding a stale payment; Release and Refund only where act allows', db, async () => {
  const t = clockNow()
  // A queued retry (nothing signed), as a re-run keeps it after a transient failure, since t + 4d + 1h.
  const stuck = await live(t)
  const queued = { op: 'capture', effect: 'capture', to: 'released', kind: 'clock', patch: {}, data: {}, attempts: 1, since: new Date(t.getTime() + 4 * D + H).toISOString() }
  await sql`update bookings set pending_tx = ${sql.json(queued)} where id = ${stuck.id}`
  assert.deepEqual(await bookingsNeedingOwner(new Date(t.getTime() + 4 * D + 2 * H)), [])
  const late = new Date(t.getTime() + 5 * D + 2 * H)
  // A closed booking that still holds a stale payment.
  const closed = await funded(t)
  await settle(closed.code, new Date(t.getTime() + 3 * D))
  await sql`update bookings set stale_payment_info = payment_info where id = ${closed.id}`
  // A flagged booking: Release and Refund.
  const flagged = await live(t)
  await act(flagged.code, TOM, 'flag', {}, new Date(t.getTime() + 2 * D + H))
  const items = await bookingsNeedingOwner(late)
  const by = (code: string) => items.filter((i) => i.code === code)
  assert.deepEqual(by(stuck.code).map((i) => [i.why, i.canRelease, i.canRefund]), [['stuck', false, false]])
  assert.deepEqual(by(closed.code).map((i) => [i.why, i.canRelease, i.canRefund]), [['stale_closed', false, false]])
  assert.deepEqual(by(flagged.code).map((i) => [i.why, i.canRelease, i.canRefund]), [['flagged', true, true]])
})

test('/admin lists a tx_reconciled attempt still open after a day', db, async () => {
  const t = clockNow()
  const b = await live(t)
  // The last move happened, then a reconcile attempt was written and nothing moved since.
  await sql`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'tx_reconciled', ${new Date(t.getTime() + 3 * D)}, ${sql.json({ nonce: 1, op: 'capture', to: 'released', kind: 'clock' })})`
  assert.deepEqual((await bookingsNeedingOwner(new Date(t.getTime() + 3 * D + H))).filter((i) => i.code === b.code), [])
  assert.deepEqual((await bookingsNeedingOwner(new Date(t.getTime() + 4 * D + H))).filter((i) => i.code === b.code).map((i) => i.why), ['stuck'])
})

test('a kept write is stamped with since, kept across re-runs, and listed as stuck after a day', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await act(b.code, MAYA, 'change', { dueAt: new Date(t.getTime() + 12 * D), priceCents: 45000 }, new Date(t.getTime() + H))
  await act(b.code, TOM, 'approve_change', {}, new Date(t.getTime() + 2 * H))
  await act(b.code, MAYA, 'accept', {}, new Date(t.getTime() + 3 * H))
  await act(b.code, MAYA, 'live', { liveUrl: 'https://x.com/maya/status/11', postId: '11' }, new Date(t.getTime() + 2 * D))
  const due = new Date(t.getTime() + 4 * D + H)
  fakeEscrowControl.failNext('void', new Error('rpc down'))
  await settle(b.code, due)
  assert.equal((await getBooking(b.code))!.pendingTx?.since, due.toISOString())
  const later = new Date(due.getTime() + 2 * D)
  fakeEscrowControl.failNext('void', new Error('rpc down'))
  await sweep(later)
  const p = (await getBooking(b.code))!.pendingTx
  assert.equal(p?.effect, 'void_rest')
  assert.equal(p?.since, due.toISOString())
  assert.deepEqual((await bookingsNeedingOwner(later)).filter((i) => i.code === b.code).map((i) => [i.why, i.note]), [['stuck', 'void_rest retrying']])
  await sweep(later)
  assert.equal((await getBooking(b.code))!.pendingTx, null)
  assert.deepEqual(await bookingsNeedingOwner(later), [])
})

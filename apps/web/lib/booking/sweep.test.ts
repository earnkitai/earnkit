import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { getEscrow } from '../chain/escrow'
import { chargeX } from '../x/spend'
import type { XTweet } from '../x/provider'
import { act, authorizeAndFund, confirmSubmission, getBooking, rejectSubmission, settle } from './store'
import { pastePost } from './post-check'
import { seedAccept, seedPayment, seedRequest } from './test-seed'
import type { Booking } from './machine'
import { sweep, sweepAuth } from './sweep'
import { bookingsNeedingOwner, ownerRefund, ownerRelease } from './admin'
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

/** Tom's Video request to Maya at `t` ($540 offer): reply by t + 72h. */
async function requested(t: Date): Promise<Booking> {
  const { maya, tom } = await cast()
  return seedRequest({ creatorId: maya, founderId: tom, now: t })
}
/** Maya's yes at `t`, due t + 10d, not paid: pay by t + 48h. */
async function accepted(t: Date): Promise<Booking> {
  const b = await requested(t)
  return seedAccept(b.code, MAYA.xUserId, WALLET, t)
}
/** Accepted and paid at `t` ($540 + $54 held), through authorizeAndFund: Locked, due t + 10d. */
async function funded(t: Date): Promise<Booking> {
  const b = await accepted(t)
  await seedPayment(b.code, t, { payer: PAYER })
  const r = await authorizeAndFund(b.code, TOM.xUserId, '0x1234', PAYER, t)
  assert.ok(!('error' in r), 'error' in r ? r.error : '')
  return r
}
const PRESENT = { seen: { post: 'present' as const } }
let postId = 1870000000000000100n
/** Funded, then live at t + 2d: payout at t + 3d. */
async function live(t: Date): Promise<Booking> {
  const b = await funded(t)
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

test('sweep releases a live booking 24h after live when the post is present (capture total and fee); a second run is idempotent', db, async () => {
  const t = clockNow()
  const b = await live(t) // live at t + 2d: payout at t + 3d
  const post = { authorId: 'fx-maya', createdAt: new Date(t.getTime() + 2 * D), text: 'x', impressions: 100, kind: 'post' as const, refs: [], conversationId: null }
  const p = provider(post)
  // Not yet: no read, no move.
  assert.equal((await sweep(new Date(t.getTime() + 3 * D - 1000), { provider: p })).moved, 0)
  assert.equal(p.reads, 0)
  const at = new Date(t.getTime() + 3 * D)
  const c = await sweep(at, { provider: p })
  assert.equal(c.moved, 1)
  assert.equal(p.reads, 1)
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'released')
  assert.ok(s.captureTx)
  const cap = fakeEscrowControl.calls.find((x) => x.op === 'capture')!
  assert.deepEqual(cap.args, [594_000000n, 54_000000n])
  // Again, an hour later: nothing moves, nothing is read or captured.
  const again = await sweep(new Date(at.getTime() + H), { provider: p })
  assert.equal(again.moved, 0)
  assert.equal(p.reads, 1)
  assert.equal(ops('capture'), 1)
})

test('sweep: X unreadable at payout leaves the booking live and lists it for the owner after 6h', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const pay = new Date(t.getTime() + 3 * D)
  await sweep(pay, { provider: provider(null) })
  await sweep(new Date(pay.getTime() + H), { provider: provider(null) })
  assert.equal((await getBooking(b.code))!.state, 'live')
  assert.equal(ops('capture') + ops('void'), 0)
  assert.deepEqual(await bookingsNeedingOwner(new Date(pay.getTime() + 6 * H)), [])
  const items = await bookingsNeedingOwner(new Date(pay.getTime() + 6 * H + 1000))
  assert.deepEqual(items.map((i) => [i.code, i.why, i.note]), [[b.code, 'overdue', 'Payout waiting on X']])
})

test('sweep never selects accepted for capture', db, async () => {
  const t = clockNow()
  // A yes with a payment built (never funded) and leftover live fields: the sweep only lapses it.
  const a = await accepted(t)
  await seedPayment(a.code, t, { payer: PAYER })
  await sql`update bookings set flag_by = ${new Date(t.getTime() + H)}, live_at = ${t}, post_id = '1870000000000000999' where id = ${a.id}`
  const p = provider({ authorId: 'fx-maya', createdAt: t, text: 'x', impressions: 1, kind: 'post' as const, refs: [], conversationId: null })
  // Before reply_by: not selected at all.
  assert.equal((await sweep(new Date(t.getTime() + 2 * H), { provider: p })).settled, 0)
  assert.equal((await getBooking(a.code))!.state, 'accepted')
  // Past reply_by: lapsed, never captured, never read.
  await sweep(new Date(t.getTime() + 49 * H), { provider: p })
  assert.equal((await getBooking(a.code))!.state, 'lapsed')
  assert.equal(ops('capture'), 0)
  assert.equal(p.reads, 0)
})

test('sweep: a waiting (unverified) link holds missed until due + 24h, then the sweep checks it and misses it (void) on a refusal', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await pastePost(b, MAYA, 'https://x.com/maya/status/1870000000000000007', { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  const due = b.dueAt!.getTime()
  // X still down an hour past due, and just before due + 24h: held.
  await sweep(new Date(due + H), { provider: provider(null) })
  await sweep(new Date(due + 24 * H - 1000), { provider: provider(null) })
  assert.equal((await getBooking(b.code))!.state, 'funded')
  assert.equal(ops('void'), 0)
  // At due + 24h X answers and refuses it (another author): rejected with no grace left, then missed and voided.
  const other = { authorId: 'fx-other', createdAt: new Date(t.getTime() + 2 * H), text: 'x', impressions: 1, kind: 'post' as const, refs: [], conversationId: null }
  const c = await sweep(new Date(due + 24 * H), { provider: provider(other) })
  assert.equal(c.rejected, 1)
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'missed')
  assert.ok(s.voidTx)
  assert.equal(s.postRejectReason, "That post isn't from @maya.")
  assert.equal(ops('void'), 1)
  assert.equal(ops('capture'), 0)
})

test('/admin lists no void-old action', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  // A v7.1 leftover: a closed booking still holding a replaced payment is not an owner item in v7.2.
  await sql`update bookings set state = 'expired', closed_at = now(), stale_payment_info = payment_info where id = ${b.id}` // v7.1 leftover
  assert.deepEqual(await bookingsNeedingOwner(new Date(t.getTime() + H)), [])
  const admin = await import('./admin')
  assert.equal('ownerVoidOld' in admin, false)
  const actions = await import('../../app/admin/actions')
  assert.equal('voidOldAction' in actions, false)
  const { readFile } = await import('node:fs/promises')
  for (const f of ['../../app/admin/OwnerButtons.tsx', '../../app/admin/page.tsx']) {
    const src = await readFile(new URL(f, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /Void old payment|old_payment|stale_closed|voidOld/, f)
  }
})

test('sweep closes each clock: a request expires, a yes lapses, a funded booking is missed with a void; flagged ones are left alone', db, async () => {
  const t = clockNow()
  const req = await requested(t)
  const yes = await accepted(t)
  const fu = await funded(t)
  const flagged = await live(t)
  const f = await act(flagged.code, TOM, 'flag', { flagReason: 'missing_must_have', note: 'Wrong product' }, new Date(t.getTime() + 2 * D + H))
  assert.ok(!('error' in f) && f.state === 'flagged')
  const c = await sweep(new Date(t.getTime() + 30 * D))
  assert.equal((await getBooking(req.code))!.state, 'expired')
  assert.equal((await getBooking(yes.code))!.state, 'lapsed')
  assert.equal((await getBooking(fu.code))!.state, 'missed')
  assert.ok((await getBooking(fu.code))!.voidTx)
  assert.equal((await getBooking(flagged.code))!.state, 'flagged')
  assert.equal(ops('void'), 1)
  assert.equal(ops('capture'), 0)
  assert.equal(c.moved, 3)
})

test('sweep is idempotent: a second run moves and sends nothing', db, async () => {
  const t = clockNow()
  await requested(t)
  await funded(t)
  const now = new Date(t.getTime() + 11 * D)
  const first = await sweep(now)
  assert.equal(first.moved, 2)
  const calls = fakeEscrowControl.calls.length
  const second = await sweep(now)
  assert.equal(second.moved, 0)
  assert.equal(fakeEscrowControl.calls.length, calls)
})

test('two sweeps at once move each booking once (concurrent settles skip locked rows)', db, async () => {
  const t = clockNow()
  const a = await requested(t)
  const b = await funded(t)
  const now = new Date(t.getTime() + 11 * D)
  const [x, y] = await Promise.all([sweep(now), sweep(now)])
  assert.equal(ops('void'), 1)
  assert.equal((await getBooking(a.code))!.state, 'expired')
  assert.equal((await getBooking(b.code))!.state, 'missed')
  assert.ok(x.moved + y.moved <= 2)
})

test('sweep checks a waiting post before settling: X confirms after due + 24h, so it goes live, never missed', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const r = await pastePost(b, MAYA, 'https://x.com/maya/status/1870000000000000001', { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  assert.ok(!('error' in r))
  const late = new Date(b.dueAt!.getTime() + 80 * H)
  // A page view past the hold does not expire it: only the sweep does, after checking X.
  assert.equal((await settle(b.code, late)).state, 'funded')
  const post = { authorId: 'fx-maya', createdAt: new Date(t.getTime() + 2 * H), text: 'Draftbase in one minute', impressions: 700, kind: 'post' as const, refs: [], conversationId: null }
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
  const b = await funded(t)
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
  const b = await live(t)
  // v7.2 never lowers a held price; a lower total is seeded so the remainder void stays covered.
  await sql`update bookings set price_cents = 45000, fee_cents = 4500, total_cents = 49500 where id = ${b.id}`
  fakeEscrowControl.failNext('void')
  const due = new Date(t.getTime() + 3 * D + H)
  await settle(b.code, due, PRESENT)
  assert.equal((await getBooking(b.code))!.pendingTx?.effect, 'void_rest')
  await sweep(due)
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'released')
  assert.equal(s.pendingTx, null)
  assert.ok(s.voidTx)
  assert.deepEqual(await getEscrow().state(b.paymentInfo!), { collected: true, capturable: 0n, refundable: 495_000000n })
})


test('sweep reads impressions at day 7 through the post lane, once', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const liveAt = (await getBooking(b.code))!.liveAt!
  // Paid out at its payout time, so only the day-7 read is counted here.
  assert.equal((await settle(b.code, new Date(liveAt.getTime() + D), PRESENT)).state, 'released')
  const post = { authorId: 'fx-maya', createdAt: liveAt, text: 'x', impressions: 24600, kind: 'post' as const, refs: [], conversationId: null }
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
  process.env.KIT_INTROS = '0' // theirs is tested in lib/intros, and needs a way to send
  const ok = await sweepRoute(req('Bearer s3cret-value')).finally(() => delete process.env.KIT_INTROS)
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
  await settle(b.code, new Date(t.getTime() + 5 * D), PRESENT)
  assert.deepEqual(seen, [
    ['requested', 'requested'],
    ['accepted', 'accepted'],
    ['locked', 'funded'],
    ['live', 'live'],
    ['paid', 'released'],
  ])
  setNotifyHook(async () => {
    throw new Error('mail down')
  })
  const d = await accepted(t)
  const r = await act(d.code, TOM, 'withdraw', {}, new Date(t.getTime() + H))
  assert.ok(!('error' in r) && r.state === 'cancelled')
  const e = await funded(t)
  const m = await settle(e.code, new Date(t.getTime() + 11 * D))
  assert.equal(m.state, 'missed')
  assert.equal((await getBooking(e.code))!.state, 'missed')
  assert.ok((await getBooking(b.code))!.releasedAt)
})

test('notify: a request, a counter, a yes, a flag, a refund and a missed clock each map to one kind', db, async () => {
  const seen: NotifyKind[] = []
  setNotifyHook(async (kind) => {
    seen.push(kind)
  })
  const t = clockNow()
  const a = await requested(t)
  await act(a.code, MAYA, 'counter', { dueAt: new Date(t.getTime() + 12 * D), receiver: WALLET }, new Date(t.getTime() + H))
  await act(a.code, TOM, 'take_counter', {}, new Date(t.getTime() + 2 * H))
  const b = await live(t)
  await act(b.code, TOM, 'flag', { flagReason: 'deleted' }, new Date(t.getTime() + 2 * D + H))
  await act(b.code, OWNER, 'refund', {}, new Date(t.getTime() + 3 * D))
  const c = await funded(t)
  await settle(c.code, new Date(t.getTime() + 11 * D))
  assert.deepEqual(seen, ['requested', 'countered', 'accepted', 'requested', 'accepted', 'locked', 'live', 'flagged_owner', 'refunded', 'requested', 'accepted', 'locked', 'refunded'])
})

// ---- the grace is recorded only when granted (store rejectSubmission) is covered in post-check.test.ts ----

// ---- creator home ----

test('creator home: Earned sums released prices; Needs you lists requested (reply by) and funded (post by)', db, async () => {
  const t = clockNow()
  assert.equal(await creatorEarnings('fx-maya'), 0)
  const r = await live(t)
  await settle(r.code, new Date(t.getTime() + 5 * D), PRESENT)
  assert.equal((await getBooking(r.code))!.state, 'released')
  assert.equal(await creatorEarnings('fx-maya'), 54000)
  const q = await requested(new Date(t.getTime() + 5 * D))
  await accepted(new Date(t.getTime() + 5 * D)) // unpaid: nothing for the creator to do yet
  const f = await funded(new Date(t.getTime() + 5 * D))
  const items = await creatorNeedsYou('fx-maya', new Date(t.getTime() + 5 * D + 2 * H))
  assert.deepEqual(
    items.map((i) => [i.code, i.what, i.by.getTime()]),
    [
      [q.code, 'reply', q.replyBy!.getTime()],
      [f.code, 'post', f.dueAt!.getTime()],
    ],
  )
  assert.equal(items[0].priceCents, 54000)
  assert.equal(items[0].founder, 'draftbase')
  assert.deepEqual(await creatorNeedsYou('fx-tom', new Date(t.getTime() + 5 * D)), [])
})

// ---- /admin ----

test('/admin lists stuck retries over a day old; Release and Refund only where act allows', db, async () => {
  const t = clockNow()
  // A queued retry (nothing signed), as a re-run keeps it after a transient failure, since t + 3d + 1h.
  const stuck = await live(t)
  const queued = { op: 'capture', effect: 'capture', to: 'released', kind: 'clock', patch: {}, data: {}, attempts: 1, since: new Date(t.getTime() + 3 * D + H).toISOString() }
  await sql`update bookings set pending_tx = ${sql.json(queued)} where id = ${stuck.id}`
  assert.deepEqual(await bookingsNeedingOwner(new Date(t.getTime() + 3 * D + 2 * H)), [])
  const late = new Date(t.getTime() + 4 * D + 2 * H)
  // A flagged booking: Release and Refund.
  const flagged = await live(t)
  await act(flagged.code, TOM, 'flag', { flagReason: 'deleted' }, new Date(t.getTime() + 2 * D + H))
  const items = await bookingsNeedingOwner(late)
  const by = (code: string) => items.filter((i) => i.code === code)
  // Its payout time (t + 3d) is also more than a day past: overdue too (fix round 1, I-2).
  assert.deepEqual(by(stuck.code).map((i) => [i.why, i.canRelease, i.canRefund]), [['stuck', false, false], ['overdue', false, false]])
  assert.deepEqual(by(flagged.code).map((i) => [i.why, i.canRelease, i.canRefund]), [['flagged', true, true]])
})

test('/admin lists a tx_reconciled attempt still open after a day', db, async () => {
  const t = clockNow()
  const b = await live(t)
  // The last move happened, then a reconcile attempt was written and nothing moved since.
  await sql`insert into booking_events (booking_id, kind, at, data) values (${b.id}, 'tx_reconciled', ${new Date(t.getTime() + 2 * D + H)}, ${sql.json({ nonce: 1, op: 'capture', to: 'released', kind: 'clock' })})`
  assert.deepEqual((await bookingsNeedingOwner(new Date(t.getTime() + 2 * D + 2 * H))).filter((i) => i.code === b.code), [])
  assert.deepEqual((await bookingsNeedingOwner(new Date(t.getTime() + 3 * D + 2 * H))).filter((i) => i.code === b.code).map((i) => i.why), ['stuck'])
})

test('a kept write is stamped with since, kept across re-runs, and listed as stuck after a day', db, async () => {
  const t = clockNow()
  const b = await live(t)
  await sql`update bookings set price_cents = 45000, fee_cents = 4500, total_cents = 49500 where id = ${b.id}`
  const due = new Date(t.getTime() + 3 * D + H)
  fakeEscrowControl.failNext('void', new Error('rpc down'))
  await settle(b.code, due, PRESENT)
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

// ---- Task 6 fix round 1 ----

test('r1 I-1: a confirm whose payout would land past the capture limit is refused; the hold expires into missed and a void', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await pastePost(b, MAYA, 'https://x.com/maya/status/1870000000000000003', { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  // A due date pushed late (the grace): the link waits into day 44 of a 45-day authorization.
  const due = t.getTime() + 43 * D + 12 * H
  await sql`update bookings set due_at = ${new Date(due)} where id = ${b.id}`
  const post = { authorId: 'fx-maya', createdAt: new Date(t.getTime() + 2 * H), text: 'x', impressions: 1, kind: 'post' as const, refs: [], conversationId: null }
  const day44 = new Date(t.getTime() + 44 * D)
  const c = await sweep(day44, { provider: provider(post) })
  assert.equal(c.live, 0)
  let s = (await getBooking(b.code))!
  assert.equal(s.state, 'funded')
  assert.equal(s.liveAt, null)
  // The hold runs out at due + 24h: missed, voided, never captured.
  await sweep(new Date(due + 24 * H), { provider: provider(post) })
  s = (await getBooking(b.code))!
  assert.equal(s.state, 'missed')
  assert.ok(s.voidTx)
  assert.equal(ops('capture'), 0)
})

test('/admin overdue: a live booking more than 6h past its payout time, and a funded one more than a day past due + 24h', db, async () => {
  const t = clockNow()
  const lv = await live(t) // payout at t + 3d
  const rq = await requested(t) // reply_by t + 72h: no money, never overdue
  const ac = await accepted(t) // pay by t + 48h: no money, never overdue
  const fu = await funded(t) // due t + 10d: overdue after t + 12d
  const overdue = async (at: Date) => (await bookingsNeedingOwner(at)).filter((i) => i.why === 'overdue').map((i) => [i.code, i.note])
  assert.deepEqual(await overdue(new Date(t.getTime() + 3 * D + 6 * H)), [])
  assert.deepEqual(await overdue(new Date(t.getTime() + 3 * D + 6 * H + 1000)), [[lv.code, 'Payout waiting on X']])
  assert.deepEqual((await overdue(new Date(t.getTime() + 12 * D))).map(([c]) => c), [lv.code])
  const items = new Map((await overdue(new Date(t.getTime() + 12 * D + 1000))).map(([c, n]) => [c, n] as const))
  assert.equal(items.size, 2)
  assert.match(String(items.get(fu.code)), /^Close was due /)
  assert.ok(!items.has(rq.code) && !items.has(ac.code))
})

test('M-6: an accepted booking with a built payment a day past its pay time is on /admin (its lapse void kept failing)', db, async () => {
  const t = clockNow()
  const ac = await accepted(t) // pay by t + 48h
  await seedPayment(ac.code, t, { payer: PAYER })
  const bare = await accepted(t) // no payment built: holds nothing, never listed
  const overdue = async (at: Date) => (await bookingsNeedingOwner(at)).filter((i) => i.why === 'overdue').map((i) => [i.code, i.note])
  assert.deepEqual(await overdue(new Date(t.getTime() + 72 * H)), [])
  assert.deepEqual(await overdue(new Date(t.getTime() + 72 * H + 1000)), [[ac.code, 'Unpaid yes past its pay time by a day. The sweep has not closed it.']])
  assert.ok(!(await overdue(new Date(t.getTime() + 80 * H))).some(([c]) => c === bare.code))
})

test('r1 M-2: a reject or confirm for a link the creator has since replaced does nothing', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const A = 'https://x.com/maya/status/1870000000000000004'
  const B = 'https://x.com/maya/status/1870000000000000005'
  await pastePost(b, MAYA, A, { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  await pastePost((await getBooking(b.code))!, MAYA, B, { provider: provider(null), now: new Date(t.getTime() + 4 * H) })
  const at = new Date(t.getTime() + 5 * H)
  assert.equal(await rejectSubmission(b.code, "We can't see that post.", at, A), false)
  const r = await confirmSubmission(b.code, { liveUrl: A, postId: '1870000000000000004' }, at, A)
  assert.ok('error' in r)
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'funded')
  assert.equal(s.postSubmittedUrl, B)
  assert.equal(s.postRejectReason, null)
  assert.equal(await rejectSubmission(b.code, "We can't see that post.", at, B), true)
})

test('r1 M-3: two sweeps at once read a waiting link from X once', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  await pastePost(b, MAYA, 'https://x.com/maya/status/1870000000000000006', { provider: provider(null), now: new Date(t.getTime() + 3 * H) })
  const p = provider({ authorId: 'fx-maya', createdAt: new Date(t.getTime() + 2 * H), text: 'x', impressions: 1, kind: 'post' as const, refs: [], conversationId: null })
  const at = new Date(t.getTime() + 5 * H)
  await Promise.all([sweep(at, { provider: p }), sweep(at, { provider: p })])
  assert.equal(p.reads, 1)
  assert.equal((await getBooking(b.code))!.state, 'live')
})

test('r1 M-5: impressions are tried at most once a day, and each try is recorded', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const liveAt = (await getBooking(b.code))!.liveAt!
  assert.equal((await settle(b.code, new Date(liveAt.getTime() + D), PRESENT)).state, 'released')
  const down = provider(null)
  const day7 = new Date(liveAt.getTime() + 7 * D + H)
  await sweep(day7, { provider: down })
  await sweep(new Date(day7.getTime() + 2 * H), { provider: down })
  assert.equal(down.reads, 1)
  assert.equal((await kinds(b.id)).filter((k) => k === 'impressions_attempt').length, 1)
  const up = provider({ authorId: 'fx-maya', createdAt: liveAt, text: 'x', impressions: 900, kind: 'post' as const, refs: [], conversationId: null })
  await sweep(new Date(day7.getTime() + D), { provider: up })
  assert.equal(up.reads, 1)
  assert.equal((await getBooking(b.code))!.impressionsD7, 900)
})

// ---- Task 6 fix round 1: owner override on a payout waiting on X ----

test('r1 owner override: the owner can release an overdue live row; a non-owner cannot; a row not yet overdue shows no buttons', db, async () => {
  const t = clockNow()
  const b = await live(t) // payout at t + 3d
  const pay = new Date(t.getTime() + 3 * D)
  // X unreadable: the re-read waits.
  await sweep(pay, { provider: provider(null) })
  // Not yet overdue (exactly 6h past payout): not listed, and the owner can't move it.
  const early = new Date(pay.getTime() + 6 * H)
  assert.deepEqual((await bookingsNeedingOwner(early)).filter((i) => i.code === b.code), [])
  assert.deepEqual(await ownerRelease(b.code, OWNER.xUserId, early), { error: "This booking can't do that now." })
  assert.deepEqual(await ownerRefund(b.code, OWNER.xUserId, early), { error: "This booking can't do that now." })
  // Overdue: listed with Release and Refund.
  const late = new Date(pay.getTime() + 6 * H + 60_000)
  const [item] = (await bookingsNeedingOwner(late)).filter((i) => i.code === b.code)
  assert.deepEqual([item.why, item.note, item.canRelease, item.canRefund], ['overdue', 'Payout waiting on X', true, true])
  // The founder, the creator and a stranger can't (refused before any settle or X read).
  const read = (await getBooking(b.code))!.postRecheckedAt
  for (const who of [TOM, MAYA, { xUserId: 'fx-nobody' }]) {
    assert.deepEqual(await ownerRelease(b.code, who.xUserId, late), { error: "You can't do that." })
    assert.deepEqual(await ownerRefund(b.code, who.xUserId, late), { error: "You can't do that." })
  }
  assert.equal((await getBooking(b.code))!.postRecheckedAt?.getTime(), read?.getTime())
  assert.equal((await getBooking(b.code))!.state, 'live')
  assert.equal(ops('capture'), 0)
  // The owner releases it: captured with the fee (X still down, so the owner's settle first changes nothing).
  assert.deepEqual(await ownerRelease(b.code, OWNER.xUserId, late), { ok: true })
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'released')
  assert.deepEqual(fakeEscrowControl.calls.find((x) => x.op === 'capture')!.args, [594_000000n, 54_000000n])
  assert.deepEqual((await bookingsNeedingOwner(late)).filter((i) => i.code === b.code), [])
})

test('r1 owner override: the owner can refund an overdue live row (void); a funded overdue row gets no buttons', db, async () => {
  const t = clockNow()
  const b = await live(t)
  const late = new Date(t.getTime() + 3 * D + 7 * H)
  await sql`update bookings set post_rechecked_at = ${late} where id = ${b.id}` // a read just now: the owner's settle reads nothing
  assert.deepEqual(await ownerRefund(b.code, OWNER.xUserId, late), { ok: true })
  const s = (await getBooking(b.code))!
  assert.equal(s.state, 'refunded')
  assert.ok(s.voidTx)
  assert.equal(ops('capture'), 0)
  // Funded past due + 48h: overdue, but release and refund are not offered (only live rows).
  const f = await funded(t)
  await sql`update bookings set post_submitted_url = 'https://x.com/maya/status/1870000000000000123', post_submitted_at = ${new Date(t.getTime() + H)} where id = ${f.id}`
  const [item] = (await bookingsNeedingOwner(new Date(f.dueAt!.getTime() + 49 * H))).filter((i) => i.code === f.code)
  assert.deepEqual([item.why, item.canRelease, item.canRefund], ['overdue', false, false])
})

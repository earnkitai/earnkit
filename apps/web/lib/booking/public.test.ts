import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { currentChainId } from '../chain/config'
import { act } from './store'
import { seedRequest } from './test-seed'
import { publicViewFor, receiptFor } from './public'
import { openOffersToUnclaimed } from './admin'
import { chainConfig } from '../chain/config'
import { basescanTx } from '../share'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const D = 24 * 3600_000
const NOW = new Date('2026-12-22T10:00:00Z')
const BRIEF = 'Secret launch notes'
const LINK = 'https://draftbase.dev/secret-must-link'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'

async function person(xId: string, handle: string, o: { live?: boolean; placeholder?: boolean; avatar?: string | null } = {}): Promise<number> {
  const [r] = await sql`
    insert into creators (x_user_id, handle, handle_lc, name, live, placeholder, avatar_url)
    values (${xId}, ${handle}, ${handle.toLowerCase()}, ${handle === 'devtom' ? 'Tom Reyes' : handle}, ${o.live ?? false}, ${o.placeholder ?? false}, ${o.avatar ?? null})
    returning id`
  return Number(r.id)
}

let founderId = 0
let voiceId = 0
let mayaId = 0

beforeEach(async () => {
  fakeEscrowControl.reset()
  if (!run) return
  await migrate()
  await resetKitForTests()
  founderId = await person('fx-tom', 'devtom', { avatar: 'https://pbs.twimg.com/tom.jpg' })
  voiceId = await person('fx-new_voice', 'new_voice', { placeholder: true })
  mayaId = await person('fx-maya', 'maya_builds', { live: true })
})
after(async () => {
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

const offer = (o: { creatorId?: number; now?: Date; unclaimed?: boolean } = {}) =>
  seedRequest({
    creatorId: o.creatorId ?? voiceId,
    founderId,
    format: 'post',
    priceCents: 15000,
    brief: BRIEF,
    link: LINK,
    mustTag: 'draftbase',
    preferredAt: new Date(NOW.getTime() + 7 * D),
    unclaimed: o.unclaimed ?? true,
    now: o.now ?? NOW,
  })

test('publicViewFor never returns brief, mustHaves, counter or declineReason', db, async () => {
  const b = await offer()
  const v = await publicViewFor(b.code, NOW)
  assert.ok(v && v.kind === 'teaser')
  assert.deepEqual(Object.keys(v), ['kind', 'code', 'founder', 'creatorHandle', 'format', 'priceCents', 'preferredAt'])
  assert.deepEqual(v.founder, { handle: 'devtom', name: 'Tom Reyes', avatarUrl: 'https://pbs.twimg.com/tom.jpg' })
  assert.equal(v.creatorHandle, 'new_voice')
  assert.equal(v.format, 'post')
  assert.equal(v.priceCents, 15000)
  assert.equal(v.preferredAt?.getTime(), NOW.getTime() + 7 * D)
  const json = JSON.stringify(v)
  assert.ok(!json.includes(BRIEF))
  assert.ok(!json.includes(LINK))
  assert.ok(!json.includes('draftbase"'))

  // A countered offer is still open: the teaser again, and the counter note never shows.
  const c = await act(b.code, { xUserId: 'fx-new_voice' }, 'counter', { priceCents: 20000, note: 'Secret counter note', dueAt: new Date(NOW.getTime() + 10 * D), receiver: WALLET }, NOW)
  assert.ok(!('error' in c), 'error' in c ? c.error : '')
  const cv = await publicViewFor(b.code, NOW)
  assert.equal(cv?.kind, 'teaser')
  assert.ok(!JSON.stringify(cv).includes('Secret counter note'))
})

test('publicViewFor does not settle: a requested row past reply_by stays requested in the DB and reads as ended', db, async () => {
  const b = await offer()
  const late = new Date(NOW.getTime() + 7 * D + 1000)
  assert.deepEqual(await publicViewFor(b.code, late), { kind: 'ended' })
  const [r] = await sql`select state from bookings where id = ${b.id}`
  assert.equal(r.state, 'requested')
  assert.equal(fakeEscrowControl.calls.length, 0)
})

test('publicViewFor: a declined offer reads as ended with no reason', db, async () => {
  const b = await offer()
  const d = await act(b.code, { xUserId: 'fx-new_voice' }, 'decline', { reason: 'Secret decline reason' }, NOW)
  assert.ok(!('error' in d), 'error' in d ? d.error : '')
  const v = await publicViewFor(b.code, NOW)
  assert.deepEqual(v, { kind: 'ended' })
})

test("a live creator's (not unclaimed) requested booking is null, as are unknown and malformed codes", db, async () => {
  const b = await offer({ creatorId: mayaId, unclaimed: false })
  assert.equal(await publicViewFor(b.code, NOW), null)
  assert.equal(await publicViewFor('aaaaaaaaaa', NOW), null)
  assert.equal(await publicViewFor("x' or 1=1", NOW), null)
})

test('openOffersToUnclaimed lists only unclaimed open rows on the running chain, newest first', db, async () => {
  const older = await offer({ now: new Date(NOW.getTime() - 60_000) })
  const newer = await offer()
  await offer({ creatorId: mayaId, unclaimed: false }) // a live creator's request
  const gone = await offer()
  await act(gone.code, { xUserId: 'fx-tom' }, 'withdraw', {}, NOW) // cancelled
  const countered = await offer()
  await act(countered.code, { xUserId: 'fx-new_voice' }, 'counter', { priceCents: 20000, dueAt: new Date(NOW.getTime() + 10 * D), receiver: WALLET }, NOW)
  const stale = await offer({ now: new Date(NOW.getTime() - 8 * D) }) // past reply_by, still 'requested' in the DB
  // Another chain's open offer.
  await sql`update bookings set chain_id = ${currentChainId() === 8453 ? 84532 : 8453} where id = ${stale.id}`
  const other = await offer()
  await sql`update bookings set chain_id = ${currentChainId() === 8453 ? 84532 : 8453} where id = ${other.id}`
  await offer({ now: new Date(NOW.getTime() - 8 * D) }) // past reply_by on this chain

  const list = await openOffersToUnclaimed(NOW)
  assert.deepEqual(
    list.map((o) => o.code),
    [newer.code, older.code],
  )
  assert.deepEqual(list[0], { code: newer.code, founder: 'devtom', creator: 'new_voice', priceCents: 15000, format: 'post', replyBy: new Date(NOW.getTime() + 7 * D) })
})

const TX = `0x${'cd'.repeat(32)}`
const POST = 'https://x.com/maya_builds/status/1870000000000000001'
const RECEIPT_KEYS = ['kind', 'code', 'creator', 'founder', 'format', 'paidCents', 'postUrl', 'basescan']

async function moveTo(id: number, state: string) {
  await sql`update bookings set state = ${state}, live_url = ${POST}, capture_tx = ${state === 'released' ? TX : null}, released_at = ${state === 'released' ? NOW : null} where id = ${id}`
}

test('receipt has no brief and appears only for released', db, async () => {
  await sql`update creators set avatar_url = 'https://pbs.twimg.com/maya.jpg', name = 'Maya Chen' where id = ${mayaId}`
  const b = await offer({ creatorId: mayaId, unclaimed: false })
  for (const s of ['funded', 'live', 'refunded']) {
    await moveTo(b.id, s)
    assert.equal(await publicViewFor(b.code, NOW), null, s)
  }
  await moveTo(b.id, 'released')
  const v = await publicViewFor(b.code, NOW)
  assert.ok(v && v.kind === 'receipt')
  assert.deepEqual(Object.keys(v), RECEIPT_KEYS)
  assert.deepEqual(v, {
    kind: 'receipt',
    code: b.code,
    creator: { handle: 'maya_builds', name: 'Maya Chen', avatarUrl: 'https://pbs.twimg.com/maya.jpg' },
    founder: { handle: 'devtom', name: 'Tom Reyes' },
    format: 'post',
    paidCents: 15000,
    postUrl: POST,
    basescan: basescanTx(TX, chainConfig().chain),
  })
  assert.ok(v.basescan?.startsWith('https://'))
  const json = JSON.stringify(v)
  assert.ok(!json.includes(BRIEF))
  assert.ok(!json.includes(LINK))
  assert.ok(!json.includes('draftbase'))
  assert.deepEqual(await receiptFor(b.code), v)

  // An unclaimed offer that was paid out gets the same receipt.
  const u = await offer()
  await moveTo(u.id, 'released')
  assert.equal((await publicViewFor(u.code, NOW))?.kind, 'receipt')
  // receiptFor is null for anything not released, and for bad codes.
  const open = await offer()
  assert.equal(await receiptFor(open.code), null)
  assert.equal(await receiptFor('nope'), null)
})

test('the teaser and the receipt never carry the target post (v7.4)', db, async () => {
  const target = { postId: '1860000000000000001', url: 'https://x.com/devtom/status/1860000000000000001' }
  const b = await seedRequest({ creatorId: voiceId, founderId, format: 'reply', target, unclaimed: true, now: NOW })
  assert.equal(b.targetPostId, target.postId)
  const teaser = await publicViewFor(b.code, NOW)
  assert.equal(teaser?.kind, 'teaser')
  assert.ok(!JSON.stringify(teaser).includes(target.postId))
  await moveTo(b.id, 'released')
  const receipt = await publicViewFor(b.code, NOW)
  assert.equal(receipt?.kind, 'receipt')
  assert.ok(!JSON.stringify(receipt).includes(target.postId))
})

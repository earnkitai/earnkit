import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { authorizeAndFund } from './store'
import { seedAccept, seedPayment, seedRequest } from './test-seed'
import type { Booking } from './machine'
import { finishingLine, viewFor } from './view'

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const savedOwners = process.env.KIT_OWNER_X_IDS
const as = (xUserId: string) => ({ xUserId, handle: xUserId })

async function person(xId: string, handle: string, name: string, payout: string | null = null): Promise<number> {
  const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, payout_address) values (${xId}, ${handle}, ${handle}, ${name}, ${payout}) returning id`
  return Number(r.id)
}

async function funded(t: Date): Promise<Booking> {
  const creatorId = await person('fx-maya', 'maya_builds', 'Maya Chen', WALLET)
  const founderId = await person('fx-tom', 'devtom', 'Tom Reyes')
  await person('fx-ana', 'ana_ships', 'Ana Lima')
  const b = await seedRequest({ creatorId, founderId, link: 'https://www.draftbase.app/launch', now: t })
  await seedAccept(b.code, 'fx-maya', WALLET, t)
  await seedPayment(b.code, t, { payer: PAYER })
  const f = await authorizeAndFund(b.code, 'fx-tom', '0x1234', PAYER, t)
  assert.ok(!('error' in f))
  return f
}

beforeEach(async () => {
  fakeEscrowControl.reset()
  process.env.KIT_OWNER_X_IDS = 'fx-owner'
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  if (savedOwners === undefined) delete process.env.KIT_OWNER_X_IDS
  else process.env.KIT_OWNER_X_IDS = savedOwners
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

test('M5: a stranger viewing a booking never settles it (the role is checked first)', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const late = new Date(t.getTime() + 10 * D + H) // past due: a settle would miss it and void
  assert.equal(await viewFor(b.code, as('fx-ana'), late), null)
  assert.equal(await viewFor(b.code, as('fx-nobody'), late), null)
  const [r] = await sql`select state from bookings where id = ${b.id}`
  assert.equal(r.state, 'funded')
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 0)
  // The creator's view settles it.
  const v = await viewFor(b.code, as('fx-maya'), late)
  assert.equal(v?.booking.state, 'missed')
})

test('viewFor: null for a stranger, no session, an unknown code or a malformed one', db, async () => {
  const b = await funded(clockNow())
  assert.equal(await viewFor(b.code, as('fx-ana')), null)
  assert.equal(await viewFor(b.code, as('fx-nobody')), null)
  assert.equal(await viewFor(b.code, null), null)
  assert.equal(await viewFor('aaaaaaaaaa', as('fx-maya')), null)
  assert.equal(await viewFor("x' or 1=1", as('fx-maya')), null)
})

test('viewFor: the creator, the founder and the owner each get their role, plus names', db, async () => {
  const b = await funded(clockNow())
  const c = await viewFor(b.code, as('fx-maya'))
  assert.equal(c?.role, 'creator')
  assert.equal(c?.booking.code, b.code)
  assert.equal(c?.booking.state, 'funded')
  assert.deepEqual(c?.founder, { handle: 'devtom', name: 'Tom Reyes', avatarUrl: null, bio: null })
  assert.deepEqual(c?.creator, { handle: 'maya_builds', name: 'Maya Chen', avatarUrl: null })
  assert.equal(c?.confirming, false)
  assert.equal(c?.payoutSaved, true)
  assert.deepEqual(c?.mustHaves, { link: 'https://www.draftbase.app/launch', tag: null })
  assert.equal(c?.counter, null)
  assert.equal(c?.wontDo, null)
  assert.equal((await viewFor(b.code, as('fx-tom')))?.payoutSaved, false)
  assert.equal((await viewFor(b.code, as('fx-tom')))?.role, 'founder')
  assert.equal((await viewFor(b.code, as('fx-owner')))?.role, 'owner')
})

test('viewFor settles first: a funded booking past its due date reads as missed', db, async () => {
  const t = clockNow()
  const b = await funded(t)
  const v = await viewFor(b.code, as('fx-maya'), new Date(t.getTime() + 10 * D + H))
  assert.equal(v?.booking.state, 'missed')
  assert.equal(fakeEscrowControl.calls.filter((c) => c.op === 'void').length, 1)
})

test('viewFor: confirming while a chain write is in flight', db, async () => {
  const b = await funded(clockNow())
  await sql`update bookings set pending_tx = ${sql.json({ op: 'void', effect: 'void', to: 'declined', kind: 'decline', patch: {}, data: {} })} where id = ${b.id}`
  // Another request holds the row (settle skips it), so the in-flight intent stays as it is.
  const v = await sql.begin(async (tx) => {
    await tx`select 1 from bookings where id = ${b.id} for update`
    return viewFor(b.code, as('fx-maya'))
  })
  assert.equal(v?.role, 'creator')
  assert.equal(v?.confirming, true)
  assert.equal(v?.finishing, false)
  assert.ok(v?.confirmingSince instanceof Date)
})

test('viewFor: finishing for released with a write open, and for a write waiting on the owner', db, async () => {
  const b = await funded(clockNow())
  const hold = (f: () => Promise<unknown>) =>
    sql.begin(async (tx) => {
      await tx`select 1 from bookings where id = ${b.id} for update`
      return f()
    })
  await sql`update bookings set state = 'released', pending_tx = ${sql.json({ op: 'void', effect: 'void_rest', to: null, kind: 'remainder', patch: {}, data: {} })} where id = ${b.id}`
  const r = (await hold(() => viewFor(b.code, as('fx-maya')))) as Awaited<ReturnType<typeof viewFor>>
  assert.equal(r?.finishing, true)
  assert.equal(finishingLine(r!.booking.state), 'Paid. EarnKit is finishing up.')
  await sql`update bookings set state = 'funded', pending_tx = null where id = ${b.id}`
  await sql`update operator_txs set status = 'needs_owner' where booking_id = ${b.id}`
  const n = (await hold(() => viewFor(b.code, as('fx-maya')))) as Awaited<ReturnType<typeof viewFor>>
  assert.equal(n?.confirming, true)
  assert.equal(n?.finishing, true)
  assert.equal(finishingLine(n!.booking.state), 'EarnKit is finishing up. Nothing for you to do.')
})

test('finishingLine: "Paid." only for released', () => {
  assert.equal(finishingLine('released'), 'Paid. EarnKit is finishing up.')
  for (const st of ['requested', 'countered', 'accepted', 'funded', 'declined', 'expired', 'lapsed', 'cancelled', 'missed', 'refunded', 'live', 'flagged'] as const)
    assert.equal(finishingLine(st), 'EarnKit is finishing up. Nothing for you to do.')
})

import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import type { Address, Hex } from 'viem'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { EscrowError } from '../chain/escrow'
import { usdcUnits } from '../chain/payment-info'
import { notificationsIdle } from '../notify'
import { noticeCopy } from '../notify/copy'
import { authorizeAndFund, getBooking, settle } from './store'
import { preparePayment } from './pay'
import { sweep } from './sweep'
import { bookingsNeedingOwner } from './admin'
import { seedAccept, seedPayment, seedRequest } from './test-seed'

/** Never two payments for one booking, whatever the chain reads say and whoever taps what. */

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const M = 60_000
const H = 3600_000
const D = 24 * H
const A: Address = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const B: Address = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
const MAYA_WALLET: Address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const SIG = `0x${'11'.repeat(65)}` as const
const TOM = 'fx-tom'
const STILL = { error: 'Still confirming your payment.' }
const PAID = { error: 'Paid. Refresh.' }
const noX = { ready: () => false, tweetById: async () => { throw new Error('no X here') } }

let mayaId = 0
let tomId = 0
const owners = process.env.KIT_OWNER_X_IDS
beforeEach(async () => {
  if (!run) return
  process.env.KIT_OWNER_X_IDS = 'fx-owner'
  await migrate()
  await resetKitForTests()
  fakeEscrowControl.reset()
  const person = async (xId: string, handle: string, payout: string | null) =>
    Number((await sql`insert into creators (x_user_id, handle, handle_lc, name, live, payout_address, price_post, price_video, price_podcast)
      values (${xId}, ${handle}, ${handle}, ${handle}, ${payout !== null}, ${payout}, 180, 540, 300) returning id`)[0].id)
  mayaId = await person('fx-maya', 'maya_builds', MAYA_WALLET)
  tomId = await person(TOM, 'devtom', null)
})
after(async () => {
  if (owners === undefined) delete process.env.KIT_OWNER_X_IDS
  else process.env.KIT_OWNER_X_IDS = owners
  await notificationsIdle()
  await sql.end()
})

const plus = (t: Date, ms: number) => new Date(t.getTime() + ms)
async function accepted(t: Date): Promise<string> {
  const r = await seedRequest({ creatorId: mayaId, founderId: tomId, now: t, priceCents: 54000 })
  await seedAccept(r.code, 'fx-maya', MAYA_WALLET, t)
  return r.code
}
/** submitSignature at a given time: the first wallet is kept as the payer, then authorizeAndFund. */
async function pay(code: string, wallet: Address, t: Date): Promise<{ ok: true } | { error: string }> {
  fakeEscrowControl.setClock(() => t)
  await sql`update bookings set payer = ${wallet}, payment_info = jsonb_set(payment_info, '{payer}', to_jsonb(${wallet}::text))
    where code = ${code} and state = 'accepted' and payer is null and payment_info is not null and pending_tx is null`
  const r = await authorizeAndFund(code, TOM, SIG, wallet, t)
  return 'error' in r ? r : { ok: true }
}
async function prepared(code: string, t: Date) {
  const p = await preparePayment(code, TOM, t)
  assert.ok(!('error' in p), 'error' in p ? p.error : '')
  return p
}
const authorized = () => fakeEscrowControl.mined.filter((x) => x.op === 'authorize' && x.status === 'success')
const lastSent = () => fakeEscrowControl.sent[fakeEscrowControl.sent.length - 1].hash
/** The node has not seen the payment yet. */
const behind = () => fakeEscrowControl.staleReads(() => ({ collected: false, capturable: 0n, refundable: 0n }))
/** The node answers until the payment is there, then its reads fail. */
const broken = () =>
  fakeEscrowControl.staleReads((s) => {
    if (s.collected) throw new EscrowError('unknown', 'rpc down')
    return s
  })
const fresh = () => fakeEscrowControl.staleReads(null)
const out = (w: Address) => -fakeEscrowControl.balance(w)

for (const [name, lag] of [['reads it as missing', behind], ['stops answering', broken]] as const)
  test(`the payment lands and the chain ${name}: still confirming for everyone, never a second payment`, db, async () => {
    const t = clockNow()
    const code = await accepted(t)
    const p = await prepared(code, t)
    lag()
    assert.deepEqual(await pay(code, A, t), STILL)
    const { salt } = (await getBooking(code))!
    // The other tab, a second click, another wallet, and after the signature's 30 minutes.
    for (const ms of [M, 40 * M, 5 * H]) {
      assert.deepEqual(await preparePayment(code, TOM, plus(t, ms)), STILL)
      for (const w of [A, B]) assert.deepEqual(await pay(code, w, plus(t, ms)), STILL)
    }
    assert.equal((await getBooking(code))!.salt, salt)
    assert.ok((await getBooking(code))!.pendingTx) // the page says it is confirming
    fresh()
    assert.deepEqual(await preparePayment(code, TOM, plus(t, 6 * H)), PAID)
    const b = (await getBooking(code))!
    assert.deepEqual([b.state, b.payer, b.authTx, b.pendingTx], ['funded', A, authorized()[0].hash, null])
    assert.deepEqual([authorized().length, out(A), out(B)], [1, BigInt(p.paymentInfo.maxAmount), 0n])
  })

test('the same without a pending write on the row (a crash after the payment was sent)', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  behind()
  await pay(code, A, t)
  await sql`update bookings set pending_tx = null, pending_nonce = null where code = ${code}`
  assert.deepEqual(await preparePayment(code, TOM, plus(t, 40 * M)), STILL)
  assert.deepEqual(await pay(code, A, plus(t, 41 * M)), STILL)
  fresh()
  assert.equal((await settle(code, plus(t, H))).state, 'funded')
  assert.equal(authorized().length, 1)
})

test('double click and two tabs at the same moment, with a node that is behind', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  behind()
  await Promise.all([pay(code, A, t), pay(code, A, t), pay(code, B, t), preparePayment(code, TOM, t), preparePayment(code, TOM, plus(t, 40 * M))])
  fresh()
  const r = await preparePayment(code, TOM, plus(t, H))
  // Whoever won, at most one payment exists and the row knows it.
  assert.ok(authorized().length <= 1)
  assert.equal('error' in r && r.error === PAID.error, authorized().length === 1)
})

test('a payment sent just before the pay window ends funds when it can be read; nothing lapses over it', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  const end = (await getBooking(code))!.replyBy!
  await prepared(code, plus(end, -M))
  behind()
  assert.deepEqual(await pay(code, A, plus(end, -1)), STILL)
  for (const ms of [0, H, 2 * D]) {
    await sweep(plus(end, ms), { provider: noX })
    assert.equal((await getBooking(code))!.state, 'accepted')
  }
  await sql`update bookings set pending_tx = null, pending_nonce = null where code = ${code}`
  await sweep(plus(end, 2 * D), { provider: noX })
  assert.equal((await getBooking(code))!.state, 'accepted')
  fresh()
  await sweep(plus(end, 2 * D + H), { provider: noX })
  assert.equal((await getBooking(code))!.state, 'funded')
  assert.equal(authorized().length, 1)
})

test('a mined revert frees the founder at once, also with another wallet', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  fakeEscrowControl.slowNext('authorize')
  assert.deepEqual(await pay(code, A, t), STILL)
  assert.deepEqual(await preparePayment(code, TOM, plus(t, 40 * M)), STILL)
  fakeEscrowControl.revert(lastSent())
  await prepared(code, plus(t, 41 * M))
  assert.deepEqual(await pay(code, B, plus(t, 41 * M)), { ok: true })
  assert.deepEqual([authorized().length, out(A)], [1, 0n])
})

test('a dropped payment: the founder can pay again once the chain proves it, without the owner', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  fakeEscrowControl.slowNext('authorize')
  await pay(code, A, t)
  // Gone from the mempool, its nonce still open: it is sent again and may still land.
  fakeEscrowControl.drop(lastSent())
  assert.deepEqual(await preparePayment(code, TOM, plus(t, M)), STILL)
  fakeEscrowControl.useNonce(fakeEscrowControl.confirmedNonce())
  await prepared(code, plus(t, 2 * M))
  assert.deepEqual(await pay(code, B, plus(t, 2 * M)), { ok: true })
  assert.deepEqual([authorized().length, out(A)], [1, 0n])
})

test('marked dropped by mistake while the node was behind: no second payment, and no lapse that leaves it held', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await prepared(code, t)
  behind()
  await pay(code, A, t)
  await sql`update operator_txs set status = 'dropped', landed_hash = null`
  await sql`update bookings set pending_tx = null, pending_nonce = null where code = ${code}`
  assert.deepEqual(await preparePayment(code, TOM, plus(t, 40 * M)), STILL)
  assert.equal((await settle(code, plus(t, 3 * D))).state, 'accepted')
  fresh()
  const b = await settle(code, plus(t, 3 * D + H))
  assert.deepEqual([b.state, out(A)], ['lapsed', 0n])
})

/** What the code before this fix did: a second payment built over one that landed. */
async function forgotten(code: string, t: Date): Promise<Hex> {
  await prepared(code, t)
  behind()
  await pay(code, A, t)
  fresh()
  await sql`update bookings set pending_tx = null, pending_nonce = null, auth_tx = null where code = ${code}`
  await seedPayment(code, t)
  return authorized()[0].hash
}

test('a landed payment the booking lost is returned in full before a new one is taken', db, async () => {
  const t = clockNow()
  const code = await accepted(t)
  await forgotten(code, t)
  behind()
  assert.deepEqual(await pay(code, B, plus(t, M)), STILL)
  fresh()
  await sweep(plus(t, 2 * M), { provider: noX })
  assert.deepEqual([(await getBooking(code))!.state, out(A)], ['accepted', 0n])
  assert.deepEqual(await pay(code, B, plus(t, 3 * M)), { ok: true })
  assert.equal(authorized().length, 2)
})

/** Both landed: the booking is funded by the second one. */
async function twice(t: Date): Promise<{ code: string; first: Hex; second: Hex }> {
  const code = await accepted(t)
  const first = await forgotten(code, t)
  await sql`update operator_txs set status = 'reverted'`
  assert.deepEqual(await pay(code, A, plus(t, M)), { ok: true })
  await sql`update operator_txs set status = 'landed' where landed_hash = ${first}`
  return { code, first, second: authorized()[1].hash }
}
const alerts = () => sql`select * from notifications where kind = 'owner_alert' and user_x_id = 'fx-owner'`

test('two payments landed: the sweep finds the extra one and returns it in full, once, in any state', db, async () => {
  const t = clockNow()
  for (const state of ['funded', 'released', 'lapsed']) {
    fakeEscrowControl.reset()
    await resetOutbox()
    const { code, first, second } = await twice(t)
    await sql`update bookings set state = ${state} where code = ${code}`
    behind()
    await sweep(plus(t, 2 * M), { provider: noX })
    assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'void').length, 0)
    fresh()
    for (const m of [3, 4, 5]) await sweep(plus(t, m * M), { provider: noX })
    const b = (await getBooking(code))!
    assert.deepEqual([b.state, b.authTx, b.voidTx, b.pendingTx], [state, second, null, null])
    assert.equal(out(A), usdcUnits(b.totalCents))
    assert.equal(fakeEscrowControl.sent.filter((x) => x.op === 'void').length, 1)
    const [e] = await sql`select data from booking_events where booking_id = ${b.id} and kind = 'extra_payment'`
    assert.deepEqual([e.data.result, e.data.authorizeTx, e.data.keptTx], ['returned', first, second])
  }
  assert.equal((await alerts()).length, 0)
})
async function resetOutbox() {
  await sql`delete from operator_txs`
}

test('the extra payment cannot be returned: the owner is told once, with both transactions, and it is tried again', db, async () => {
  const t = clockNow()
  const { code, first, second } = await twice(t)
  fakeEscrowControl.failNext('void', new EscrowError('reverted', 'escrow refused'), 2)
  await sweep(plus(t, 2 * M), { provider: noX })
  await sweep(plus(t, 3 * M), { provider: noX })
  await notificationsIdle()
  const rows = await alerts()
  assert.deepEqual(rows.map((r) => r.title), ['A booking was paid twice'])
  const b = (await getBooking(code))!
  assert.equal(b.state, 'funded')
  const who = { name: 'x', handle: 'x' }
  const texts = [(await bookingsNeedingOwner(plus(t, 3 * M))).find((x) => x.code === code)!.note!, noticeCopy('owner_alert', { booking: { ...b, extraPayment: { authorizeTx: first, keptTx: second } }, founder: who, creator: who }).note!]
  for (const text of texts) assert.ok(text.includes(first) && text.includes(second), text)
  await sweep(plus(t, 4 * M), { provider: noX })
  assert.equal(out(A), usdcUnits(b.totalCents))
  assert.deepEqual(await bookingsNeedingOwner(plus(t, 5 * M)), [])
})

test('the return is in flight: nothing else moves until it lands, and it is sent once', db, async () => {
  const t = clockNow()
  const { code } = await twice(t)
  fakeEscrowControl.slowNext('void')
  for (const m of [2, 3, 4]) await sweep(plus(t, m * M), { provider: noX })
  assert.equal(new Set(fakeEscrowControl.sent.filter((x) => x.op === 'void').map((x) => x.nonce)).size, 1)
  fakeEscrowControl.mineNext()
  await sweep(plus(t, 5 * M), { provider: noX })
  assert.equal(out(A), usdcUnits((await getBooking(code))!.totalCents))
})

// ---- random taps, wallets, times and chain trouble ----

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = Math.imul(a ^ (a >>> 15), 1 | a)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

test('250 random walks of paying: never two payments, and a held payment is always the one the booking has', db, async () => {
  const seen: Record<string, number> = {}
  const count = (k: string) => (seen[k] = (seen[k] ?? 0) + 1)
  for (let seed = 1; seed <= 250; seed++) {
    const r = rng(seed)
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]
    fakeEscrowControl.reset()
    await resetOutbox()
    const t0 = clockNow()
    const code = await accepted(t0)
    let t = t0
    const say = (m: string) => `seed ${seed}: ${m}`
    for (let i = 0; i < 16; i++) {
      t = plus(t, pick([0, M, 5 * M, 31 * M, 3 * H, 12 * H]))
      fakeEscrowControl.setClock(() => t)
      const waiting = fakeEscrowControl.sent.filter((x) => x.nonce >= fakeEscrowControl.confirmedNonce())
      const fault = pick(['none', 'none', 'behind', 'behind', 'broken', 'fresh', 'slow', 'chain'] as const)
      if (fault === 'behind') behind()
      if (fault === 'broken') broken()
      if (fault === 'fresh') fresh()
      if (fault === 'slow') fakeEscrowControl.slowNext('authorize')
      if (fault === 'chain' && waiting.length) {
        const what = pick(['mine', 'revert', 'drop', 'use'] as const)
        count(what)
        try {
          if (what === 'mine') fakeEscrowControl.mineNext()
          if (what === 'revert') fakeEscrowControl.revert(waiting[waiting.length - 1].hash)
          if (what === 'drop') fakeEscrowControl.drop(waiting[waiting.length - 1].hash)
          if (what === 'use') fakeEscrowControl.useNonce(fakeEscrowControl.confirmedNonce())
        } catch {
          // it was not waiting any more
        }
      }
      const e = pick(['prepare', 'prepare', 'pay', 'pay', 'pay', 'sweep', 'both'] as const)
      const before = authorized().length
      const res =
        e === 'prepare' ? [await preparePayment(code, TOM, t)]
        : e === 'pay' ? [await pay(code, pick([A, B]), t)]
        : e === 'both' ? await Promise.all([pay(code, A, t), preparePayment(code, TOM, t), pay(code, B, t)])
        : [await sweep(t, { provider: noX })]
      const b = (await getBooking(code))!
      if (authorized().length > before && b.state === 'accepted') count('landed, reads as missing')
      for (const x of res) if ('error' in x) count(String(x.error))
      assert.ok(authorized().length <= 1, say('two payments landed'))
      if (authorized().length) assert.equal(b.salt, authorized()[0].salt, say('the booking forgot its payment'))
      if (b.state === 'lapsed') assert.deepEqual([out(A), out(B)], [0n, 0n], say('lapsed with money held'))
    }
    // The chain is fine again: it ends funded or with everything back, and nobody is stuck.
    fresh()
    for (let i = 0; i < 6; i++) {
      t = plus(t, 40 * M)
      fakeEscrowControl.setClock(() => t)
      try {
        fakeEscrowControl.mineNext()
      } catch {
        // nothing waits
      }
      await settle(code, t)
    }
    let b = (await getBooking(code))!
    if (b.state === 'accepted') {
      await prepared(code, t)
      const r = await pay(code, A, t)
      if ('error' in r) {
        // Only a payment that is still on its way (a slow one was queued above) may answer otherwise.
        assert.deepEqual(r, STILL, say('an honest founder is stuck'))
        fakeEscrowControl.mineNext()
        await settle(code, t)
      }
      count('paid in the end')
      b = (await getBooking(code))!
    }
    count(b.state)
    const held = out(A) + out(B)
    assert.equal(held, b.state === 'funded' ? usdcUnits(b.totalCents) : 0n, say(`${b.state} with ${held} held`))
  }
  for (const k of ['landed, reads as missing', 'mine', 'revert', 'drop', 'use', 'funded', 'lapsed', 'paid in the end', STILL.error, PAID.error]) assert.ok(seen[k], `never happened: ${k} ${JSON.stringify(seen)}`)
})

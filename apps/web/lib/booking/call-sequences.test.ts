import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { chainConfig } from '../chain/config'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { buildPaymentInfo } from '../chain/payment-info'
import { act, authorizeAndFund, settle } from './store'
import { seedPayment, seedRequest } from './test-seed'
import { apply, nextOnClock, transitionPatch, type Booking, type Event, type EventInput, type Side } from './machine'

/**
 * Random walks over a paid call (v8.0): both people move it, call it off, report, answer and let clocks run, at the
 * moments that matter (a millisecond either side of every deadline). The rules are written again here from the spec,
 * from the history of moves alone, and every step the code allows is checked against them. Seeded, so a failure repeats.
 */

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const M = 60_000
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
const X: Record<Side, { xUserId: string }> = { creator: { xUserId: 'fx-ana' }, founder: { xUserId: 'fx-ben' } }

/** Runs one action (or the clocks) at `ms` after the payment and returns the booking, or null when it was refused. */
type World = { act(side: Side, e: Event, i: EventInput, ms: number): Promise<Booking | null>; clock(ms: number): Promise<Booking>; at(ms: number): Date; check(b: Booking): void }

function rng(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Tally = Record<string, number>
const FINAL = ['released', 'refunded', 'missed']

async function walk(seed: number, w: World, first: Booking, tally: Tally) {
  const r = rng(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]
  let b: Booking = first
  let now = 0
  // What the spec's rules need to know, kept from the history alone (ms after the payment).
  let call: number | null = null
  let movedBy: Side = 'founder'
  let personMove: number | null = null
  let report: { by: Side; at: number; noShow: boolean; answer: 'agree' | 'disagree' | null } | null = null
  const trail: string[] = []
  const say = (m: string) => `seed ${seed}: ${m}\n${trail.join('\n')}`
  /** The founder's right to a refund by calling it off. */
  const refundOpen = () => call === null || (movedBy === 'creator' ? now < call : now <= call - 24 * H)

  for (let n = 0; n < 40 && !FINAL.includes(b.state); n++) {
    // Time: a small step, or right up to (or just past) one of the deadlines.
    const marks = [14 * D, 30 * D, ...(call === null ? [] : [call - 24 * H, call, call + 15 * M + 24 * H]), ...(report ? [report.at + 24 * H] : [])].flatMap((m) => [m - 1, m, m + 1]).filter((m) => m >= now)
    now = r() < 0.35 && marks.length ? pick(marks) : now + pick([0, 1, M, H, 5 * H, 23 * H, 24 * H])

    const before = b.state
    const c: Booking = await w.clock(now)
    if (c.state !== before) {
      trail.push(`${now} clock ${before} to ${c.state}`)
      if (c.state === 'missed') assert.ok(call === null && now >= 14 * D, say('missed too early, or with a time picked'))
      else if (c.state === 'refunded') assert.ok(report?.by === 'founder' && report.noShow && report.answer === null && now >= report.at + 24 * H, say('refunded by a clock with no unanswered founder report'))
      else {
        assert.equal(c.state, 'released', say('unknown clock move'))
        if (report) assert.ok(report.by === 'creator' && report.noShow && report.answer === null && now >= report.at + 24 * H, say('paid by a clock over a report'))
        else assert.ok(call !== null && now >= call + 15 * M + 24 * H, say('paid before the payout time'))
        // After a move by the person, the founder had a day's notice and then a day to answer or report. (A later move
        // of the founder's own is a time they chose.)
        if (movedBy === 'creator' && personMove !== null) assert.ok(now >= personMove + 48 * H, say("paid under 48h after the person's move"))
      }
      tally[`clock ${c.state}`] = (tally[`clock ${c.state}`] ?? 0) + 1
    }
    b = c
    w.check(b)
    if (FINAL.includes(b.state)) break

    const side = pick(['creator', 'founder'] as const)
    const e = pick(b.state === 'flagged' ? (['answer_report', 'answer_report', 'set_time', 'call_off', 'report'] as const) : (['set_time', 'set_time', 'set_time', 'call_off', 'report', 'report', 'answer_report'] as const))
    // Calling it off ends the walk, so it is tried less often.
    if (e === 'call_off' && r() < 0.5) continue
    const to = pick([now, now + 1, now + 5 * M, now + 2 * H, now + 24 * H - 1, now + 24 * H, now + 24 * H + 1, now + 2 * D, now + 6 * D, 30 * D, 30 * D + 1])
    const i: EventInput = e === 'set_time' ? { callAt: w.at(to) } : e === 'report' ? { report: r() < 0.85 ? 'no_show' : 'other' } : e === 'answer_report' ? { answer: r() < 0.5 ? 'agree' : 'disagree' } : {}
    const open = refundOpen()
    const got: Booking | null = await w.act(side, e, i, now)
    trail.push(`${now} ${side} ${e} ${e === 'set_time' ? to : (i.report ?? i.answer ?? '')} ${got ? got.state : 'refused'}`)

    if (e === 'set_time') {
      const started: boolean = call !== null && now >= call
      const legal: boolean = b.state !== 'flagged' && !started && to > now && to <= 30 * D && (side === 'founder' ? open : call !== null && to >= now + 24 * H)
      assert.equal(!!got, legal, say('a move the rules disagree on'))
      if (got) {
        call = to
        movedBy = side
        if (side === 'creator') personMove = now
        assert.ok(side === 'creator' || open, say('a founder move with the refund window closed'))
      }
    } else if (e === 'call_off') {
      const legal: boolean = b.state !== 'flagged' && (side === 'founder' ? open : call === null || now < call)
      assert.equal(!!got, legal, say('a cancel the rules disagree on'))
      if (got) assert.equal(got.state, 'refunded')
    } else if (e === 'report') {
      const legal: boolean = b.state === 'live' && call !== null && now >= call
      assert.equal(!!got, legal, say('a report the rules disagree on'))
      if (got) report = { by: side, at: now, noShow: i.report === 'no_show', answer: null }
    } else {
      const legal: boolean = b.state === 'flagged' && report !== null && report.noShow && report.answer === null && report.by !== side
      assert.equal(!!got, legal, say('an answer the rules disagree on'))
      if (got) {
        report!.answer = i.answer!
        const want: string = i.answer === 'disagree' ? 'flagged' : report!.by === 'founder' ? 'refunded' : 'released'
        assert.equal(got.state, want, say('an answer that led elsewhere'))
      }
    }
    if (got) {
      const k = `${side} ${e}${got.state === b.state ? '' : ` ${got.state}`}`
      tally[k] = (tally[k] ?? 0) + 1
      b = got
    }
    w.check(b)
  }
  return b
}

/** Every path must actually come up, or the walks prove nothing about it. */
const PATHS = [
  'clock missed', 'clock released', 'clock refunded', 'creator set_time', 'founder set_time', 'founder set_time live',
  'creator call_off refunded', 'founder call_off refunded', 'creator report flagged', 'founder report flagged',
  'creator answer_report', 'founder answer_report', 'creator answer_report refunded', 'founder answer_report released',
]

test('20,000 random walks on the machine follow the rules and move the money at most once', async () => {
  const T0 = new Date('2027-01-04T12:00:00Z')
  const at = (ms: number) => new Date(T0.getTime() + ms)
  const pi = buildPaymentInfo({ payer: PAYER, receiver: WALLET, totalCents: 25000, salt: 1n, now: T0, maxFeeBps: 2000 })
  const paid = {
    id: 1, format: 'call', state: 'funded', priceCents: 20000, feeCents: 5000, totalCents: 25000, feeWaived: false, counter: null,
    fundedAt: T0, dueAt: at(14 * D), replyBy: null, flagBy: null, payer: PAYER, paymentInfo: pi, salt: '1', pendingTx: null,
    callAt: null, callOffBy: null, callReport: null, postSubmittedAt: null,
  } as unknown as Booking
  const tally: Tally = {}
  for (let seed = 1; seed <= 20_000; seed++) {
    let b = paid
    const moves: string[] = []
    const move = (state: Booking['state'], patch: object, effect?: string) => {
      if (effect) moves.push(effect)
      b = { ...b, ...patch, state }
      return b
    }
    await walk(seed, {
      at,
      async act(by, e, i, ms) {
        const x = apply(b, e, at(ms), { ...i, by })
        return 'error' in x ? null : move(x.state, x.patch, x.effect)
      },
      async clock(ms) {
        const s = nextOnClock(b, at(ms))
        return s && !s.error ? move(s.state, transitionPatch(s.state, at(ms)), s.effect) : b
      },
      check(x) {
        assert.deepEqual(moves, x.state === 'released' ? ['capture'] : FINAL.includes(x.state) ? ['void'] : [], `seed ${seed}`)
      },
    }, b, tally)
  }
  for (const p of PATHS) assert.ok((tally[p] ?? 0) >= 50, `${p}: ${tally[p] ?? 0}`)
})

beforeEach(async () => {
  fakeEscrowControl.reset()
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  fakeEscrowControl.reset()
  if (run) await resetKitForTests()
  await sql.end()
})

test('150 random walks through the store: a payout is the price and the 25%, a refund the full total, once', db, async () => {
  const ids: number[] = []
  for (const [x, h] of [['fx-ana', 'ana'], ['fx-ben', 'ben']]) {
    const [r] = await sql`insert into creators (x_user_id, handle, handle_lc, name, live) values (${x}, ${h}, ${h}, ${h}, true) returning id`
    ids.push(Number(r.id))
  }
  const t = clockNow()
  const at = (ms: number) => new Date(t.getTime() + ms)
  const usdc = (cents: number) => BigInt(cents) * 10_000n
  const noX = { ready: () => true, tweetById: async (): Promise<never> => assert.fail('a call read X') }
  const tally: Tally = {}
  const ends: Tally = {}
  for (let seed = 1; seed <= 150; seed++) {
    fakeEscrowControl.reset()
    await sql`delete from operator_txs`
    const q = await seedRequest({ creatorId: ids[0], founderId: ids[1], format: 'call', priceCents: 20000, now: t })
    const code = q.code
    await act(code, X.creator, 'accept', { receiver: WALLET }, t)
    await seedPayment(code, t, { payer: PAYER })
    const f = await authorizeAndFund(code, X.founder.xUserId, '0x1234', PAYER, t)
    assert.ok(!('error' in f), 'error' in f ? f.error : '')
    const money = () => [fakeEscrowControl.balance(WALLET), fakeEscrowControl.balance(chainConfig().feeReceiver), fakeEscrowControl.balance(PAYER)]
    const check = (b: Booking) => {
      const want = b.state === 'released' ? [usdc(20000), usdc(5000), -usdc(25000)] : FINAL.includes(b.state) ? [0n, 0n, 0n] : [0n, 0n, -usdc(25000)]
      assert.deepEqual(money(), want, `seed ${seed}: ${b.state}`)
      assert.equal(fakeEscrowControl.mined.filter((m) => m.op !== 'authorize').length, FINAL.includes(b.state) ? 1 : 0, `seed ${seed}`)
    }
    const end = await walk(seed, {
      at,
      async act(side, e, i, ms) {
        fakeEscrowControl.setClock(() => at(ms))
        const r = await act(code, X[side], e, i, at(ms))
        return 'error' in r ? null : r
      },
      async clock(ms) {
        fakeEscrowControl.setClock(() => at(ms))
        return settle(code, at(ms), { provider: noX })
      },
      check,
    }, f, tally)
    ends[end.state] = (ends[end.state] ?? 0) + 1
  }
  for (const s of ['released', 'refunded', 'missed']) assert.ok(ends[s] > 0, `${s} never came up`)
})

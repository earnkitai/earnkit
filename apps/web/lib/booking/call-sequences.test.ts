import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { now as clockNow } from '../clock'
import { chainConfig } from '../chain/config'
import { EscrowError } from '../chain/escrow'
import { fakeEscrowControl } from '../chain/fake-escrow'
import { buildPaymentInfo } from '../chain/payment-info'
import { act, authorizeAndFund, settle } from './store'
import { seedPayment, seedRequest } from './test-seed'
import { apply, nextOnClock, transitionPatch, type Booking, type Event, type EventInput, type Side } from './machine'

/**
 * Random walks over a paid call (v8.0): both people, the owner and the clocks act at the moments that matter (a
 * millisecond either side of every deadline), while chain reads fail and writes are refused or revert. The rules are
 * written again here from the spec, from the history alone, and every step the code allows is checked against them.
 *
 * Whether the two really spoke is its own hidden fact, which the entered time may or may not match. Seeded, so a
 * failure repeats.
 */

const run = isTestDb() && process.env.KIT_FAKE_ESCROW === '1'
const db = { skip: run ? false : 'needs DATABASE_URL=earnkit_test and KIT_FAKE_ESCROW=1' }
const M = 60_000
const H = 3600_000
const D = 24 * H
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'
type Actor = Side | 'owner'
const X: Record<Actor, { xUserId: string }> = { creator: { xUserId: 'fx-ana' }, founder: { xUserId: 'fx-ben' }, owner: { xUserId: 'fx-owner' } }

type World = {
  at(ms: number): Date
  /** Runs one action at `ms` after the payment; null when it was refused. */
  act(who: Actor, e: Event, i: EventInput, ms: number): Promise<Booking | null>
  /** Runs the clocks at `ms`. */
  clock(ms: number): Promise<Booking>
  /** Breaks the chain in one of a few ways, or (null) mends it. */
  fault(r: number | null): Promise<void>
  /** Where the money is, against the booking and the direction already decided. */
  check(b: Booking, to: End | null): void
}
type End = 'released' | 'refunded' | 'missed'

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

async function walk(seed: number, w: World, first: Booking, tally: Tally, faulty: boolean) {
  const r = rng(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]
  const count = (k: string) => (tally[k] = (tally[k] ?? 0) + 1)
  let b: Booking = first
  let now = 0

  // The hidden truth: when they really spoke, if they did. An honest person speaks up while there is still time.
  const spoke = r() < 0.5 ? Math.floor(r() * 16 * D) : null
  const honest = r() < 0.7
  // What the rules need, from the history alone (ms after the payment).
  let call: number | null = null
  /** Moves each side made: not the first time, not the founder's correction of it. */
  const moves: Record<Side, number> = { creator: 0, founder: 0 }
  // Some pairs never settle on a time.
  const restless = r() < 0.12
  /** Every time ever entered. */
  const entered: number[] = []
  let callBy: Side = 'founder'
  let agreed = false
  /** The founder entered the current time less than 24h before it. */
  let rushed = false
  /** Until when the founder may correct their own first time (null: it changed, or they never entered it). */
  let fixBy: number | null = null
  /** When the dispute became the owner's, and who added a note since. */
  let turn: number | null = null
  const noted = new Set<Actor>()
  let deadlinePassed = false
  let flag: { by: Side; why: 'no_show' | 'other' | 'had_call' | 'unagreed'; at: number; answer: 'agree' | 'disagree' | null } | null = null
  // Where the money is going, once decided. A founder's cancel is not due for a day.
  let going: { to: End; due: number; cancel: boolean } | null = null
  /** The moment after which the person can no longer stop a refund, however late the clock is looked at. */
  let tooLate = 0
  let founderSaidYes = false
  let ownerDecided = false
  let personGaveUp = false
  let personSpokeUp = false

  const trail: string[] = []
  const say = (m: string) => `seed ${seed}: ${m}\n${trail.join('\n')}`

  /** The clocks, from the spec: what is decided by `now` having come. */
  const clocks = () => {
    if (going) return
    if (flag) {
      const waiting = (flag.why === 'no_show' || flag.why === 'had_call') && flag.answer === null
      if (waiting && now < flag.at + D) return
      if (waiting && flag.why === 'no_show' && (flag.by === 'founder' ? !rushed : agreed)) going = { to: flag.by === 'founder' ? 'refunded' : 'released', due: now, cancel: false }
      else if (turn === null) turn = now
      else if (now >= turn + 7 * D) {
        going = { to: 'refunded', due: now, cancel: false }
        deadlinePassed = true
      }
    } else if (call === null) {
      if (now >= 14 * D) going = { to: 'missed', due: now, cancel: false }
    } else if (now >= call + 15 * M + D) {
      if (agreed) going = { to: 'released', due: now, cancel: false }
      else {
        flag = { by: 'creator', why: 'unagreed', at: now, answer: null }
        turn = now
      }
    }
  }
  /** The booking against the model: money on its way arrives at once, or stays decided while the chain is broken. */
  const agree = (got: Booking) => {
    const due = going !== null && now >= going.due
    if (FINAL.includes(got.state)) {
      assert.ok(due, say(`${got.state} with nothing due`))
      assert.equal(got.state, going!.to, say('the money went the other way'))
      if (got.state === 'released') assert.ok(agreed || founderSaidYes || ownerDecided, say('paid on silence for a time the founder never agreed to'))
      else assert.ok(!rushed || personGaveUp || ownerDecided || deadlinePassed, say('refunded on silence after a rushed time'))
      if (got.state !== 'released' && personSpokeUp) assert.ok(ownerDecided || personGaveUp || deadlinePassed, say('refunded over the word of a person who spoke up'))
    } else {
      if (!faulty) assert.ok(!due, say(`${got.state}, but the money was due`))
      assert.equal(got.callDecision?.to ?? null, going?.to ?? null, say('the saved decision is lost or wrong'))
      assert.equal(got.state, flag ? 'flagged' : call === null ? 'funded' : 'live', say('another state'))
    }
    w.check(got, due ? going!.to : null)
  }
  /** A refund is coming that the person can still stop, and until when. */
  const risk = (): number | null => {
    if (going) return going.cancel && now < going.due ? going.due : null
    if (flag) return flag.by === 'founder' && flag.why === 'no_show' && flag.answer === null && !rushed ? flag.at + D : null
    return call === null ? 14 * D : null
  }

  for (let n = 0; n < (restless ? 120 : 40) && !FINAL.includes(b.state) && now < 43 * D; n++) {
    // Time: a small step, or right up to (or just past) one of the deadlines.
    const marks = [14 * D, 30 * D, ...(call === null ? [] : [call - 2 * D, call - D, call, call + 15 * M + D]), ...(flag ? [flag.at + D] : []), ...(fixBy ? [fixBy] : []), ...(turn !== null ? [turn + 7 * D] : []), ...(going ? [going.due, going.due + 6 * H] : [])].flatMap((m) => [m - 1, m, m + 1]).filter((m) => m >= now)
    let next = restless && !flag && !going && r() < 0.8 ? now + pick([0, M]) : r() < 0.35 && marks.length ? pick(marks) : now + pick([0, 1, M, 10 * M, H, 5 * H, 23 * H, D])
    // An honest person who took the call answers before the refund, at the last moment if need be.
    const until = risk()
    const speakUp = honest && spoke !== null && !personSpokeUp && until !== null && spoke < until && next >= Math.max(spoke, until - (r() < 0.5 ? H : 1))
    if (speakUp) next = Math.max(now, spoke, Math.min(next, until - 1))
    now = next
    tooLate = until ?? tooLate

    if (faulty) await w.fault(r() < 0.5 ? r() : null)
    clocks()
    const c = await w.clock(now)
    agree(c)
    if (c.state !== b.state) {
      trail.push(`${now} clock ${b.state} to ${c.state}`)
      count(`clock ${c.state}`)
    }
    b = c
    if (FINAL.includes(b.state)) break
    // Sometimes nobody comes back until the chain works again (below).
    if (going && now >= going.due && r() < 0.15) break

    // Who does what.
    let who: Actor = pick(['creator', 'founder'] as const)
    let e: Event = pick(flag ? (['answer_report', 'answer_report', 'set_time', 'call_off', 'report', 'had_call', 'confirm', 'add_note', 'add_note'] as const) : (['set_time', 'set_time', 'agree_time', 'call_off', 'had_call', 'confirm', 'report', 'report', 'answer_report', 'add_note'] as const))
    if (restless && !flag && !going && r() < 0.9) {
      who = r() < 0.8 ? 'creator' : 'founder'
      e = moves[who] >= 5 && r() < 0.3 ? 'call_off' : 'set_time'
    }
    let answer: 'agree' | 'disagree' = pick(['agree', 'disagree'] as const)
    if (r() < 0.12) {
      who = 'owner'
      e = pick(['release', 'refund'] as const)
    }
    const sure = honest && spoke !== null && now >= spoke
    if (speakUp) {
      who = 'creator'
      e = flag ? 'answer_report' : 'had_call'
      answer = 'disagree'
    } else if (who === 'creator' && sure) {
      // They don't give away a call they took.
      if (e === 'call_off') continue
      answer = 'disagree'
    }
    // These end the walk early, so they are tried less often.
    if ((e === 'call_off' || e === 'confirm') && !speakUp && !restless && r() < 0.5) continue
    // A founder who moved a near call away and then cancels.
    if (!speakUp && !flag && !going && call !== null && entered.some((x) => x !== call && x > now && x - now < 2 * D) && r() < 0.3) {
      who = 'founder'
      e = 'call_off'
    }

    const to: number = pick<number>([now, now + 1, now + 2 * H, now + D - 1, now + D, now + D + 1, now + 30 * H, now + 40 * H, now + 2 * D, now + 6 * D, 30 * D, 30 * D + 1, ...(call === null ? [] : [call])])
    // They type a time soon, or keep what is there, often enough for the typo and same-time rules to come up.
    const shown = call !== null && r() < 0.8 ? call : to
    const why = r() < 0.85 ? ('no_show' as const) : ('other' as const)
    const i: EventInput = e === 'set_time' ? { callAt: w.at(to) } : e === 'agree_time' ? { callAt: w.at(shown) } : e === 'report' ? { report: why } : e === 'answer_report' ? { answer } : e === 'add_note' ? { note: 'Hi' } : {}

    // The rules, from the spec.
    const started: boolean = call !== null && now >= call
    const open: boolean = going === null
    const objection: boolean = going !== null && going.cancel && now < going.due
    const failing: boolean = going !== null && now >= going.due && !b.pendingTx && ((b.callTries ?? 0) >= 5 || now > going.due + 6 * H)
    const ownerTurn: boolean = going !== null ? failing : turn !== null
    const fixing: boolean = who === 'founder' && fixBy !== null && now < fixBy
    const far = now + D
    const isMove = call !== null && !fixing
    const movable: boolean = open && !flag && !started && to > now && to <= 30 * D && to !== call && (who === 'founder' ? call === null || fixing || (now <= call - D && to >= far) : to >= far)
    const spent = isMove && who !== 'owner' && moves[who] >= 5
    if (e === 'set_time' && movable && spent) count('move refused at the limit')
    const legal: Record<string, boolean> = {
      set_time: movable && !spent,
      agree_time: open && !flag && who === 'founder' && call !== null && !started && shown === call,
      call_off: !flag && !started && (who === 'creator' ? open || objection : open && (call === null || callBy === 'creator' || now <= call - D)),
      had_call: who === 'creator' && !flag && (objection || (open && !started)),
      confirm: open && ((!flag && started) || (flag !== null && who === 'founder')),
      report: open && !flag && started,
      answer_report: open && flag !== null && (flag.why === 'no_show' || flag.why === 'had_call') && flag.answer === null && flag.by !== who && now < flag.at + D,
      add_note: open && turn !== null && !noted.has(who),
      release: ownerTurn && (going === null || going.to === 'released'),
      refund: ownerTurn,
    }
    if (speakUp) assert.ok(legal[e], say('the rules leave a person who took the call no way to say so'))
    const got = await w.act(who, e, i, now)
    trail.push(`${now} ${who} ${e} ${e === 'set_time' ? to : e === 'agree_time' ? shown : (i.report ?? i.answer ?? '')} ${got ? got.state : 'refused'}`)
    assert.equal(!!got, legal[e], say('the rules disagree'))
    if (!got) {
      w.check(b, going && now >= going.due ? going.to : null)
      continue
    }
    if (e === 'set_time') {
      if (fixing) count('typo corrected')
      if (isMove) moves[who as Side]++
      fixBy = who === 'founder' && call === null ? now + 30 * M : null
      call = to
      entered.push(to)
      callBy = who as Side
      agreed = who === 'founder'
      rushed = who === 'founder' && to < now + D
    } else if (e === 'agree_time') agreed = true
    else if (e === 'call_off') {
      if (who === 'creator') personGaveUp = true
      if (moves[who as Side] >= 5) count('called off at the limit')
      const near = entered.filter((x) => x > now && x - now < 2 * D)
      if (who === 'founder' && near.length) count('late cancel')
      if (who === 'founder' && near.some((x) => x > call! || call! - now >= 2 * D)) count('late cancel after a move')
      going = { to: 'refunded', due: who === 'creator' ? now : Math.max(now + D, ...near.map((x) => x + 15 * M + D), ...entered.filter((x) => x <= now && x + 15 * M > now).map((x) => x + 15 * M + D)), cancel: who === 'founder' }
    } else if (e === 'had_call') {
      personSpokeUp = true
      going = null
      flag = { by: 'creator', why: 'had_call', at: now, answer: null }
    } else if (e === 'confirm' && who === 'founder') {
      founderSaidYes = true
      if (flag) count('it went fine, over a dispute')
      going = { to: 'released', due: now, cancel: false }
    } else if (e === 'add_note') {
      noted.add(who)
    } else if (e === 'report') {
      flag = { by: who as Side, why, at: now, answer: null }
      if (why === 'other') turn = now
      if (rushed && who === 'founder' && why === 'no_show') count('no-show after a rushed time')
    } else if (e === 'answer_report') {
      flag!.answer = answer
      if (answer === 'agree') {
        if (who === 'founder') founderSaidYes = true
        else personGaveUp = true
        going = { to: flag!.by === 'founder' ? 'refunded' : 'released', due: now, cancel: false }
      } else {
        turn = now
        if (who === 'creator') personSpokeUp = true
      }
    } else if (who === 'owner') {
      ownerDecided = true
      // Pushing what was already decided changes nothing about it.
      if (e === 'release') going = going ?? { to: 'released', due: now, cancel: false }
      else if (going === null || going.to === 'released') going = { to: 'refunded', due: now, cancel: false }
    }
    count(`${who} ${e}${got.callDecision ? ` ${got.callDecision.to}` : got.state === b.state ? '' : ` ${got.state}`}`)
    b = got
    agree(b)
  }

  // Once the chain works again, whatever was decided happens, however often it failed before.
  if (going && !FINAL.includes(b.state)) {
    await w.fault(null)
    now = Math.max(now, going.due)
    for (let k = 0; k < 3 && !FINAL.includes(b.state); k++) {
      now += H
      b = await w.clock(now)
      agree(b)
    }
    assert.equal(b.state, going.to, say('decided, but it never happened'))
    count('late')
  }
  // The call really happened before the refund came due, and the person says so in time: only the owner (or the person)
  // can have given the money back.
  if (deadlinePassed && b.state === 'refunded') count('refunded by the deadline')
  if (honest && spoke !== null && (b.state === 'refunded' || b.state === 'missed') && spoke < tooLate) {
    assert.ok(ownerDecided || personGaveUp || deadlinePassed, say('a call that really happened was refunded away'))
    count('real call, refunded by the owner or the person')
  }
  return b
}

/** Every path must actually come up, or the walks prove nothing about it. */
const PATHS = [
  'clock missed', 'clock released', 'clock refunded', 'clock flagged', 'creator set_time live', 'founder set_time live', 'creator set_time', 'founder set_time', 'founder agree_time',
  'creator call_off refunded', 'founder call_off refunded', 'creator had_call flagged', 'creator report flagged', 'founder report flagged', 'founder confirm released',
  'no-show after a rushed time', 'typo corrected', 'move refused at the limit', 'called off at the limit', 'late cancel', 'late cancel after a move', 'it went fine, over a dispute', 'creator add_note', 'founder add_note', 'refunded by the deadline', 'creator answer_report', 'founder answer_report', 'creator answer_report refunded', 'founder answer_report released', 'owner release released', 'owner refund refunded', 'late', 'real call, refunded by the owner or the person',
]

test('60,000 random walks on the rules: the money moves at most once, and only the way the spec says', async () => {
  const T0 = new Date('2027-01-04T12:00:00Z')
  const at = (ms: number) => new Date(T0.getTime() + ms)
  const pi = buildPaymentInfo({ payer: PAYER, receiver: WALLET, totalCents: 25000, salt: 1n, now: T0, maxFeeBps: 2000 })
  const paid = {
    id: 1, format: 'call', state: 'funded', priceCents: 20000, feeCents: 5000, totalCents: 25000, feeWaived: false, counter: null,
    fundedAt: T0, dueAt: at(14 * D), replyBy: null, flagBy: null, payer: PAYER, paymentInfo: pi, salt: '1', pendingTx: null,
    callAt: null, callOffBy: null, callAgreed: false, callReport: null, callDecision: null, callTries: 0, callRetryAt: null, callFixBy: null, callTimes: null, callMoves: null, callOwnerSince: null, callNotes: null, postSubmittedAt: null,
  } as unknown as Booking
  const tally: Tally = {}
  for (let seed = 1; seed <= 60_000; seed++) {
    let b = paid
    let broken = false
    const moves: string[] = []
    /** The store's loop, without a chain: a failed try is counted and waits. */
    const clock = async (ms: number): Promise<Booking> => {
      for (let i = 0; i < 3; i++) {
        const s = nextOnClock(b, at(ms))
        if (!s || s.error) break
        if (s.patch) b = { ...b, ...s.patch, state: s.state }
        else if (broken) b = { ...b, callTries: (b.callTries ?? 0) + 1, callRetryAt: at(ms + 10 * M) }
        else {
          moves.push(s.effect!)
          b = { ...b, ...transitionPatch(s.state, at(ms)), state: s.state }
        }
      }
      return b
    }
    await walk(seed, {
      at,
      clock,
      async act(who, e, i, ms) {
        const x = apply(b, e, at(ms), { ...i, by: who === 'owner' ? undefined : who })
        // The store checks these two before the rules do.
        if ('error' in x || (who === 'owner') !== (e === 'release' || e === 'refund')) return null
        assert.equal(x.effect, undefined, 'an event on a paid call never sends anything itself')
        b = { ...b, ...x.patch, state: x.state }
        return clock(ms)
      },
      async fault(x) {
        broken = x !== null
      },
      check(x) {
        assert.deepEqual(moves, x.state === 'released' ? ['capture'] : FINAL.includes(x.state) ? ['void'] : [], `seed ${seed}`)
      },
    }, b, tally, seed % 2 === 0)
  }
  for (const p of PATHS) assert.ok((tally[p] ?? 0) >= 30, `${p}: ${tally[p] ?? 0}`)
})

const owners = process.env.KIT_OWNER_X_IDS
beforeEach(async () => {
  fakeEscrowControl.reset()
  process.env.KIT_OWNER_X_IDS = X.owner.xUserId
  if (!run) return
  await migrate()
  await resetKitForTests()
})
after(async () => {
  if (owners === undefined) delete process.env.KIT_OWNER_X_IDS
  else process.env.KIT_OWNER_X_IDS = owners
  fakeEscrowControl.reset()
  if (run) await resetKitForTests()
  await sql.end()
})

test('300 random walks through the store, half with a failing chain: paid is the price and the 25%, refunded the full total, once', db, async (t0) => {
  t0.mock.method(console, 'error', () => {})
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
  for (let seed = 1; seed <= 300; seed++) {
    fakeEscrowControl.reset()
    await sql`delete from operator_txs`
    const q = await seedRequest({ creatorId: ids[0], founderId: ids[1], format: 'call', priceCents: 20000, now: t })
    const code = q.code
    await act(code, X.creator, 'accept', { receiver: WALLET }, t)
    await seedPayment(code, t, { payer: PAYER })
    const f = await authorizeAndFund(code, X.founder.xUserId, '0x1234', PAYER, t)
    assert.ok(!('error' in f), 'error' in f ? f.error : '')
    const HELD = [0n, 0n, -usdc(25000)]
    const after = (to: End) => (to === 'released' ? [usdc(20000), usdc(5000), -usdc(25000)] : [0n, 0n, 0n])
    const end = await walk(seed, {
      at,
      async act(who, e, i, ms) {
        fakeEscrowControl.setClock(() => at(ms))
        const r = await act(code, X[who], e, i, at(ms))
        return 'error' in r ? null : r
      },
      async clock(ms) {
        fakeEscrowControl.setClock(() => at(ms))
        return settle(code, at(ms), { provider: noX })
      },
      async fault(x) {
        // Whatever still waits in the mempool lands, or reverts.
        const [w] = await sql`select nonce, hashes from operator_txs where status in ('signed', 'sent') order by nonce limit 1`
        if (w && fakeEscrowControl.confirmedNonce() <= Number(w.nonce)) {
          if (x !== null && x < 0.7) fakeEscrowControl.revert(w.hashes[w.hashes.length - 1])
          else fakeEscrowControl.mineNext()
          count(tally, x !== null && x < 0.7 ? 'reverted' : 'landed late')
        }
        fakeEscrowControl.clearFailures()
        fakeEscrowControl.staleReads(null)
        if (x === null) return
        if (x < 0.2) {
          fakeEscrowControl.staleReads(() => ({ collected: false, capturable: 0n, refundable: 0n }))
          count(tally, 'behind')
        } else if (x < 0.4) fakeEscrowControl.failNext('state', new EscrowError('unknown', 'rpc down'), 99)
        else if (x < 0.6) for (const op of ['capture', 'void'] as const) fakeEscrowControl.failNext(op, new EscrowError('reverted', 'refused'), 99)
        else for (const op of ['capture', 'void'] as const) fakeEscrowControl.slowNext(op)
      },
      check(b, to) {
        const has = [fakeEscrowControl.balance(WALLET), fakeEscrowControl.balance(chainConfig().feeReceiver), fakeEscrowControl.balance(PAYER)]
        const moved = fakeEscrowControl.mined.filter((m) => m.op !== 'authorize' && m.status === 'success').length
        const final = FINAL.includes(b.state)
        // Landed but not read back yet: the money may be ahead of the booking, only ever the way it was decided.
        const want = final || (to && moved) ? after(final ? (b.state as End) : to!) : HELD
        assert.deepEqual([...has, moved], [...want, final || (to && moved) ? 1 : 0], `seed ${seed}: ${b.state}`)
      },
    }, f, tally, seed % 2 === 0)
    ends[end.state] = (ends[end.state] ?? 0) + 1
  }
  for (const s of ['released', 'refunded', 'missed']) assert.ok(ends[s] > 0, `${s} never came up`)
  for (const s of ['behind', 'reverted', 'landed late', 'late']) assert.ok(tally[s] > 0, `${s} never came up`)
})

function count(t: Tally, k: string) {
  t[k] = (t[k] ?? 0) + 1
}

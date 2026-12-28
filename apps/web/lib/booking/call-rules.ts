import { MIN_CALL_PRICE } from '../formats'
import type { Applied, Booking, ClockStep, Counter, EventInput, Event, Patch } from './machine'
import { CANT, clean, COUNTER_MS, EXPIRED, LIVE_OVERDUE_MS, MAX_PRICE_CENTS, MOVED, NO_WALLET, NOTE_MAX, noteTooLong, ONE_COUNTER, pastCaptureLimit, PAY_MS, plus, pricePatch, reached, validDate, validReceiver } from './rules'

/**
 * What is different for a call (v8.0). Pure, like machine.ts, which hands a call's events and clocks over to this file.
 *
 * Money on a paid call only ever moves through a saved decision (Booking.callDecision): an event or a clock writes it
 * down, the store commits that, and only then is anything sent to the chain. While one is saved, no other payout,
 * refund, move or report can start, so a cancel can't be lost to a failed chain read and then overtaken by the payout.
 */

const H = 3600_000
const D = 24 * H

/** A paid call with no time is refunded this long after the payment. */
export const CALL_PICK_MS = 14 * D
/** The latest time that can be picked, from the payment. */
export const CALL_AHEAD_MS = 30 * D
export const CALL_LENGTH_MS = 15 * 60_000
/** The payout comes this long after the call ends. */
export const CALL_PAYOUT_MS = 24 * H
/** The other side answers a no-show report, or "we already had the call", within this. */
export const CALL_ANSWER_MS = 24 * H
/** The person has this long to answer a founder's cancel before it refunds. */
export const CALL_CANCEL_MS = 24 * H
/** A founder's cancel with less than this to go, to any time ever entered, refunds only once the call has passed, at its payout time. */
export const CALL_LATE_CANCEL_MS = 48 * H
/** The founder may correct the first time they entered, once, within this. */
export const CALL_FIX_MS = 30 * 60_000
/** Every move, and the person's first time, is at least this far out; the founder may move it until this long before. */
export const CALL_NOTICE_MS = 24 * H
/** Each side may move the call this often. The first time, the founder's correction of it and "That works" are not moves. */
export const CALL_MOVES = 5
/** The owner decides a dispute within this of their turn starting; then the founder is refunded. */
export const CALL_OWNER_MS = 7 * D
/** Kept free on top: the owner's turn starts when the hourly sweep notices it. Noticed later than this, a release on the last days can be too late for the authorization; the refund never is. */
export const CALL_SLACK_MS = 24 * H
/** The lowest price of a call ($50). */
export const MIN_CALL_PRICE_CENTS = MIN_CALL_PRICE * 100
/** After this many failed tries at moving the money, the owner is alerted and may step in. The tries go on. */
export const CALL_TRIES_ALERT = 5

/** The two people on a booking. For a call, the creator is the person who takes it. */
export type Side = 'creator' | 'founder'

/** What someone reported or claimed about a call, and the other side's answer. Times are ISO. */
export type CallReport = {
  by: Side
  /**
   * no_show, and had_call (the person: "We already had the call"): the other side has until answerBy.
   * other: straight to the owner, no answer.
   */
  reason: 'no_show' | 'other' | 'had_call'
  note: string | null
  at: string
  answerBy: string | null
  answer: 'agree' | 'disagree' | null
  answeredAt: string | null
  answerNote: string | null
}

/** One more note from each side, while the owner decides. at is ISO. */
export type CallNotes = Partial<Record<Side, { note: string; at: string }>>

/** Where a paid call's money goes, saved before anything is sent. Open until the booking reaches `to`. Times are ISO. */
export type CallDecision = {
  to: 'released' | 'refunded' | 'missed'
  /** What decided it: the event, or `clock`. */
  why: CallEvent | 'release' | 'refund' | 'clock'
  by: Side | 'owner' | 'clock'
  at: string
  /** Nothing is sent before this. Later than `at` only for a founder's cancel, which the person may answer until then. */
  dueAt: string
}

export type CallEvent = 'set_time' | 'agree_time' | 'call_off' | 'had_call' | 'confirm' | 'report' | 'answer_report' | 'add_note'
const CALL_EVENTS: ReadonlySet<Event> = new Set<CallEvent>(['set_time', 'agree_time', 'call_off', 'had_call', 'confirm', 'report', 'answer_report', 'add_note'])
export const isCallEvent = (e: Event): e is CallEvent => CALL_EVENTS.has(e)

export type CallInput = {
  /** Which side is acting. Set only by the store, from the signed-in person. */
  by?: Side
  /** set_time: the new time. agree_time: the time the founder was shown, so they never agree to one they haven't seen. */
  callAt?: Date
  /** report */
  report?: 'no_show' | 'other'
  /** answer_report */
  answer?: 'agree' | 'disagree'
  /** call_off: when the money comes back as they were shown it (refundShown). Given and no longer true: refused, so nobody calls off on an old date. */
  refundShown?: string
}

/** The refund date changed between reading it and pressing: the page shows the new one and asks again. */
export const REFUND_CHANGED = 'When the money comes back has changed. Here is the new time.'
/** When a cancel refunds, as a page says it: 'now', 'day' (24 hours from the press), or the exact time of a late one. */
export function refundShown(d: Pick<CallDecision, 'at' | 'dueAt'>): string {
  const wait = new Date(d.dueAt).getTime() - new Date(d.at).getTime()
  return wait <= 0 ? 'now' : wait === CALL_CANCEL_MS ? 'day' : d.dueAt
}
/** The cancel, unless they were shown another refund date. */
function calledOff(b: Booking, by: Side, now: Date, dueAt: Date, input: EventInput): Result {
  const patch = decided('refunded', 'call_off', by, now, dueAt)
  if (input.refundShown !== undefined && input.refundShown !== refundShown(patch.callDecision!)) return { error: REFUND_CHANGED }
  return { state: b.state, patch }
}

type Result = Applied | { error: string }

const NOT_STARTED = "The call hasn't started yet."
const STARTED = 'This call has already started.'
const NOT_YOURS = "You can't do that on this booking."
const PAID_STATES: readonly Booking['state'][] = ['funded', 'live', 'flagged']

/** The saved decision that has not finished yet, or null. */
export function openDecision(b: Pick<Booking, 'format' | 'state' | 'callDecision'>): CallDecision | null {
  return b.format === 'call' && PAID_STATES.includes(b.state) ? (b.callDecision ?? null) : null
}

const decided = (to: CallDecision['to'], why: CallDecision['why'], by: CallDecision['by'], now: Date, dueAt = now): Patch => ({
  callDecision: { to, why, by, at: now.toISOString(), dueAt: dueAt.toISOString() },
  callTries: 0,
  callRetryAt: null,
})

// ---- windows ----

/** The latest a call may start and still leave the payout, a report's answer and the owner their time (null: no payment). */
function lastCallStart(b: Booking): number | null {
  if (!b.paymentInfo) return null
  return b.paymentInfo.authorizationExpiry * 1000 - (CALL_LENGTH_MS + CALL_PAYOUT_MS + CALL_ANSWER_MS + CALL_OWNER_MS + CALL_SLACK_MS)
}

/**
 * The last moment to enter a time: 14 days after the payment. A payment noticed very late gets less, so a cancel at the
 * last moment, the person's claim, the founder's answer and the owner's time all still fit in the authorization.
 */
export function callPickBy(b: Booking, now: Date): Date {
  const pick = now.getTime() + CALL_PICK_MS
  if (!b.paymentInfo) return new Date(pick)
  return new Date(Math.min(pick, b.paymentInfo.authorizationExpiry * 1000 - (CALL_CANCEL_MS + CALL_ANSWER_MS + CALL_OWNER_MS + CALL_SLACK_MS)))
}

/**
 * What paymentWindowOk measures from for a call paid at `now`: the latest it can end, plus the owner's time. With that
 * function's own two 24h holds (the payout time, which is also when a late cancel refunds; then the answer to a report or
 * a claim made at the last moment) the authorization covers every path.
 */
export function callWindowEnd(now: Date): Date {
  return plus(now, CALL_AHEAD_MS + CALL_LENGTH_MS + CALL_OWNER_MS + CALL_SLACK_MS)
}

// ---- clocks ----

/**
 * The current time was entered less than 24h before it, which only the founder's first time can be (liveAt is when the
 * current time was entered). A no-show on it can't refund on silence: they could have had the call already.
 */
export function rushed(b: Pick<Booking, 'callAt' | 'liveAt'>): boolean {
  return !!b.callAt && !!b.liveAt && b.callAt.getTime() - b.liveAt.getTime() < CALL_NOTICE_MS
}

/** Where an unanswered report leads. Null: silence settles nothing, so the owner decides. */
export function onSilence(b: Pick<Booking, 'callAt' | 'liveAt' | 'callAgreed'>, r: CallReport): 'released' | 'refunded' | null {
  if (r.reason !== 'no_show') return null
  if (r.by === 'founder') return rushed(b) ? null : 'refunded'
  return b.callAgreed ? 'released' : null
}

/**
 * The clock step due at `now` for a paid call, or null. A step with a patch only writes something down (a decision, or
 * the start of the owner's turn); one with an effect carries out the saved decision. An open decision stops every other
 * clock.
 */
export function callClock(b: Booking, now: Date): ClockStep | null {
  const d = openDecision(b)
  if (d) {
    if (!reached(now, new Date(d.dueAt))) return null
    if (d.to === 'released' && pastCaptureLimit(b, now)) return { state: b.state, error: 'escrow_expired' }
    if (b.callRetryAt && !reached(now, b.callRetryAt)) return null
    return { state: d.to, effect: d.to === 'released' ? 'capture' : 'void' }
  }
  const save = (to: CallDecision['to']): ClockStep =>
    to === 'released' && pastCaptureLimit(b, now) ? { state: b.state, error: 'escrow_expired' } : { state: b.state, patch: decided(to, 'clock', 'clock', now) }
  switch (b.state) {
    case 'funded':
      return reached(now, b.dueAt) ? save('missed') : null
    case 'live':
      if (!reached(now, b.flagBy)) return null
      // Silence only pays for a time the founder agreed to.
      return b.callAgreed ? save('released') : { state: 'flagged', patch: { flagReason: 'time_not_agreed', flagNote: null, callOwnerSince: now } }
    case 'flagged': {
      const r = b.callReport
      if (r?.answerBy && r.answer === null) {
        if (!reached(now, new Date(r.answerBy))) return null
        const to = onSilence(b, r)
        if (to) return save(to)
      }
      // The owner's turn, from when it is noticed. With no decision in 7 days the founder gets the money back.
      if (!b.callOwnerSince) return { state: 'flagged', patch: { callOwnerSince: now } }
      return reached(now, ownerDecidesBy(b)) ? save('refunded') : null
    }
    default:
      return null
  }
}

/** When an undecided dispute refunds by itself (null: not the owner's turn yet, or already decided). */
export function ownerDecidesBy(b: Pick<Booking, 'format' | 'state' | 'callDecision' | 'callOwnerSince'>): Date | null {
  return b.state === 'flagged' && b.callOwnerSince && !openDecision(b) ? plus(b.callOwnerSince, CALL_OWNER_MS) : null
}

/**
 * The owner may decide now: both sides had their say (a disagreement, or an answer that never came and settles
 * nothing), or nobody else has one (something went wrong, a time the founder never agreed to), or a due settlement
 * keeps failing.
 */
export function ownerTurn(b: Booking, now: Date): boolean {
  const d = openDecision(b)
  if (d) {
    const due = new Date(d.dueAt)
    if (!reached(now, due)) return false
    return (b.callTries ?? 0) >= CALL_TRIES_ALERT || now.getTime() > due.getTime() + LIVE_OVERDUE_MS || (d.to === 'released' && pastCaptureLimit(b, now))
  }
  const stuck = callClock(b, now)?.error === 'escrow_expired'
  if (b.state !== 'flagged' || stuck) return stuck
  if (reached(now, ownerDecidesBy(b))) return false
  const r = b.callReport
  if (!r?.answerBy || r.answer === 'disagree') return true
  return r.answer === null && reached(now, new Date(r.answerBy)) && onSilence(b, r) === null
}

// ---- events ----

/** A call's result for `event`, or null when a call follows the same rule as a post (decline, withdraw, authorized...). */
export function applyCall(b: Booking, event: Event, now: Date, input: EventInput): Result | null {
  switch (event) {
    case 'live':
    case 'flag':
      return { error: CANT }
    case 'accept':
    case 'counter':
    case 'take_counter':
      return beforePaying(b, event, now, input)
    case 'release':
    case 'refund':
      return ownerDecides(b, event, now)
    case 'set_time':
    case 'agree_time':
    case 'call_off':
    case 'had_call':
    case 'confirm':
    case 'report':
    case 'answer_report':
    case 'add_note':
      return afterPaying(b, event, now, input)
    default:
      return null
  }
}

/** The yes and the counter, with no date: the time is picked after the payment. A date sent along is ignored. */
function beforePaying(b: Booking, event: 'accept' | 'counter' | 'take_counter', now: Date, input: EventInput): Result {
  if (b.state !== (event === 'take_counter' ? 'countered' : 'requested')) return { error: CANT }
  if (reached(now, b.replyBy)) return { error: MOVED }
  if (event === 'accept') {
    if (!validReceiver(input.receiver)) return { error: NO_WALLET }
    return { state: 'accepted', patch: { acceptedAt: now, receiver: input.receiver, replyBy: plus(now, PAY_MS) } }
  }
  if (event === 'counter') {
    if (b.counter) return { error: ONE_COUNTER }
    const price = input.priceCents
    if (price === undefined || price === null || price === b.priceCents) return { error: 'Pick another price.' }
    if (!Number.isSafeInteger(price) || price < MIN_CALL_PRICE_CENTS) return { error: 'Pick a price of $50 or more.' }
    if (price > MAX_PRICE_CENTS) return { error: 'Pick a price of $100,000 or less.' }
    if (!validReceiver(input.receiver)) return { error: NO_WALLET }
    const note = clean(input.note)
    if (note && note.length > NOTE_MAX) return { error: noteTooLong }
    const counter: Counter = { priceCents: price, dueAt: null, note, at: now.toISOString(), answer: null }
    return { state: 'countered', patch: { counter, receiver: input.receiver, replyBy: plus(now, COUNTER_MS) } }
  }
  const c = b.counter
  if (!c || c.priceCents === null) return { error: 'There is no counter to answer.' }
  if (!b.receiver) return { error: CANT }
  return { state: 'accepted', patch: { ...pricePatch(b, c.priceCents), acceptedAt: now, replyBy: plus(now, PAY_MS), counter: { ...c, answer: 'taken' } } }
}

function ownerDecides(b: Booking, event: 'release' | 'refund', now: Date): Result {
  if (!PAID_STATES.includes(b.state)) return { error: CANT }
  const d = openDecision(b)
  // A saved refund always wins: the owner can push it again, never turn it into a payout.
  if (event === 'release' && d && d.to !== 'released') return { error: 'A refund is already on its way.' }
  if (!ownerTurn(b, now)) return { error: reached(now, ownerDecidesBy(b)) ? MOVED : b.state === 'flagged' && !d ? 'The other side still has time to answer.' : CANT }
  if (event === 'release' && pastCaptureLimit(b, now)) return { error: EXPIRED }
  // Pushing a refund again keeps what it was (a missed call stays missed) and who decided it.
  if (d && (d.to === 'released') === (event === 'release')) return { state: b.state, patch: { callTries: 0, callRetryAt: null } }
  return { state: b.state, patch: decided(event === 'release' ? 'released' : 'refunded', event, 'owner', now) }
}

/**
 * When a founder's cancel refunds: 24h from now. Late, once the call has passed, so the person can still say it happened.
 * Every time ever entered counts, so moving a near call away first shortens nothing: the latest of them wins. No time
 * is ever entered past lastCallStart, so this never ends later than the payout of the last possible call.
 */
function cancelDue(b: Booking, now: Date): Date {
  const near = enteredTimes(b).filter((t) => t - now.getTime() < CALL_LATE_CANCEL_MS)
  return new Date(Math.max(now.getTime() + CALL_CANCEL_MS, ...near.map((t) => t + CALL_LENGTH_MS + CALL_PAYOUT_MS)))
}
const enteredTimes = (b: Booking): number[] => [...(b.callTimes ?? []).map((t) => new Date(t).getTime()), ...(b.callAt ? [b.callAt.getTime()] : [])]

function afterPaying(b: Booking, event: CallEvent, now: Date, input: EventInput): Result {
  const by = input.by
  if (!by || !PAID_STATES.includes(b.state)) return { error: CANT }
  const started = reached(now, b.callAt ?? null)
  const d = openDecision(b)
  if (d) {
    const answerable = d.why === 'call_off' && d.by === 'founder' && !reached(now, new Date(d.dueAt))
    if (answerable && by === 'creator') {
      if (event === 'had_call') return claim(b, now, input)
      if (event === 'call_off' && !started) return calledOff(b, by, now, now, input)
    }
    return { error: d.why === 'call_off' ? 'This call was called off.' : MOVED }
  }
  const due = callClock(b, now)
  if (due && !due.error) return { error: MOVED }

  switch (event) {
    case 'set_time':
      return setTime(b, now, by, input.callAt)
    case 'agree_time':
      if (by !== 'founder') return { error: NOT_YOURS }
      if (b.state !== 'live' || !b.callAt) return { error: CANT }
      if (started) return { error: STARTED }
      if (!validDate(input.callAt) || input.callAt.getTime() !== b.callAt.getTime()) return { error: 'The time changed. Check it again.' }
      return { state: 'live', patch: { callAgreed: true } }
    case 'call_off':
      if (b.state === 'flagged') return { error: CANT }
      if (started) return { error: STARTED }
      if (by === 'creator') return calledOff(b, by, now, now, input)
      if (b.state === 'live' && !(b.callOffBy && now.getTime() <= b.callOffBy.getTime())) return { error: "It's less than 24 hours away, so you can't call it off now." }
      return calledOff(b, by, now, cancelDue(b, now), input)
    case 'had_call':
      if (by !== 'creator') return { error: NOT_YOURS }
      if (b.state === 'flagged') return { error: CANT }
      if (started) return { error: 'The time for this call has come. Tell us how it went.' }
      return claim(b, now, input)
    case 'confirm':
      // Their word pays from any dispute nobody has decided yet.
      if (b.state === 'flagged' && by === 'founder') return payNow(b, 'confirm', by, now)
      if (b.state !== 'live') return { error: CANT }
      if (!started) return { error: NOT_STARTED }
      // The person's "it went fine" is kept as an event; only the founder's pays early.
      return by === 'creator' ? { state: 'live', patch: {} } : payNow(b, 'confirm', by, now)
    case 'report':
      if (b.state !== 'live') return { error: CANT }
      if (!started) return { error: NOT_STARTED }
      if (input.report !== 'no_show' && input.report !== 'other') return { error: 'Pick what went wrong.' }
      return flagged(by, input.report, now, input)
    case 'answer_report': {
      const r = b.callReport
      if (b.state !== 'flagged' || !r?.answerBy || r.answer !== null || reached(now, new Date(r.answerBy))) return { error: CANT }
      if (by === r.by) return { error: NOT_YOURS }
      if (input.answer !== 'agree' && input.answer !== 'disagree') return { error: 'Pick an answer.' }
      const answerNote = clean(input.note)
      if (answerNote && answerNote.length > NOTE_MAX) return { error: noteTooLong }
      const callReport: CallReport = { ...r, answer: input.answer, answeredAt: now.toISOString(), answerNote }
      // They disagree: the owner decides, and no clock moves it.
      if (input.answer === 'disagree') return { state: 'flagged', patch: { callReport, callOwnerSince: now } }
      const s = r.by === 'founder' ? { state: b.state, patch: decided('refunded', 'answer_report', by, now) } : payNow(b, 'answer_report', by, now)
      return 'error' in s ? s : { state: b.state, patch: { ...s.patch, callReport } }
    }
    case 'add_note': {
      if (!ownerTurn(b, now)) return { error: CANT }
      if (b.callNotes?.[by]) return { error: 'You already added a note.' }
      const note = clean(input.note)
      if (!note) return { error: 'Add a note.' }
      if (note.length > NOTE_MAX) return { error: noteTooLong }
      return { state: 'flagged', patch: { callNotes: { ...b.callNotes, [by]: { note, at: now.toISOString() } } } }
    }
  }
}

function payNow(b: Booking, why: CallEvent, by: Side, now: Date): Result {
  return pastCaptureLimit(b, now) ? { error: EXPIRED } : { state: b.state, patch: decided('released', why, by, now) }
}

function flagged(by: Side, reason: CallReport['reason'], now: Date, input: EventInput): Result {
  const note = clean(input.note)
  if (note && note.length > NOTE_MAX) return { error: noteTooLong }
  const answerBy = reason === 'other' ? null : plus(now, CALL_ANSWER_MS).toISOString()
  const callReport: CallReport = { by, reason, note, at: now.toISOString(), answerBy, answer: null, answeredAt: null, answerNote: null }
  return { state: 'flagged', patch: { flagReason: reason, flagNote: note, callReport, ...(answerBy ? {} : { callOwnerSince: now }) } }
}

/** "We already had the call": stops every clock and a founder's cancel. The founder answers; silence never pays. */
function claim(b: Booking, now: Date, input: EventInput): Result {
  const r = flagged('creator', 'had_call', now, input)
  return 'error' in r ? r : { ...r, patch: { ...r.patch, callDecision: null } }
}

/**
 * The time of a call: in the future and at most 30 days after the payment (and never so late that the payout, a report
 * and the owner's decision could outrun the authorization; only a payment noticed days late gets near that).
 *
 * - Either side enters the first one. The founder's may be at any notice (they book it on the person's own calendar).
 * - The founder may move it until 24h before it starts, whoever moved it last. The person may until it starts.
 * - Every other time than the founder's first is at least 24h away.
 * - The founder may correct their own first time once, within 30 minutes and before it starts, as if entering it again.
 * - Each side has CALL_MOVES moves. At the limit only moving stops: calling off, the other side's moves and all that follows stay.
 * - callOffBy is only for cancelling: 24h before a time the founder picked, or the start of one the person picked.
 * - A time from the founder is agreed. One from the person needs the founder's yes (agree_time) before silence pays.
 */
function setTime(b: Booking, now: Date, by: Side, t: Date | undefined): Result {
  if (b.state === 'flagged' || !b.fundedAt) return { error: CANT }
  const person = by === 'creator'
  const fix = !person && b.state === 'live' && !!b.callFixBy && !reached(now, b.callFixBy)
  if (b.state === 'live') {
    if (!b.callAt || reached(now, b.callAt)) return { error: STARTED }
    if (!person && !fix && now.getTime() > b.callAt.getTime() - CALL_NOTICE_MS) return { error: "It's less than 24 hours away, so you can't move it now." }
  }
  const moves = b.callMoves?.[by] ?? 0
  const isMove = b.state === 'live' && !fix
  if (isMove && moves >= CALL_MOVES) return { error: `You've moved this call ${CALL_MOVES} times, which is the most we can do. You can still call it off.` }
  if (!validDate(t)) return { error: 'Pick a time.' }
  if (b.callAt && t.getTime() === b.callAt.getTime()) return { error: "That's already the time." }
  const latest = b.fundedAt.getTime() + CALL_AHEAD_MS
  const last = Math.min(latest, lastCallStart(b) ?? latest)
  const soonest = now.getTime() + CALL_NOTICE_MS
  const notice = person || (b.state === 'live' && !fix)
  if (notice && soonest > last) return { error: b.state === 'live' ? "There's no time left to move it. You can still call it off." : "There's no time left to pick one." }
  if (t.getTime() <= now.getTime()) return { error: 'Pick a time in the future.' }
  if (notice && t.getTime() < soonest) return { error: 'Pick a time at least 24 hours from now.' }
  if (t.getTime() > latest) return { error: 'Pick a time within 30 days of the payment.' }
  if (t.getTime() > last) return { error: 'That is too late for this payment. Pick an earlier time.' }
  return {
    state: 'live',
    patch: {
      callAt: t,
      liveAt: now,
      flagBy: plus(t, CALL_LENGTH_MS + CALL_PAYOUT_MS),
      callOffBy: person ? t : plus(t, -CALL_NOTICE_MS),
      callAgreed: !person,
      callTimes: [...enteredTimes(b), t.getTime()].filter((x, i, all) => all.indexOf(x) === i && x + CALL_LENGTH_MS > now.getTime()).map((x) => new Date(x).toISOString()),
      ...(isMove ? { callMoves: { ...b.callMoves, [by]: moves + 1 } } : {}),
      callFixBy: !person && b.state === 'funded' ? plus(now, CALL_FIX_MS) : null,
    },
  }
}

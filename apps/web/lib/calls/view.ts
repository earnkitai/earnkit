import { CALL_LENGTH_MS, CALL_AHEAD_MS, CALL_LATE_CANCEL_MS, CALL_MOVES, CALL_NOTICE_MS, onSilence, openDecision, ownerDecidesBy, refundShown, type Side } from '../booking/call-rules'
import { apply, type Booking, type EventInput } from '../booking/machine'
import { feeCents } from '../booking/rules'
import type { BookingView } from '../booking/view'
import type { CallTopic } from '../formats'
import { outcome, reviewWhy } from '../notify/call-copy'

/**
 * What one side of a call sees on /b/<code> and /bookings. Pure. The page hands the browser this and never the booking:
 * no wallet, no email, no booking link, no fee or total for the person, and nobody else's private note.
 *
 * What someone may do now is asked of the state machine itself (a dry run of each event), so no rule is written twice.
 * Times are ISO; the page shows them in the reader's own zone.
 */

type OpenReport = { about: 'no_show' | 'had_call'; note: string | null; until: string; silence: 'released' | 'refunded' | null }
export type CallScreen =
  /** The founder waits for the answer; the person has it to give. */
  | { is: 'asked'; until: string | null }
  | { is: 'request'; until: string | null }
  /** The person's one other price, in cents. total: only for the founder. */
  | { is: 'suggested'; price: number; fee: number | null; total: number | null; note: string | null; until: string | null }
  /** taken: the founder said yes to the person's price. */
  | { is: 'pay'; taken: boolean; until: string | null }
  | { is: 'said_yes'; taken: boolean; until: string | null }
  | { is: 'confirming' }
  /** Paid. */
  | { is: 'pick'; until: string | null }
  | { is: 'booked' }
  /** From the start of the call until the payout. saidFine: the person already said it went fine. */
  | { is: 'after'; over: boolean; pays: string | null; saidFine: boolean }
  /** The founder called it off: when the refund goes. */
  | { is: 'off'; refunds: string }
  /** A report or a claim, open for an answer. silence: where the money goes with none (null: EarnKit decides). */
  | ({ is: 'waiting' } & OpenReport)
  | ({ is: 'answer' } & OpenReport)
  /** said: what the other side told us, that they know we pass on. mine: the one note this side added. */
  | { is: 'review'; why: string; until: string | null; said: string | null; mine: string | null }
  | { is: 'moving'; to: 'paid' | 'back'; why: string }
  /** happy: paid because it went fine (the founder said so, or nobody said otherwise). */
  | { is: 'ended'; how: 'paid' | 'back' | 'declined' | 'expired' | 'unpaid' | 'price_unanswered' | 'withdrawn' | 'price_refused'; why: string; happy: boolean }

export type CallCan = {
  /**
   * Enter or move the time. refused: why not now, in the server's words. fix: correcting the time just entered.
   * close: a time nearer than this (ms) can't be called off, and a no-show on it is EarnKit's to decide. Null: none that near can be picked. */
  time: { refused: string | null; min: string; max: string; notice: boolean; fix: boolean; left: number; close: number | null } | null
  /** Call it off. refunds: refundShown (call-rules.ts), and the page sends it back with the press. */
  off: { refused: string } | { refunds: string } | null
  agree: boolean
  had: boolean
  /** "It went fine", and "didn't show up" or "something went wrong". */
  fine: boolean
  report: boolean
  note: boolean
}

const other = (s: Side): Side => (s === 'creator' ? 'founder' : 'creator')
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null)
const PICK_A_TIME = 'Pick a time.'

export type ScreenExtra = { confirming?: boolean; saidFine?: boolean; name: Record<Side, string> }

export function callScreen(b: Booking, side: Side, now: Date, x: ScreenExtra): CallScreen {
  const founder = side === 'founder'
  const until = iso(b.replyBy)
  const why = outcome(b, side, x.name)
  const d = openDecision(b)
  const r = b.callReport
  if (d) {
    if (d.why === 'call_off' && d.by === 'founder' && new Date(d.dueAt) > now) return { is: 'off', refunds: iso(d.dueAt)! }
    return { is: 'moving', to: d.to === 'released' ? 'paid' : 'back', why }
  }
  switch (b.state) {
    case 'requested':
      return { is: founder ? 'asked' : 'request', until }
    case 'countered': {
      const price = b.counter?.priceCents ?? b.priceCents
      const fee = feeCents(price, false, 'call')
      return { is: 'suggested', price, fee: founder ? fee : null, total: founder ? price + fee : null, note: b.counter?.note ?? null, until }
    }
    case 'accepted':
      if (x.confirming && founder) return { is: 'confirming' }
      return { is: founder ? 'pay' : 'said_yes', taken: b.counter?.answer === 'taken', until }
    case 'funded':
      return { is: 'pick', until: iso(b.dueAt) }
    case 'live': {
      const start = b.callAt?.getTime() ?? Infinity
      if (now.getTime() < start) return { is: 'booked' }
      return { is: 'after', over: now.getTime() >= start + CALL_LENGTH_MS, pays: iso(b.flagBy), saidFine: !founder && !!x.saidFine }
    }
    case 'flagged': {
      if (r?.answerBy && r.answer === null && r.reason !== 'other' && new Date(r.answerBy) > now)
        return { is: r.by === side ? 'waiting' : 'answer', about: r.reason, note: r.note, until: iso(r.answerBy)!, silence: onSilence(b, r) }
      const said = r ? (r.by === side ? r.answerNote : r.note) : null
      return { is: 'review', why: reviewWhy(b, side, x.name), until: iso(ownerDecidesBy(b)), said, mine: b.callNotes?.[side]?.note ?? null }
    }
    case 'released':
      return { is: 'ended', how: 'paid', why, happy: !why || b.callDecision?.why === 'confirm' }
    case 'refunded':
    case 'missed':
      return { is: 'ended', how: 'back', why, happy: false }
    case 'declined':
      return { is: 'ended', how: 'declined', why: b.declineReason ?? '', happy: false }
    case 'expired':
      return { is: 'ended', how: 'expired', why: '', happy: false }
    case 'lapsed':
      return { is: 'ended', how: b.acceptedAt ? 'unpaid' : 'price_unanswered', why: '', happy: false }
    case 'cancelled':
      return { is: 'ended', how: b.counter?.answer === 'refused' ? 'price_refused' : 'withdrawn', why: '', happy: false }
  }
}

export function callCan(b: Booking, side: Side, now: Date): CallCan {
  const by = side
  const dry = (e: Parameters<typeof apply>[1], i: EventInput = {}) => apply(b, e, now, { by, ...i })
  const ok = (e: Parameters<typeof apply>[1], i?: EventInput) => !('error' in dry(e, i))
  const before = !openDecision(b) && (b.state === 'funded' || (b.state === 'live' && !!b.callAt && b.callAt > now))

  let time: CallCan['time'] = null
  if (before && b.fundedAt) {
    const r = dry('set_time')
    const fix = by === 'founder' && b.state === 'live' && !!b.callFixBy && b.callFixBy > now
    const notice = by === 'creator' || (b.state === 'live' && !fix)
    time = {
      // With no time given, everything else allowed answers "Pick a time."
      refused: 'error' in r && r.error !== PICK_A_TIME ? r.error : null,
      min: new Date(now.getTime() + (notice ? CALL_NOTICE_MS : 0)).toISOString(),
      max: new Date(b.fundedAt.getTime() + CALL_AHEAD_MS).toISOString(),
      notice,
      fix,
      left: CALL_MOVES - (b.callMoves?.[by] ?? 0),
      close: notice ? null : CALL_NOTICE_MS,
    }
  }
  const o = dry('call_off')
  const off: CallCan['off'] = 'error' in o ? (before ? { refused: o.error } : null) : { refunds: refundShown(o.patch.callDecision!) }
  return {
    time,
    off,
    agree: side === 'founder' && !b.callAgreed && !!b.callAt && ok('agree_time', { callAt: b.callAt }),
    had: side === 'creator' && ok('had_call'),
    fine: ok('confirm'),
    report: ok('report', { report: 'no_show' }),
    note: ok('add_note', { note: 'x' }),
  }
}

/** Whether the next step is theirs. */
export function yourTurn(s: CallScreen, side: Side, can: Pick<CallCan, 'agree'>): boolean {
  switch (s.is) {
    case 'request':
    case 'pay':
    case 'answer':
      return true
    case 'suggested':
    case 'pick':
      return side === 'founder'
    case 'booked':
      return can.agree
    case 'after':
      return s.over && !s.saidFine
    default:
      return false
  }
}

/** The next moment this page would say something else, so an open one can ask again. */
function changesAt(b: Booking, now: Date): string | null {
  const start = b.callAt?.getTime()
  const at = [
    b.replyBy, b.dueAt, b.flagBy, b.callFixBy, b.callOffBy, b.callDecision?.dueAt, b.callReport?.answerBy,
    // The refund date of a cancel changes 48h before every time ever entered, and again once it has passed.
    ...[...(b.callTimes ?? []), ...(b.callAt ? [b.callAt] : [])].flatMap((t) => [new Date(new Date(t).getTime() - CALL_LATE_CANCEL_MS), new Date(new Date(t).getTime() + CALL_LENGTH_MS)]),
    ...(start ? [new Date(start - CALL_NOTICE_MS), b.callAt, new Date(start + CALL_LENGTH_MS)] : []),
  ]
    .map((d) => (d ? new Date(d).getTime() : 0))
    .filter((t) => t > now.getTime())
  return at.length ? new Date(Math.min(...at)).toISOString() : null
}

export type CallView = {
  code: string
  side: Side
  /** The other person, as their public page shows them. */
  them: { handle: string; name: string; first: string; avatarUrl: string | null; bio: string | null }
  topic: CallTopic | null
  note: string
  sent: string
  /** What the person gets, in cents. */
  price: number
  /** What the founder pays. Null for the person: they see their own price only. */
  total: number | null
  at: string | null
  agreed: boolean
  /** Whose time it is: only a founder who picked it can have booked it on the person's calendar. */
  picked: Side | null
  screen: CallScreen
  can: CallCan
  changes: string | null
}

/** What a page calls someone. */
export const firstName = (p: { name: string; handle: string }): string => p.name.trim().split(/\s+/)[0] || p.handle

export function callView(v: BookingView, side: Side, now: Date): CallView {
  const b = v.booking
  const them = side === 'creator' ? v.founder : v.creator
  const name = { creator: firstName(v.creator), founder: firstName(v.founder) }
  return {
    code: b.code,
    side,
    them: { handle: them.handle, name: them.name, first: name[other(side)], avatarUrl: them.avatarUrl, bio: side === 'creator' ? v.founder.bio : null },
    topic: b.callTopic ?? null,
    note: b.brief,
    sent: b.createdAt.toISOString(),
    price: b.priceCents,
    total: side === 'founder' ? b.totalCents : null,
    at: iso(b.callAt),
    agreed: b.callAgreed === true,
    // As in call-notices: the founder may cancel until the start only of a time the person picked.
    picked: !b.callAt ? null : b.callOffBy?.getTime() === b.callAt.getTime() ? 'creator' : 'founder',
    screen: callScreen(b, side, now, { confirming: v.confirming, saidFine: v.saidFine, name }),
    can: callCan(b, side, now),
    changes: changesAt(b, now),
  }
}

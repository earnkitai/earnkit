import { CALL_LENGTH_MS, CALL_NOTICE_MS, onSilence, openDecision, ownerDecidesBy, type Side } from '../booking/call-rules'
import { feeCents } from '../booking/rules'
import type { Booking } from '../booking/machine'
import type { CallTopic } from '../formats'
import { money, shortBrief, type Notice, type Person } from './copy'

/**
 * Every notice of a call (v8.0): which ones a booking is due (callNotices), and their words (callNoticeCopy). Pure.
 *
 * A notice follows from the row and the time, not from the event that got it there. The store asks right after each
 * commit and the hourly sweep asks again, so a crash in between loses nothing, and the stamp keeps each to once a person.
 * What silence does to the money comes from call-rules.ts, never from here.
 */

export const CALL_NOTICE_KINDS = [
  // before paying
  'call_requested', 'call_answer_soon', 'call_countered', 'call_price_soon', 'call_price_taken', 'call_accepted', 'call_pay_soon', 'call_declined', 'call_expired', 'call_lapsed',
  'call_withdrawn', 'call_price_refused',
  // paid: the time
  'call_paid', 'call_pick_time', 'call_time_set', 'call_time_offered', 'call_time_agreed',
  // cancels, claims and reports
  'call_off_by_founder', 'call_off_by_person', 'call_claim', 'call_how_was_it', 'call_report', 'call_answered', 'call_review',
  // the money moved
  'call_paid_out', 'call_refunded',
] as const
export type CallNoticeKind = (typeof CALL_NOTICE_KINDS)[number]

/** Sent while money waits: not knowing one of these can decide where it goes, so the owner hears when it can't be emailed. */
export const CALL_MONEY_KINDS: readonly CallNoticeKind[] = [
  'call_paid', 'call_pick_time', 'call_time_set', 'call_time_offered', 'call_time_agreed', 'call_off_by_founder', 'call_off_by_person', 'call_claim', 'call_how_was_it',
  'call_report', 'call_answered', 'call_review',
]

const UNPAID_DEADLINES: readonly CallNoticeKind[] = ['call_requested', 'call_answer_soon', 'call_countered', 'call_price_soon', 'call_accepted', 'call_pay_soon']
/**
 * Whether the owner should hear that a notice of this kind never went out, or went out late: it gave a date while money waited,
 * or the date before paying passed in silence. Someone who answered in time knew without the email.
 */
export const missedDeadline = (kind: CallNoticeKind, state: Booking['state']): boolean =>
  UNPAID_DEADLINES.includes(kind) ? state === 'expired' || state === 'lapsed' : kind !== 'call_off_by_person' && CALL_MONEY_KINDS.includes(kind)

/** After the money moved, or with nothing left to decide: the only paid ones with a daily limit. */
const PAID_NEWS: readonly CallNoticeKind[] = ['call_off_by_person', 'call_paid_out', 'call_refunded']
/** The time of the call. The only paid ones that two people can cause again and again, by moving it. */
export const TIME_KINDS: readonly CallNoticeKind[] = ['call_time_set', 'call_time_offered', 'call_time_agreed']
/**
 * Which daily limit a notice's email counts against. free: before paying, when causing one costs nothing. news: paid, nothing
 * left to decide. time: the time changed. Null, no limit: silence can decide money, and a call has each of them once or twice.
 */
export const emailLimit = (kind: CallNoticeKind): 'free' | 'news' | 'time' | null =>
  PAID_NEWS.includes(kind) ? 'news' : TIME_KINDS.includes(kind) ? 'time' : CALL_MONEY_KINDS.includes(kind) ? null : 'free'

/** What a call's notices read from a booking (a Booking fits). */
export type CallBooking = Pick<
  Booking,
  | 'id' | 'code' | 'creatorId' | 'founderId' | 'format' | 'state' | 'brief' | 'priceCents' | 'totalCents' | 'counter' | 'replyBy' | 'dueAt' | 'fundedAt' | 'acceptedAt'
  | 'liveAt' | 'flagBy' | 'declineReason' | 'callTopic' | 'callAt' | 'callOffBy' | 'callAgreed' | 'callReport' | 'callDecision' | 'callOwnerSince'
>

const H = 3600_000
const D = 24 * H
/** The reminder to answer or to pay goes out this long before the request closes. */
const SOON_MS = 12 * H
/** Paid with no time: the founder is reminded this long after paying, and both people this long before the refund. */
export const PICK_REMIND_MS = 3 * D
export const PICK_LAST_MS = 2 * D

/** A refund or payout that is decided and due follows within seconds, in its own notice. "On its way" is said only when it hasn't. */
const ON_ITS_WAY_MS = 5 * 60_000

const other = (s: Side): Side => (s === 'creator' ? 'founder' : 'creator')

export type Due = { kind: CallNoticeKind; to: Side; stamp: string }

/**
 * Every notice this booking should have had by `now` and can still act on, or (closed) how it ended. tried: the money was
 * just tried and has not moved, so "on its way" is due now rather than in a few minutes.
 */
export function callNotices(b: CallBooking, now: Date, tried = false): Due[] {
  if (b.format !== 'call') return []
  const out: Due[] = []
  const add = (kind: CallNoticeKind, to: Side | 'both', stamp: Date | string = '') => {
    const s = typeof stamp === 'string' ? stamp : stamp.toISOString()
    for (const side of to === 'both' ? (['creator', 'founder'] as const) : [to]) out.push({ kind, to: side, stamp: s })
  }
  const ahead = (t: Date | string | null | undefined): number => (t ? new Date(t).getTime() - now.getTime() : -1)
  const soon = (kind: CallNoticeKind, to: Side) => {
    if (ahead(b.replyBy) > 0 && ahead(b.replyBy) <= SOON_MS) add(kind, to, b.replyBy!)
  }
  const d = openDecision(b)
  const r = b.callReport

  switch (b.state) {
    case 'requested':
      add('call_requested', 'creator')
      soon('call_answer_soon', 'creator')
      break
    case 'countered':
      add('call_countered', 'founder')
      soon('call_price_soon', 'founder')
      break
    case 'accepted':
      // The founder's own yes to another price is news only to the person.
      if (b.counter?.answer === 'taken') add('call_price_taken', 'creator')
      else add('call_accepted', 'founder')
      soon('call_pay_soon', 'founder')
      break
    case 'declined':
      add('call_declined', 'founder')
      break
    case 'expired':
      add('call_expired', 'founder')
      break
    case 'lapsed':
      add('call_lapsed', 'both')
      break
    case 'cancelled':
      add(b.counter?.answer === 'refused' ? 'call_price_refused' : 'call_withdrawn', 'creator')
      break
    case 'released':
      add('call_paid_out', 'both')
      break
    case 'refunded':
    case 'missed':
      add('call_refunded', 'both')
      break
    case 'funded':
    case 'live':
    case 'flagged':
      if (d) {
        const waiting = tried || -ahead(d.at) >= ON_ITS_WAY_MS
        if (d.why === 'answer_report' && r?.answeredAt && waiting) add('call_answered', r.by, r.answeredAt)
        if (d.why !== 'call_off') break
        if (d.by === 'creator') {
          if (waiting) add('call_off_by_person', 'founder', d.at)
        }
        else if (ahead(d.dueAt) > 0) add('call_off_by_founder', 'both', d.at)
        break
      }
      if (b.state === 'funded') {
        const left = ahead(b.dueAt)
        if (left <= 0) break
        add('call_paid', 'both')
        if (left <= PICK_LAST_MS) add('call_pick_time', 'both', 'last')
        else if (b.fundedAt && -ahead(b.fundedAt) >= PICK_REMIND_MS) add('call_pick_time', 'founder', 'first')
      } else if (b.state === 'live' && b.callAt) {
        const stamp = `${b.liveAt?.toISOString()}:${b.callAt.toISOString()}`
        if (ahead(b.callAt) > 0) {
          if (!b.callAgreed) add('call_time_offered', 'founder', stamp)
          // The founder may cancel until the start only of a time the person picked, so this one was agreed to.
          else if (b.callOffBy?.getTime() === b.callAt.getTime()) add('call_time_agreed', 'creator', stamp)
          else add('call_time_set', 'creator', stamp)
        } else if (-ahead(b.callAt) >= CALL_LENGTH_MS && ahead(b.flagBy) > 0) add('call_how_was_it', 'both', b.callAt)
      } else if (b.state === 'flagged') {
        if (r?.answerBy && r.answer === null && ahead(r.answerBy) > 0) add(r.reason === 'had_call' ? 'call_claim' : 'call_report', other(r.by), r.at)
        else if (ahead(ownerDecidesBy(b)) > 0) {
          // It is EarnKit's to decide: both hear until when, and what happens if we don't.
          if (r?.answer && r.answeredAt) add('call_answered', r.by, r.answeredAt)
          add('call_review', r?.answer ? other(r.by) : 'both', b.callOwnerSince!)
        }
      }
  }
  return out
}

const DAY: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }
/** "Tue, Jan 5, 14:05 UTC". Seconds are dropped, so a deadline is never shown later than it is. */
export const exact = (d: Date): string => `${d.toLocaleDateString('en-US', DAY)}, ${d.toISOString().slice(11, 16)} UTC`

/**
 * What someone typed, so mail apps don't turn an address in it into a link: an invisible character (ZWNJ) after "https:" and
 * before the dot of anything like "name.tld". It reads the same, and prices, times and full stops are left alone.
 */
export const unlink = (s: string): string => s.replace(/([a-z][a-z0-9+.-]*:)(?=\/\/)/gi, '$1\u200C').replace(/(?<=[\p{L}\p{N}_-])(?=[.\u3002\uFF0E\uFF61][\p{L}]{2})/gu, '\u200C')

const TOPIC: Record<CallTopic, string> = { pitch: 'A pitch', feedback: 'Feedback', advice: 'Advice', hiring: 'Hiring', partnerships: 'Partnerships' }

export type CallContext = {
  booking: CallBooking
  founder: Person
  creator: Person
  /** A time was entered before this one. */
  moved?: boolean
}

/** Why the money went where it went, as `you` reads it. Also on the booking page. */
export function outcome(b: CallBooking, you: Side, name: Record<Side, string>): string {
  const d = b.callDecision
  const r = b.callReport
  const who = (s: Side) => (s === you ? 'You' : name[s])
  if (!d) return ''
  if (d.to === 'missed') return 'No time was picked, so the call closed.'
  if (d.by === 'owner') return 'EarnKit looked at what both of you told us.'
  if (d.why === 'call_off') return `${who(d.by as Side)} called it off.`
  if (d.why === 'confirm') return `${who('founder')} said it went fine.`
  if (d.why === 'answer_report' && r) {
    if (r.reason === 'had_call') return `${who('founder')} confirmed you already had the call.`
    return `${who(other(r.by))} confirmed the call didn't happen.`
  }
  if (b.callOwnerSince) return "EarnKit couldn't settle this within 7 days, so the full amount goes back."
  if (r?.reason === 'no_show') return `${who(r.by)} told us the call didn't happen, and we didn't hear ${other(r.by) === you ? 'from you' : `from ${name[other(r.by)]}`} within 24 hours.`
  return ''
}

/** Why EarnKit is deciding, as `you` reads it. Also on the booking page. */
export function reviewWhy(b: Pick<CallBooking, 'callReport'>, you: Side, name: Record<Side, string>): string {
  const r = b.callReport
  const them = name[other(you)]
  if (r?.answer) return `You and ${them} remember it differently.`
  if (r?.reason === 'other') return `${r.by === you ? 'You' : them} told us something went wrong.`
  if (r) return "We didn't get an answer in time."
  return you === 'founder' ? "You hadn't confirmed the time, so we'd like to check first." : `${name.founder} hadn't confirmed the time, so we'd like to check first.`
}

/** The words of one notice, for the person it goes to. The subject names people by handle: a display name can say anything. */
export function callNoticeCopy(kind: CallNoticeKind, c: CallContext, to: Side): Notice {
  const named = (name: (p: Person) => string) => words(kind, { ...c, founder: { ...c.founder, name: name(c.founder) }, creator: { ...c.creator, name: name(c.creator) } }, to)
  return { ...named((p) => unlink(p.name)), subject: named((p) => `@${p.handle}`).subject }
}

function words(kind: CallNoticeKind, c: CallContext, to: Side): Notice {
  const b = c.booking
  const F = c.founder.name
  const C = c.creator.name
  const them = to === 'creator' ? F : C
  const P = money(b.priceCents)
  const T = money(b.totalCents)
  const at = (d: Date | string | null | undefined) => (d ? exact(new Date(d)) : '')
  const reply = at(b.replyBy)
  const due = at(b.dueAt)
  const call = at(b.callAt)
  const pays = at(b.flagBy)
  const decides = at(ownerDecidesBy(b))
  const r = b.callReport
  const d = b.callDecision
  const CP = b.counter?.priceCents ?? b.priceCents
  const CT = money(CP + feeCents(CP, false, 'call'))
  const mine = to === 'creator' ? P : T

  const make = (headline: string, note: string, o: { subject?: string; amount?: string; money?: string; paid?: boolean; theirs?: [string, string | null | undefined] } = {}): Notice => {
    const p = to === 'creator' ? c.founder : c.creator
    const details: [string, string][] = [['With', p.name.startsWith('@') ? p.name : `${p.name} (@${p.handle})`]]
    if (b.callAt) details.push(['Time', call])
    if (b.callTopic) details.push(['About', TOPIC[b.callTopic]])
    details.push([to === 'creator' ? 'Their note' : 'Your note', unlink(shortBrief(b.brief))])
    if (o.theirs?.[1]) details.push([o.theirs[0], unlink(shortBrief(o.theirs[1]))])
    return {
      kind, to, headline, note, details,
      subject: o.subject ?? headline,
      amount: o.amount ?? mine,
      money: o.money ?? `${mine} for 15 minutes`,
      paid: o.paid === true,
      path: `/b/${b.code}`,
      cta: 'Open booking',
    }
  }
  const nothing = 'Nothing was charged.'
  const said: [string, string | null | undefined] = ['They said', r && r.by !== to ? r.note : r?.answerNote]
  const looks = 'EarnKit looks at it and decides.'
  const undecided = `If we haven't by then, the full amount goes back to ${to === 'founder' ? 'you' : F}.`

  switch (kind) {
    case 'call_requested':
      return make(`${F} would like a call with you`, `Yes, no and another price are all fine. The request is open until ${reply}.`, { subject: `${P} for a call with ${F}` })
    case 'call_answer_soon':
      return make(`${F} is hoping to hear from you`, `The request is open until ${reply}. Yes, no and another price are all fine.`, { subject: `${P} for a call with ${F}: open until ${reply}` })
    case 'call_countered':
      return make(`${C} suggests ${money(CP)} for the call`, `That's ${CT} with our fee. The offer is open until ${reply}. Nothing is charged until you pay.`, { amount: CT, money: `${CT} for 15 minutes`, theirs: ['They said', b.counter?.note] })
    case 'call_price_soon':
      return make(`${C}'s price is waiting for you`, `${CT} with our fee, open until ${reply}. Nothing is charged until you pay.`, { subject: `${C}'s price is open until ${reply}`, amount: CT, money: `${CT} for 15 minutes`, theirs: ['They said', b.counter?.note] })
    case 'call_price_taken':
      return make(`${F} said yes to ${P}`, `${F} can pay until ${reply}. We'll tell you when it's paid.`, { subject: `${F} said yes to ${P} for a call` })
    case 'call_accepted':
      return make(`${C} said yes to your call`, `You can pay until ${reply}. After that you pick a time that suits you both.`, { subject: `${C} said yes. ${T} books the call.`, money: `${T} to pay` })
    case 'call_pay_soon':
      return make(b.counter?.answer === 'taken' ? `There's still time to pay for your call with ${C}` : `${C} said yes, and there's still time to pay`, `You can pay until ${reply}. After that the request closes.`, { subject: `Your call with ${C}: pay by ${reply}`, money: `${T} to pay` })
    case 'call_declined':
      return make(`${C} can't take this call`, nothing, { theirs: ['They said', b.declineReason] })
    case 'call_expired':
      return make(`${C} didn't get to your request in time`, `${nothing} You're welcome to ask again.`)
    case 'call_lapsed': {
      const unpaid = b.acceptedAt !== null
      if (to === 'founder') return make(unpaid ? `The time to pay for your call with ${C} ran out` : `The time to answer ${C}'s price ran out`, `${nothing} You're welcome to ask again.`, unpaid ? {} : { amount: CT, money: `${CT} for 15 minutes` })
      return make(`The call with ${F} isn't going ahead`, `${unpaid ? "It wasn't paid for in time." : `${F} didn't answer your price in time.`} There's nothing for you to do.`, unpaid ? {} : { amount: money(CP), money: `${money(CP)} for 15 minutes` })
    }
    case 'call_withdrawn':
      return make(`${F} took back the request`, "There's nothing for you to do.")
    case 'call_price_refused':
      return make(`${F} passed on your price`, "The request is closed. There's nothing for you to do.", { amount: money(CP), money: `${money(CP)} for 15 minutes` })

    case 'call_paid':
      if (to === 'founder')
        return make(`Your call with ${C} is paid. Next, a time.`, `${C}'s calendar is on the booking page. Once you've booked a time there, enter it on the booking page by ${due}. With no time by then, your ${T} comes back.`, { subject: `Paid. Pick a time with ${C}.`, money: `${T} paid` })
      return make(`${F} paid for a call with you`, `${F} picks a time from your calendar, and you can enter it on the booking page too. With no time by ${due}, ${F} gets the money back.`, { subject: `${F} paid ${P} for a call with you` })
    case 'call_pick_time':
      if (to === 'founder') return make(`Your call with ${C} has no time yet`, `${C}'s calendar is on the booking page. Enter your time there by ${due}. With no time by then, your ${T} comes back.`, { subject: `Your call with ${C}: pick a time by ${due}` })
      return make(`Your call with ${F} has no time yet`, `With no time by ${due}, ${F} gets the money back. If you two agreed on one, you can enter it on the booking page. If you already had the call, you can tell us there.`, { subject: `Your call with ${F}: no time yet, open until ${due}` })
    case 'call_time_set':
      return make(`${F} ${c.moved ? 'moved your call to' : 'booked your call for'} ${call}`, `Please check that it matches your calendar. You can change it or call it off on the booking page until it starts. Your ${P} comes after ${pays}, unless one of you tells us something went wrong.`)
    case 'call_time_offered':
      return make(`${C} ${c.moved ? 'moved your call to' : 'suggests'} ${call}`, `If it suits you, "That works" on the booking page confirms it. You can pick another time until ${at(new Date(b.callAt!.getTime() - CALL_NOTICE_MS))}, or call it off until it starts.`)
    case 'call_time_agreed':
      return make(`${call} works for ${F}`, `Your ${P} comes after ${pays}, unless one of you tells us something went wrong.`)

    case 'call_off_by_founder':
      if (to === 'founder') return make(`Your call with ${C} is off. Please don't join.`, `Your ${T} comes back after ${at(d?.dueAt)}, unless ${C} tells us before then that you already had the call.`, { money: `${T} comes back` })
      return make(`${F} called off your call. Please don't join.`, `${F} gets the money back after ${at(d?.dueAt)}. If you already had the call, you can tell us on the booking page until then.`)
    case 'call_off_by_person':
      return make(`${C} had to call it off. Please don't join.`, `All ${T} is on its way back to you.`, { money: `${T} comes back` })
    case 'call_claim':
      return make(`${C} says you already had the call`, `Is that right? You can answer until ${at(r?.answerBy)}. If you say yes, ${C} is paid. If you say no, or we don't hear from you by then, ${looks}`, { theirs: said })
    case 'call_how_was_it':
      if (to === 'founder')
        return make(`How was your call with ${C}?`, b.callAgreed ? `If it went fine, there's nothing you need to do: ${C} is paid after ${pays}. If something went wrong, you can tell us on the booking page until then.` : `You can tell us on the booking page until ${pays}. If we don't hear from you by then, ${looks}`)
      return make(`How was your call with ${F}?`, `${b.callAgreed ? `Your ${P} comes after ${pays}.` : `${F} hasn't confirmed the time, so if we don't hear from them by ${pays}, EarnKit will look at it and decide.`} If something went wrong, you can tell us on the booking page until then.`)
    case 'call_report': {
      const silent = r ? onSilence(b, r) : null
      // Agreeing sends the money the reporter's way; silence only sometimes does.
      const agreed = r?.by === 'founder' ? `${F} gets the money back.` : `${P} goes to ${C}.`
      const then = silent ? `If that's right, or we don't hear from you by then, ${agreed}` : `If that's right, ${agreed} If we don't hear from you by then, ${looks}`
      return make(`${them} says the call didn't happen`, `They told us you weren't there. You can tell us your side until ${at(r?.answerBy)}. ${then}`, { subject: `What happened with your call with ${them}?`, theirs: said })
    }
    case 'call_answered': {
      const yes = r?.answer === 'agree'
      const paidNext = r?.reason === 'had_call' || r?.by === 'creator'
      if (yes) return make(r?.reason === 'had_call' ? `${them} confirmed you had the call` : `${them} confirmed the call didn't happen`, paidNext ? `Your ${P} is on its way.` : `Your ${T} is on its way back.`, { theirs: said })
      return make(`${them} remembers it differently`, `EarnKit will look at what both of you told us and decide by ${decides}. ${undecided} You can add a note on the booking page.`, { theirs: said })
    }
    case 'call_review': {
      const why = reviewWhy(b, to, { creator: C, founder: F })
      const fine = to === 'founder' && r?.by !== 'founder' && !r?.answer ? ` If the call went fine, you can say so there and ${C} is paid.` : ''
      return make(`EarnKit is looking at your call with ${them}`, `${why} We decide by ${decides}. ${undecided} You can add a note on the booking page.${fine}`, { theirs: said })
    }

    case 'call_paid_out': {
      const why = outcome(b, to, { creator: C, founder: F })
      if (to === 'creator') return make(`${F} paid you`, `${why ? `${why} ` : ''}It's in your payout wallet, as USDC on Base.`, { subject: `${P} from ${F} is yours`, money: `${P} is yours`, paid: true })
      return make(`${C} has been paid for your call`, why || 'Thank you for booking on EarnKit.', { amount: P, money: `${P} paid` })
    }
    case 'call_refunded': {
      const why = outcome(b, to, { creator: C, founder: F })
      if (to === 'founder' && d?.why === 'call_off' && d.by === 'creator')
        return make(`${C} had to call it off. Your ${T} is back.`, `${b.callAt ? "Please don't join. " : ''}The money is in your wallet as USDC.`, { subject: `${C} called it off. ${T} is back with you.`, money: `${T} is back with you` })
      if (to === 'founder') return make(`Your ${T} is back`, `${why ? `${why} ` : ''}It's in your wallet as USDC.`, { subject: `${T} for your call with ${C} is back with you`, money: `${T} is back with you` })
      return make(`${F} got the money back`, why || "There's nothing for you to do.", { money: `${P} went back` })
    }
  }
}

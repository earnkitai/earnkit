import type { Side } from '../booking/call-rules'
import type { CallScreen } from './view'

/**
 * Every sentence that says what happens to the money or a deadline, in one place. Pure, and safe in the browser.
 * The screens, /home, /bookings and the emails (lib/notify/call-copy.ts) all take them from here. says.test.ts plays each
 * one out on the state machine: change a rule or a word and the two must still agree.
 * A time is { at }, so a page can write it in the reader's own zone, and an email in UTC.
 */
export type Line = (string | { at: string })[]

const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0 })}`
const DECIDES = 'EarnKit looks at it and decides.'
type Report = Pick<Extract<CallScreen, { is: 'waiting' | 'answer' }>, 'about' | 'until' | 'silence'>

/** Under the pay button. The report's deadline is a day after the call ends, so "within a day" always holds. */
export const payPromise = (first: string, total: number) => ({
  main: `If ${first} doesn't show up, tell us within a day and you get all ${usd(total)} back.`,
  small: "If you two remember it differently, or it isn't clear, EarnKit decides.",
})

/** Beside the box, while the founder's chosen time is less than CallCan.time.close away. */
export const closeTime = (first: string): string =>
  `This is less than 24 hours away, so you won't be able to call it off. If ${first} doesn't show up and doesn't answer us, ${DECIDES}`

/** Paid, with no time yet. */
export const noTime = (side: Side, first: string, total: number | null, by: string): Line =>
  side === 'founder' ? ['With no time by ', { at: by }, `, all ${usd(total!)} comes back to you.`] : ['With no time by ', { at: by }, `, ${first} gets the money back.`]

/** For the person, before an agreed call. */
export const beforeLine = (price: number, pays: string): Line => [`Your ${usd(price)} comes after `, { at: pays }, ', unless one of you calls it off or tells us something went wrong.']

/** The founder called it off, and the person can still say the call happened. */
export const offLine = (side: Side, first: string, total: number | null, refunds: string): Line =>
  side === 'founder'
    ? [`All ${usd(total!)} comes back to you after `, { at: refunds }, `, unless ${first} tells us before then that you already had the call.`]
    : [`${first} gets the money back after `, { at: refunds }, '.']

/** It is EarnKit's to decide. */
export const reviewLine = (side: Side, first: string, total: number | null, by: string): Line => [
  'We decide by ', { at: by }, `. If we haven't by then, ${side === 'founder' ? `all ${usd(total!)} comes back to you` : `${first} gets the money back`}.`,
]

/** A time from the person that the founder has not said yes to. */
export const notAgreed = (side: Side, first: string): string =>
  side === 'founder'
    ? `If you don't confirm it and we don't hear from you after the call, ${DECIDES}`
    : `We asked ${first} if this time works. If ${first} doesn't confirm it and we don't hear from them after the call, ${DECIDES}`

/** For whoever told us, until the other side answers. */
export function waitingLine(s: Report, side: Side, first: string, money: { price: number; total: number | null }): Line {
  if (s.about === 'had_call') return [`If ${first} says yes, your ${usd(money.price)} is on its way. If ${first} says no, or we don't hear back by `, { at: s.until }, `, ${DECIDES}`]
  const mine = side === 'founder' ? `all ${usd(money.total!)} comes back to you` : `your ${usd(money.price)} is on its way`
  return s.silence
    ? [`We've asked ${first} what happened. If ${first} agrees, or we don't hear back by `, { at: s.until }, `, ${mine}. If ${first} remembers it differently, ${DECIDES}`]
    : [`We've asked ${first} what happened. If ${first} agrees, ${mine}. If ${first} remembers it differently, or we don't hear back by `, { at: s.until }, `, ${DECIDES}`]
}

const goes = (side: Side, first: string) => (side === 'founder' ? `${first} is paid` : `${first} gets the money back`)

/** For whoever has it to answer, under the two buttons. */
export function answerLine(s: Report, side: Side, first: string): Line {
  const had = s.about === 'had_call'
  const yes = `${had ? 'With a yes' : "If that's right"}, ${goes(side, first)} now.`
  if (s.silence) return [`${yes} The same if we don't hear from you by `, { at: s.until }, `. If you remember it differently, ${DECIDES}`]
  return [`${yes} ${had ? 'With a no' : 'If you remember it differently'}, or if we don't hear from you by `, { at: s.until }, `, ${DECIDES}`]
}

/** What a founder's silence after the call does. */
export const quietLine = (first: string, agreed: boolean, pays: string): Line =>
  agreed ? [`If we don't hear from you, ${first} is paid after `, { at: pays }, '.'] : ["If we don't hear from you by ", { at: pays }, `, ${DECIDES}`]

/** From the start of the call. fine: "It went fine" is on the screen. */
export function afterLine(side: Side, first: string, agreed: boolean, pays: string): Line {
  if (side === 'founder') return [`"It went fine" pays ${first} now. `, ...quietLine(first, agreed, pays)]
  return agreed
    ? ["You're paid after ", { at: pays }, ', unless one of you tells us something went wrong.']
    : [`${first} hasn't confirmed the time, so if we don't hear from them by `, { at: pays }, `, ${DECIDES}`]
}

/** For a founder whose money went to the person without their own "it went fine". */
export const paidSplit = (first: string, price: number, total: number): string => `${usd(price)} went to ${first}, and ${usd(total - price)} was our fee.`

/** How a paid call ended. why: outcome() (lib/notify/call-copy.ts). Null: it simply went fine, and nothing needs saying. */
export function decidedLine(s: Extract<CallScreen, { is: 'ended' }>, side: Side, first: string, money: { price: number; total: number | null }): string | null {
  if (!s.why || (s.how !== 'paid' && s.how !== 'back') || s.happy) return null
  if (s.how === 'back') return s.why
  return side === 'founder' ? `${s.why} ${paidSplit(first, money.price, money.total!)}` : s.why
}

export type Turn = { side: Side; first: string; price: number; total: number | null; at: string | null; agreed: boolean; screen: CallScreen }

/** The price a list shows beside a call, in cents: the one on offer while a new price is open. Each side reads their own: with our fee, or without. */
export const priceNow = (t: Turn): number => (t.screen.is === 'suggested' ? (t.screen.total ?? t.screen.price) : (t.total ?? t.price))

/** When someone's own turn runs out, for sorting. Null: not a turn with an end. */
export function turnEnds(s: CallScreen, at: string | null): string | null {
  switch (s.is) {
    case 'booked':
      return at
    case 'after':
      return s.pays
    case 'off':
      return s.refunds
    case 'asked':
    case 'request':
    case 'suggested':
    case 'pay':
    case 'said_yes':
    case 'pick':
    case 'waiting':
    case 'answer':
    case 'review':
      return s.until
    default:
      return null
  }
}

/** A call that waits on this person, on /home and /bookings: what it is, then by when and what happens after. */
export function turnLine(t: Turn): { what: string; line: Line } | null {
  const { screen: s, side, first } = t
  const by = (iso: string | null, lead: string, then: string): Line => (iso ? [lead, { at: iso }, then] : [])
  const closes = '. After that the request closes.'
  switch (s.is) {
    case 'request':
      return { what: `${first} would like a call with you`, line: by(s.until, 'Answer by ', closes) }
    case 'suggested':
      return { what: `${first} suggests ${usd(s.price)}`, line: by(s.until, 'Answer by ', closes) }
    case 'pay':
      return { what: s.taken ? `Your call with ${first}` : `${first} said yes`, line: by(s.until, 'Pay by ', closes) }
    case 'pick':
      return { what: `Your call with ${first} is paid`, line: by(s.until, 'Pick a time by ', `, or all ${usd(t.total ?? 0)} comes back to you.`) }
    case 'booked':
      return { what: `${first} suggests a time`, line: by(t.at, '', `. ${notAgreed('founder', first)}`) }
    case 'after':
      return { what: `How was the call with ${first}?`, line: !s.pays ? [] : side === 'founder' ? quietLine(first, t.agreed, s.pays) : afterLine(side, first, t.agreed, s.pays) }
    case 'answer':
      return {
        what: s.about === 'had_call' ? `${first} says you already had the call` : `${first} says the call didn't happen`,
        line: by(s.until, 'Answer by ', s.silence ? `, or ${goes(side, first)}.` : `. After that, ${DECIDES}`),
      }
    default:
      return null
  }
}

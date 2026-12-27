import type { Side } from '../booking/call-rules'
import type { CallScreen } from './view'

/**
 * Every sentence that says what happens to the money or a deadline, in one place. Pure, and safe in the browser.
 * says.test.ts plays each one out on the state machine: change a rule or a word and the two must still agree.
 * A time is { at }, so the page can write it in the reader's own zone.
 */
export type Line = (string | { at: string })[]

const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0 })}`
const DECIDES = 'EarnKit looks at it and decides.'
type Report = Extract<CallScreen, { is: 'waiting' | 'answer' }>

/** Under the pay button. The report's deadline is a day after the call ends, so "within a day" always holds. */
export const payPromise = (first: string, total: number) => ({
  main: `If ${first} doesn't show up, tell us within a day and you get all ${usd(total)} back.`,
  small: "If you two remember it differently, or it isn't clear, EarnKit decides.",
})

/** Beside the box, while the founder's chosen time is less than CallCan.time.close away. */
export const closeTime = (first: string): string =>
  `This is less than 24 hours away, so you won't be able to call it off. If ${first} doesn't show up and doesn't answer us, ${DECIDES}`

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
  const yes = `${s.about === 'had_call' ? 'With a yes' : "If that's right"}, ${goes(side, first)} now.`
  return s.silence ? [`${yes} The same if we don't hear from you by `, { at: s.until }, '.'] : [`${yes} If we don't hear from you by `, { at: s.until }, `, ${DECIDES}`]
}

/** From the start of the call. fine: "It went fine" is on the screen. */
export function afterLine(side: Side, first: string, agreed: boolean, pays: string): Line {
  if (side === 'founder')
    return agreed
      ? [`"It went fine" pays ${first} now. If we don't hear from you, ${first} is paid after `, { at: pays }, '.']
      : [`"It went fine" pays ${first} now. If we don't hear from you by `, { at: pays }, `, ${DECIDES}`]
  return agreed
    ? ["You're paid after ", { at: pays }, ', unless one of you tells us something went wrong.']
    : [`${first} hasn't confirmed the time, so if we don't hear from them by `, { at: pays }, `, ${DECIDES}`]
}

/** How a paid call ended. why: outcome() (lib/notify/call-copy.ts). Null: it simply went fine, and nothing needs saying. */
export function decidedLine(s: Extract<CallScreen, { is: 'ended' }>, side: Side, first: string, money: { price: number; total: number | null }): string | null {
  if (!s.why || (s.how !== 'paid' && s.how !== 'back') || s.happy) return null
  if (s.how === 'back') return s.why
  return side === 'founder' ? `${s.why} ${usd(money.price)} went to ${first}, and ${usd(money.total! - money.price)} was our fee.` : s.why
}

export type Turn = { side: Side; first: string; price: number; total: number | null; at: string | null; agreed: boolean; screen: CallScreen }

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
      return { what: `How was the call with ${first}?`, line: s.pays ? afterLine(side, first, t.agreed, s.pays).map((p, i) => (i === 0 && typeof p === 'string' ? p.replace(/^"It went fine".*? now\. /, '') : p)) : [] }
    case 'answer':
      return {
        what: s.about === 'had_call' ? `${first} says you already had the call` : `${first} says the call didn't happen`,
        line: by(s.until, 'Answer by ', s.silence ? `, or ${goes(side, first)}.` : `. After that, ${DECIDES}`),
      }
    default:
      return null
  }
}

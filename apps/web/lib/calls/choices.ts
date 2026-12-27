import { CALL_NOT_FOR, CALL_ROLES, CALL_TOPICS, presetNotFor, type CallNotFor, type CallRole, type CallTopic } from '../formats'
import type { CallProfileInput } from './profile'

/**
 * The words of a call profile, and the picks someone makes on /calls/start before they are saved. Pure and safe in the
 * browser: what may be saved is decided by profile.ts alone.
 */

export const ROLE_LABEL: Record<CallRole, string> = {
  founder: 'Founder', operator: 'Operator', investor: 'Investor', engineer: 'Engineer', designer: 'Designer', marketer: 'Marketer', creator: 'Creator',
}
export const TOPIC_LABEL: Record<CallTopic, string> = {
  pitch: 'Pitch me your product', feedback: 'Get feedback', advice: 'Ask for advice', hiring: 'Hiring', partnerships: 'Partnerships',
}
/** The line under each topic on their page, in their voice. */
export const TOPIC_LINE: Record<CallTopic, string> = {
  pitch: "Show me what you've built. I'll tell you if I'd use it.",
  feedback: "Bring your site, deck or demo. I'll be honest.",
  advice: 'Bring one hard question.',
  hiring: 'Talk about a role, on your team or mine.',
  partnerships: 'Ways we could work together.',
}
export const NOT_FOR_LABEL: Record<CallNotFor, string> = {
  fundraising: 'Fundraising', jobs: 'Job requests', agency: 'Agency services', tokens: 'Token launches', intros: 'Asking for intros',
}

/** The price pills, in dollars, before Other. None is ever picked for them. */
export const PRICE_PICKS = [50, 100, 200, 350, 500] as const

/** Where "Ask for a call" goes (Task 5 builds it). /@handle/ask is served by app/u/[handle]/ask. */
export const askPath = (handle: string): string => `/@${handle}/ask`

/** Picks so far. price is as typed; other: the price field is open. notFor is null until they touch it. */
export type Picks = { roles: CallRole[]; for: CallTopic[]; notFor: CallNotFor[] | null; price: string; other: boolean }
export const NO_PICKS: Picks = { roles: [], for: [], notFor: null, price: '', other: false }

/** Turns one on or off. Over max, the one picked first makes room. */
export function toggle<T>(on: readonly T[], v: T, max = Infinity): T[] {
  if (on.includes(v)) return on.filter((x) => x !== v)
  const next = [...on, v]
  return next.length > max ? next.slice(next.length - max) : next
}

/** What Not for shows: theirs once touched, else what their roles start it with. */
export const shownNotFor = (p: Picks): CallNotFor[] => p.notFor ?? presetNotFor(p.roles)

/** A typed price as digits, short enough for the highest price. */
export const priceDigits = (s: string): string => s.replace(/\D/g, '').slice(0, 6)

/** The furthest of the four steps these picks allow. */
export const lastStep = (p: Picks): 1 | 2 | 4 => (p.roles.length === 0 ? 1 : p.for.length === 0 ? 2 : 4)

/** The picks as goLiveWithCalls and editCalls take them; no price is NaN, which they refuse. */
export const toProfile = (p: Picks): CallProfileInput => ({ roles: p.roles, for: p.for, notFor: shownNotFor(p), price: p.price === '' ? NaN : Number(p.price) })

/** Picks kept in the browser, read back: anything unknown is dropped. */
export function readPicks(raw: string | null): Picks {
  try {
    const v = JSON.parse(raw ?? '') as Record<string, unknown>
    const known = <T extends string>(all: readonly T[], x: unknown): T[] => (Array.isArray(x) ? [...new Set(x)].filter((y): y is T => (all as readonly unknown[]).includes(y)) : [])
    const price = typeof v.price === 'string' ? priceDigits(v.price) : ''
    return {
      roles: known(CALL_ROLES, v.roles).slice(0, 2),
      for: known(CALL_TOPICS, v.for),
      notFor: Array.isArray(v.notFor) ? known(CALL_NOT_FOR, v.notFor) : null,
      price,
      other: v.other === true || (price !== '' && !(PRICE_PICKS as readonly number[]).includes(Number(price))),
    }
  } catch {
    return NO_PICKS
  }
}

const NOT_FOR_WORDS: Record<CallNotFor, string> = { fundraising: 'fundraising', jobs: 'job requests', agency: 'agency services', tokens: 'token launches', intros: 'intros' }
/** "Maya doesn't take calls for fundraising or agency services." Null when they take any. */
export function notForLine(first: string, notFor: readonly CallNotFor[]): string | null {
  const w = notFor.map((n) => NOT_FOR_WORDS[n])
  return w.length ? `${first} doesn't take calls for ${w.length > 1 ? `${w.slice(0, -1).join(', ')} or ` : ''}${w[w.length - 1]}.` : null
}

/** Over the other people shown to someone whose request was turned down. */
export const ALSO_TAKE: Record<CallTopic, string> = {
  pitch: 'These people take product pitches:', feedback: 'These people give feedback:', advice: 'These people give advice:',
  hiring: 'These people talk about hiring:', partnerships: 'These people talk about partnerships:',
}

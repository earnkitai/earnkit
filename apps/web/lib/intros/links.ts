import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { authSecret } from '../auth/session'
import { now as clockNow } from '../clock'
import { siteUrl } from '../site'

/**
 * The signed links in our emails, for people who may have no account to sign in with. A link says who it is for, which address
 * it was sent to and what it opens; opening one never decides anything, every answer is a POST.
 *
 * intro: one person, one intro, and their own settings. person: all intros of one person, and
 * their settings. Neither changes the form, the address or the line about what they make (savePerson, ownRowOf in people.ts): people forward
 * links. off: stops emails to this address, and nothing else.
 *
 * typed: a person link for whoever typed the code we mailed, so it also speaks for that person, as an X session does for its own row. Only
 * confirmPerson makes one. It is never mailed, and /intro/open does not take it: it lives in an HttpOnly cookie.
 *
 * waiting is never mailed: it stays in an HttpOnly cookie of the browser that sent the form without an X account, and says
 * which row that browser may type the code for (confirmPerson). It opens nothing.
 *
 * Intro and person links stop working when the person's address changes: whoever reads the old mailbox is out.
 *
 * How long they last: intro, person and typed 30 days, as long as a sign-in. That outlasts every step an email asks for (7 days to
 * answer, 7 to pay, 5 until "did you meet?"), and each new email carries a new link, so an old inbox opens nothing for ever.
 * waiting an hour: twice the life of a code, and a new code brings a new one. off never ends: a "Stop these emails" that stopped working
 * would be worse than one that can still be used.
 */
export type LinkKind = 'intro' | 'person' | 'typed' | 'waiting' | 'off'
/** code: the intro it opens, for an intro link only. address: addressKey of the address it was sent to, or that waits. */
export type Link = { kind: LinkKind; personId: number; code: string | null; address: string }

const DAY_S = 86_400
const LASTS_S: Record<LinkKind, number> = { intro: 30 * DAY_S, person: 30 * DAY_S, typed: 30 * DAY_S, waiting: 3600, off: Infinity }

/** Its own prefix, so nothing signed elsewhere with the same secret is ever a link. */
const mac = (body: string) => createHmac('sha256', authSecret()).update(`kit-intro-link:${body}`).digest('base64url')

/** Opens everything of one person. */
export const isWhole = (l: Link): boolean => l.kind === 'person' || l.kind === 'typed'

/** An address as a hash, the same however it is capitalised: a link in a log, or a table row, then holds no address. */
export const addressKey = (email: string) => createHash('sha256').update(email.toLowerCase()).digest('base64url').slice(0, 22)

type ToSign = { personId: number; email: string } & ({ kind: 'intro'; code: string } | { kind: Exclude<LinkKind, 'intro'> })
/** Safe in a URL as it is. Email and page code get their tokens here, from a row they have already checked. */
export function signLink(link: ToSign, now: Date = clockNow()): string {
  const body = `${link.kind}.${link.personId}.${link.kind === 'intro' ? link.code : ''}.${addressKey(link.email)}.${Math.floor(now.getTime() / 1000)}`
  return `${body}.${mac(body)}`
}

/**
 * Where an email's button goes: /intro/open keeps the token in a cookie and sends them on to a clean address (Task 4). say: which
 * of two buttons it was, so that page can ask "are you sure?" about the right one. Opening it decides nothing.
 */
export const openUrl = (token: string, say?: 'met' | 'not_met') => `${siteUrl()}/intro/open?l=${token}${say ? `&say=${say}` : ''}`
/** "Stop these emails" (app/intro/off): a page with one button, and what a mail program posts to by itself. */
export const offUrl = (token: string) => `${siteUrl()}/intro/off?l=${token}`

/** What a token opens, or null for one that is changed, too old, or not ours. */
export function readLink(token: string | null | undefined, now: Date = clockNow()): Link | null {
  const m = typeof token === 'string' && token.length <= 200 ? /^((intro|person|typed|waiting|off)\.([1-9]\d{0,14})\.([a-z2-7]*)\.([\w-]{22})\.(\d{1,12}))\.([\w-]+)$/.exec(token) : null
  if (!m) return null
  const [, body, kind, personId, code, address, at, sig] = m
  const want = Buffer.from(mac(body))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  const age = now.getTime() / 1000 - Number(at)
  if (age > LASTS_S[kind as LinkKind] || age < -60) return null
  return { kind: kind as LinkKind, personId: Number(personId), code: code || null, address }
}

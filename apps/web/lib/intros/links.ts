import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { authSecret } from '../auth/session'

/**
 * The signed links in our emails, for people who may have no account to sign in with. A link says who it is for and what it
 * opens; opening one never decides anything, every answer is a POST.
 *
 * intro: one person, one intro, and their own settings. person: everything of one person. confirm: this exact address is
 * theirs, for that one row. off: stops emails to one address, and nothing else.
 *
 * How long they last: intro and person 30 days, as long as a sign-in. That outlasts every step an email asks for (7 days to
 * answer, 7 to pay, 5 until "did you meet?"), and each new email carries a new link, so an old inbox opens nothing for ever.
 * confirm 7 days, after which what they sent is deleted. off never ends: a "Stop these emails" that stopped working would be
 * worse than one that can still be used.
 */
export type LinkKind = 'intro' | 'person' | 'confirm' | 'off'
/** code: the intro it opens, for an intro link only. address: addressKey of the address it was sent to, for confirm and off. */
export type Link = { kind: LinkKind; personId: number; code: string | null; address: string | null }

const DAY_S = 86_400
export const CONFIRM_DAYS = 7
const LASTS_S: Record<LinkKind, number> = { intro: 30 * DAY_S, person: 30 * DAY_S, confirm: CONFIRM_DAYS * DAY_S, off: Infinity }

/** Its own prefix, so nothing signed elsewhere with the same secret is ever a link. */
const mac = (body: string) => createHmac('sha256', authSecret()).update(`kit-intro-link:${body}`).digest('base64url')

/** An address as a hash: a link in a log or a table row then holds no address. Exactly as typed; give it lowercase for "the same address". */
export const addressKey = (email: string) => createHash('sha256').update(email).digest('base64url').slice(0, 22)

type ToSign = { kind: 'intro'; personId: number; code: string } | { kind: 'person'; personId: number } | { kind: 'confirm' | 'off'; personId: number; email: string }
/** Safe in a URL as it is. Email and page code get their tokens here, from a row they have already checked. */
export function signLink(link: ToSign, now: number = Date.now()): string {
  // Stopping counts for the address however it is typed.
  const about = link.kind === 'intro' ? link.code : link.kind === 'confirm' ? addressKey(link.email) : link.kind === 'off' ? addressKey(link.email.toLowerCase()) : ''
  const body = `${link.kind}.${link.personId}.${about}.${Math.floor(now / 1000)}`
  return `${body}.${mac(body)}`
}

/** What a token opens, or null for one that is changed, too old, or not ours. */
export function readLink(token: string | null | undefined, now: number = Date.now()): Link | null {
  const m = typeof token === 'string' && token.length <= 200 ? /^((intro|person|confirm|off)\.([1-9]\d{0,14})\.([\w-]*)\.(\d{1,12}))\.([\w-]+)$/.exec(token) : null
  if (!m) return null
  const [, body, kind, personId, about, at, sig] = m
  const want = Buffer.from(mac(body))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  const age = now / 1000 - Number(at)
  if (age > LASTS_S[kind as LinkKind] || age < -60) return null
  return { kind: kind as LinkKind, personId: Number(personId), code: kind === 'intro' ? about : null, address: kind === 'confirm' || kind === 'off' ? about : null }
}

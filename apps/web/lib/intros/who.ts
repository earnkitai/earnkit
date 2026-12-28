import { cookies } from 'next/headers'
import { cookieOptions, getSession } from '../auth/session'
import type { Asker } from './base'
import { readLink, type Link } from './links'

/**
 * Who is asking, from this browser's cookies and nothing else. The link they opened (or got for typing a code) and the row whose
 * code they may type are two HttpOnly cookies: neither token is ever in a page or, but for /intro/open, in an address.
 */
const LINK = 'kit_intro'
const WAITING = 'kit_intro_waiting'

const options = (seconds: number) => ({ ...cookieOptions(), maxAge: seconds })
const MONTH_S = 30 * 86_400

/** For everything but the code. */
export async function asker(): Promise<Asker> {
  const [s, jar] = await Promise.all([getSession(), cookies()])
  const link = readLink(jar.get(LINK)?.value)
  return { xUserId: s?.xUserId ?? null, link: link && opensPages(link) ? link : null }
}
/** For the code alone: the row this browser sent the form for. */
export async function waiter(): Promise<Asker> {
  const [s, jar] = await Promise.all([getSession(), cookies()])
  const link = readLink(jar.get(WAITING)?.value)
  return { xUserId: s?.xUserId ?? null, link: link?.kind === 'waiting' ? link : null }
}
const opensPages = (l: Link) => l.kind === 'intro' || l.kind === 'person'

/** For the bar on every page: whether "Your intros" opens something. Asks no database, so a link that ended since still counts. */
export async function knownHere(): Promise<boolean> {
  const who = await asker()
  return !!(who.xUserId || who.link)
}

/** What /intro/open does with a link: null when it opens no page. A person link of the same person and address already opens more than their intro link, so it stays. */
export async function keepLink(token: string): Promise<Link | null> {
  const link = readLink(token)
  if (!link || !opensPages(link)) return null
  const jar = await cookies()
  const has = readLink(jar.get(LINK)?.value)
  const more = has?.kind === 'person' && link.kind === 'intro' && has.personId === link.personId && has.address === link.address
  if (!more) jar.set(LINK, token, options(MONTH_S))
  return link
}

/** waiting: from savePerson and confirmAgain. Null for an X account, whose session does it. */
export async function keepWaiting(token: string | null): Promise<void> {
  const jar = await cookies()
  if (token) jar.set(WAITING, token, options(3600))
  else jar.delete(WAITING)
}
/** The code was right. signIn: a person link, null for an X account. */
export async function arrived(signIn: string | null): Promise<void> {
  const jar = await cookies()
  if (signIn) jar.set(LINK, signIn, options(MONTH_S))
  jar.delete(WAITING)
}
/** The cookies that signing out takes away. */
export const INTRO_COOKIES = [LINK, WAITING]

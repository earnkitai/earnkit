import { cookies } from 'next/headers'
import type { NextResponse } from 'next/server'
import { cookieOptions, getSession } from '../auth/session'
import type { Asker } from './base'
import { readLink, type Link } from './links'
import { personOfLink, personOfX } from './people'

/**
 * Who is asking, from this browser's cookies and nothing else. The link they opened (or got for typing a code) and the row whose
 * code they may type are two HttpOnly cookies: neither token is ever in a page or, but for /intro/open, in an address.
 */
const LINK = 'kit_intro'
const WAITING = 'kit_intro_waiting'

const options = (seconds: number) => ({ ...cookieOptions(), maxAge: seconds })
const MONTH_S = 30 * 86_400

const opensPages = (l: Link) => l.kind === 'intro' || l.kind === 'person'

async function cookiesHere(): Promise<{ xUserId: string | null; link: Link | null }> {
  const [s, jar] = await Promise.all([getSession(), cookies()])
  const link = readLink(jar.get(LINK)?.value)
  return { xUserId: s?.xUserId ?? null, link: link && opensPages(link) ? link : null }
}

/**
 * For everything but the form and the code. A link they opened decides, also over an X session of somebody else: that one is then left
 * out, so a page is never a mix of two people.
 */
export async function asker(): Promise<Asker> {
  const { xUserId, link } = await cookiesHere()
  const p = link && (await personOfLink(link))
  return p ? { xUserId: p.xUserId === xUserId ? xUserId : null, link } : { xUserId, link: null }
}
/** For the form, which is saved as the signed-in X account and never as a link. */
export async function signedInAs(): Promise<Asker> {
  return { xUserId: (await getSession())?.xUserId ?? null, link: null }
}
/** For the code alone: the row this browser sent the form for, or else that of the X account. */
export async function waiter(): Promise<Asker> {
  const [s, jar] = await Promise.all([getSession(), cookies()])
  const link = readLink(jar.get(WAITING)?.value)
  return link?.kind === 'waiting' ? { xUserId: null, link } : { xUserId: s?.xUserId ?? null, link: null }
}

/** For the bar on every page: whether "Your intros" opens something. Asks no database, so a link that ended since still counts. */
export async function knownHere(): Promise<boolean> {
  const { xUserId, link } = await cookiesHere()
  return !!(xUserId || link)
}

/** Whose name the pages show while a link decides. Their own: whoever holds the link. */
export async function hereByLink(): Promise<string | null> {
  const { link } = await cookiesHere()
  return link ? ((await personOfLink(link))?.name ?? null) : null
}

/** What a link would do here. from: who this browser acts as now, when that is somebody else. Null for a link that opens nothing. */
export async function lookAtLink(token: string): Promise<{ link: Link; name: string; from: string | null } | null> {
  const link = readLink(token)
  const p = link && opensPages(link) ? await personOfLink(link) : null
  if (!p) return null
  const now = await asker()
  const me = (now.link && (await personOfLink(now.link))) ?? (now.xUserId ? await personOfX(now.xUserId) : null)
  return { link: link!, name: p.name, from: me && me.id !== p.id ? me.name : null }
}
/** Where a link leads once it decides. say: which button to put first. */
export const linkPath = (link: Link, say: unknown): string => (link.kind === 'intro' ? `/i/${link.code}${say === 'met' || say === 'not_met' ? `?say=${say}` : ''}` : '/intros')

/** From now on this link decides. A person link of the same person and address already opens more than their intro link, so it stays. */
export async function keepLink(token: string, link: Link): Promise<void> {
  const jar = await cookies()
  const has = readLink(jar.get(LINK)?.value)
  const more = has?.kind === 'person' && link.kind === 'intro' && has.personId === link.personId && has.address === link.address
  if (!more) jar.set(LINK, token, options(MONTH_S))
}
export async function dropLink(): Promise<void> {
  ;(await cookies()).delete(LINK)
}

/** waiting: from savePerson and confirmAgain. Null for an X account, whose session does it. */
export async function keepWaiting(token: string | null): Promise<void> {
  const jar = await cookies()
  if (token) jar.set(WAITING, token, options(3600))
  else jar.delete(WAITING)
}
/** The code was right. signIn: a person link; null for an X account, which is itself again whatever link was opened here. */
export async function arrived(signIn: string | null): Promise<void> {
  const jar = await cookies()
  if (signIn) jar.set(LINK, signIn, options(MONTH_S))
  else jar.delete(LINK)
  jar.delete(WAITING)
}
/**
 * Signing in with X and signing out take both away. The waiting one too: an X account is linked to a row by sending its own form and
 * typing that code, which goes by the session (confirmPerson), so nothing needs the cookie of a form sent without an account.
 */
export function forgetLinks(res: NextResponse): void {
  for (const name of [LINK, WAITING]) res.cookies.set(name, '', options(0))
}
export async function forgetLinksHere(): Promise<void> {
  const jar = await cookies()
  for (const name of [LINK, WAITING]) jar.delete(name)
}

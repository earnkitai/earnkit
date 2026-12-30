import { cookies } from 'next/headers'
import type { NextResponse } from 'next/server'
import { cookieOptions, getSession } from '../auth/session'
import type { Asker } from './base'
import { isWhole, readLink, type Link } from './links'
import { personOfLink, personOfX } from './people'

/**
 * Who is asking, from this browser's cookies and nothing else. The links they opened (or got for typing a code), all of one person and
 * address, and the row whose code they may type are HttpOnly cookies: neither token is ever in a page or, but for /intro/open, in an
 * address. Each intro's link has a cookie of its own, so two opened at once can't push each other out.
 */
const LINK = 'kit_intro'
const WAITING = 'kit_intro_waiting'
const cookieOf = (link: Link) => (link.kind === 'intro' ? `${LINK}_at_${link.code}` : LINK)
/** Of the intros they opened, the newest that are kept: every request carries them. */
const KEPT = 20

const options = (seconds: number) => ({ ...cookieOptions(), maxAge: seconds })
const MONTH_S = 30 * 86_400

type Jar = Awaited<ReturnType<typeof cookies>>
const isOurs = (name: string) => name === LINK || name.startsWith(`${LINK}_at_`)
/** Oldest first, as browsers send them. */
const linksIn = (jar: Jar) => jar.getAll().filter((c) => isOurs(c.name)).flatMap(({ name, value }) => {
  const link = readLink(value)
  return link && opensPages(link) ? [{ name, link }] : []
})
const opensPages = (l: Link) => l.kind === 'intro' || isWhole(l)
const sameReader = (a: Link, b: Link) => a.personId === b.personId && a.address === b.address

/** Whose links these are, and the links. The one that opens everything comes first. */
async function opened(): Promise<{ person: { id: number; name: string; xUserId: string | null }; links: Link[] } | null> {
  const links = linksIn(await cookies()).map((c) => c.link).sort((a, b) => +isWhole(b) - +isWhole(a))
  for (const link of links) {
    const person = await personOfLink(link)
    if (person) return { person, links: links.filter((l) => sameReader(l, link)) }
  }
  return null
}
const xHere = async () => (await getSession())?.xUserId ?? null

/**
 * For everything but the form and the code. A link they opened decides, also over an X session of somebody else: that one is then left
 * out, so a page is never a mix of two people. code: the intro it is about, whose own link then counts.
 */
export async function asker(code?: string): Promise<Asker> {
  const [xUserId, it] = await Promise.all([xHere(), opened()])
  if (!it) return { xUserId, link: null }
  return { xUserId: it.person.xUserId === xUserId ? xUserId : null, link: it.links.find((l) => isWhole(l) || l.code === code) ?? it.links[0] }
}
/** The intros whose own links were opened here, newest first. */
export async function introsOpened(): Promise<string[]> {
  return ((await opened())?.links ?? []).flatMap((l) => l.code ?? []).reverse()
}
/** For the form, which is saved as the signed-in X account and never as a link. */
export async function signedInAs(): Promise<Asker> {
  return { xUserId: await xHere(), link: null }
}
/** For the code alone: the row this browser sent the form for, or else that of the X account. */
export async function waiter(): Promise<Asker> {
  const [s, jar] = await Promise.all([getSession(), cookies()])
  const link = readLink(jar.get(WAITING)?.value)
  return link?.kind === 'waiting' ? { xUserId: null, link } : { xUserId: s?.xUserId ?? null, link: null }
}

/** For the bar on every page: whether "Your intros" opens something. Asks no database, so a link that ended since still counts. */
export async function knownHere(): Promise<boolean> {
  return !!(await xHere()) || linksIn(await cookies()).length > 0
}

/** Whose name the pages show while a link decides. Their own: whoever holds the link. */
export async function hereByLink(): Promise<string | null> {
  return (await opened())?.person.name ?? null
}

/** What a link would do here. from: who this browser acts as now, when that is somebody else. Null for a link that opens nothing. */
export async function lookAtLink(token: string): Promise<{ link: Link; name: string; from: string | null } | null> {
  const link = readLink(token)
  // A typed one is for the cookie alone: as an address it would hand on what only the code proves.
  const p = link && opensPages(link) && link.kind !== 'typed' ? await personOfLink(link) : null
  if (!p) return null
  const [x, now] = await Promise.all([xHere(), opened()])
  const me = now?.person ?? (x ? await personOfX(x) : null)
  return { link: link!, name: p.name, from: me && me.id !== p.id ? me.name : null }
}
/** Where a link leads once it decides. say: which button to put first. */
export const linkPath = (link: Link, say: unknown): string => (link.kind === 'intro' ? `/i/${link.code}${say === 'met' || say === 'not_met' ? `?say=${say}` : ''}` : '/intros')

/** From now on this link decides, beside the others of the same person and address. Those of anyone else go. */
export async function keepLink(token: string, link: Link): Promise<void> {
  const jar = await cookies()
  const name = cookieOf(link)
  // A link from an email never takes the place of the code they typed here, which says more.
  if (link.kind === 'person' && linksIn(jar).some((c) => c.link.kind === 'typed' && sameReader(c.link, link))) return
  const others = linksIn(jar).filter((c) => c.name !== name)
  const mine = others.filter((c) => sameReader(c.link, link))
  for (const c of others) if (!mine.slice(1 - KEPT).includes(c)) jar.delete(c.name)
  jar.set(name, token, options(MONTH_S))
}
export async function dropLinks(): Promise<void> {
  const jar = await cookies()
  for (const { name } of jar.getAll()) if (isOurs(name)) jar.delete(name)
}

/** waiting: from savePerson and confirmAgain. Null for an X account, whose session does it. */
export async function keepWaiting(token: string | null): Promise<void> {
  const jar = await cookies()
  if (token) jar.set(WAITING, token, options(3600))
  else jar.delete(WAITING)
}
/** The code was right. signIn: a typed link; null for an X account, which is itself again whatever link was opened here. */
export async function arrived(signIn: string | null): Promise<void> {
  const link = readLink(signIn)
  if (link) await keepLink(signIn!, link)
  else await dropLinks()
  ;(await cookies()).delete(WAITING)
}
/**
 * Signing in with X and signing out take all of them away. The waiting one too: an X account is linked to a row by sending its own form and
 * typing that code, which goes by the session (confirmPerson), so nothing needs the cookie of a form sent without an account.
 */
export function forgetLinks(request: Request, res: NextResponse): void {
  const here = [...(request.headers.get('cookie') ?? '').matchAll(/(?:^|;\s*)([^=;\s]+)=/g)].map((m) => m[1])
  for (const name of here) if (isOurs(name) || name === WAITING) res.cookies.set(name, '', options(0))
}
export async function forgetLinksHere(): Promise<void> {
  await dropLinks()
  ;(await cookies()).delete(WAITING)
}

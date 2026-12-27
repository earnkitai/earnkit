import { sql } from '../db'
import { CALL_NOT_FOR, CALL_ROLES, CALL_TOPICS, MIN_CALL_PRICE, type CallNotFor, type CallRole, type CallTopic } from '../formats'
import { MAX_PRICE } from '../prices'

/**
 * A person's call profile (v8.0), on their creators row. Every rule about it is here, for the web and for assistants
 * (v8.1). This is the only file that names call_link, the booking link: it is for its owner and a founder who has
 * paid, and lib/calls/private-link.test.ts fails when anything else reads it.
 */

export const MAX_ROLES = 2
/** Followers are shown from here up. */
export const MIN_FOLLOWERS_SHOWN = 1000
export const BAD_CALL_LINK = 'Use an https link to your page on Calendly, Cal.com, Google Calendar, SavvyCal or TidyCal.'
const SIGN_IN = 'Sign in again.'
const PICK_FROM_LIST = 'Pick from the list.'
const NO_PROFILE = 'Set up your calls first.'
const MAX_LINK = 500
const LINK_HOSTS = ['calendly.com', 'cal.com', 'calendar.app.google', 'calendar.google.com', 'savvycal.com', 'tidycal.com']

type Result = { ok: true } | { error: string }

/** As a form or an assistant sends it: checked here, never trusted. */
export type CallProfileInput = { roles: string[]; for: string[]; notFor?: string[]; price: number }

/** What anyone may see. */
export type PublicCall = {
  /** Whole dollars for a 15 minute call. */
  price: number
  roles: CallRole[]
  for: CallTopic[]
  notFor: CallNotFor[]
  /** Null under 1,000 or unknown. */
  followers: number | null
}

/** What only its owner may see. */
export type MyCallProfile = Omit<PublicCall, 'followers'> & { on: boolean; link: string | null }

/** Known values once each, in the list's order. Null when it isn't a list or has an unknown one. */
function pick<T extends string>(all: readonly T[], v: unknown): T[] | null {
  if (!Array.isArray(v) || !v.every((x) => (all as readonly unknown[]).includes(x))) return null
  return all.filter((x) => v.includes(x))
}

type Clean = { roles?: CallRole[]; for?: CallTopic[]; notFor?: CallNotFor[]; price?: number }

/** Checks the fields given (undefined: not given). A price out of range is refused, never moved to one they didn't set. */
function clean(i: Partial<CallProfileInput>): Clean | { error: string } {
  const out: Clean = {}
  if (i.roles !== undefined) {
    const roles = pick(CALL_ROLES, i.roles)
    if (!roles) return { error: PICK_FROM_LIST }
    if (roles.length < 1 || roles.length > MAX_ROLES) return { error: 'Pick one or two that fit you.' }
    out.roles = roles
  }
  if (i.for !== undefined) {
    const topics = pick(CALL_TOPICS, i.for)
    if (!topics) return { error: PICK_FROM_LIST }
    if (topics.length < 1) return { error: 'Pick at least one thing people can book you for.' }
    out.for = topics
  }
  if (i.notFor !== undefined) {
    const not = pick(CALL_NOT_FOR, i.notFor)
    if (!not) return { error: PICK_FROM_LIST }
    out.notFor = not
  }
  if (i.price !== undefined) {
    if (!Number.isInteger(i.price) || i.price < MIN_CALL_PRICE || i.price > MAX_PRICE) return { error: `Set a price from $${MIN_CALL_PRICE} to $${MAX_PRICE.toLocaleString('en-US')}, in whole dollars.` }
    out.price = i.price
  }
  return out
}

/**
 * The four screens at once: saves the profile, turns calls on and makes the page live. No post format is ever turned
 * on: an account that wasn't live starts with none, a live one keeps exactly what it had. Nothing is read from X.
 */
export async function goLiveWithCalls(xUserId: string, input: CallProfileInput): Promise<Result> {
  const i = (input ?? {}) as Partial<CallProfileInput>
  // Null fails its check here, so a missing field is refused rather than skipped.
  const p = clean({ roles: i.roles ?? [], for: i.for ?? [], notFor: i.notFor ?? [], price: i.price ?? NaN })
  if ('error' in p) return p
  const rows = await sql`
    update creators set call_roles = ${p.roles!}, call_for = ${p.for!}, call_not_for = ${p.notFor!}, call_price = ${p.price!}, call_on = true,
      formats_on = case when live then formats_on else '{}' end, live = true, updated_at = now()
    where x_user_id = ${xUserId} and not placeholder returning id`
  return rows.length ? { ok: true } : { error: SIGN_IN }
}

/** Changes only the fields given. Calls stay on or off as they were. */
export async function editCalls(xUserId: string, input: Partial<CallProfileInput>): Promise<Result> {
  const p = clean(input ?? {})
  if ('error' in p) return p
  const rows = await sql`
    update creators set call_roles = coalesce(${p.roles ?? null}::text[], call_roles), call_for = coalesce(${p.for ?? null}::text[], call_for),
      call_not_for = coalesce(${p.notFor ?? null}::text[], call_not_for), call_price = coalesce(${p.price ?? null}::int, call_price), updated_at = now()
    where x_user_id = ${xUserId} and call_price is not null returning id`
  return rows.length ? { ok: true } : { error: NO_PROFILE }
}

/**
 * Off: not listed and not bookable, everything saved is kept and the page stays (with their posts, if any). On again
 * needs a saved profile.
 */
export async function setCallsOn(xUserId: string, on: boolean): Promise<Result> {
  const rows =
    on === true
      ? await sql`
        update creators set call_on = true, formats_on = case when live then formats_on else '{}' end, live = true, updated_at = now()
        where x_user_id = ${xUserId} and not placeholder and call_price is not null and call_roles is not null and call_for is not null returning id`
      : await sql`update creators set call_on = false, updated_at = now() where x_user_id = ${xUserId} returning id`
  return rows.length ? { ok: true } : { error: on === true ? NO_PROFILE : SIGN_IN }
}

/**
 * A booking link we can hand to a founder: https, on one of the known calendars or a subdomain, no name, password or
 * port, and a page after the host. The host is read from the text as typed and must be exactly what the URL parser
 * sees, so nothing the parser would quietly fix (unicode, %2e, a backslash, a tab) gets through. Null when refused.
 */
export function cleanCallLink(raw: unknown): string | null {
  const typed = typeof raw === 'string' ? raw.trim() : ''
  if (typed.length > MAX_LINK || !/^[\x21-\x7e]+$/.test(typed) || typed.includes('\\')) return null
  // People copy "calendly.com/name" without the scheme.
  const s = /^[a-z0-9.-]+\//i.test(typed) ? `https://${typed}` : typed
  const host = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=[/?#]|$)/i.exec(s)?.[1].toLowerCase()
  if (!host || !LINK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return null
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.host !== host || u.username || u.password || u.pathname === '/') return null
  return u.toString()
}

/** Saves the booking link. A blank one is refused: a founder who has paid may need it. */
export async function setCallLink(xUserId: string, link: string): Promise<Result> {
  const url = cleanCallLink(link)
  if (!url) return { error: BAD_CALL_LINK }
  const rows = await sql`update creators set call_link = ${url}, updated_at = now() where x_user_id = ${xUserId} and not placeholder returning id`
  return rows.length ? { ok: true } : { error: SIGN_IN }
}

/** The owner's own view, link included: never for a public page. Null before a profile is set up. */
export async function myCallProfile(xUserId: string): Promise<MyCallProfile | null> {
  const [c] = await sql`
    select call_on, call_price, call_roles, call_for, call_not_for, call_link from creators where x_user_id = ${xUserId} and call_price is not null`
  return c ? { on: c.call_on === true, ...profileOf(c), link: (c.call_link as string | null) ?? null } : null
}

const profileOf = (c: Record<string, unknown>) => ({
  price: Number(c.call_price),
  roles: pick(CALL_ROLES, c.call_roles) ?? [],
  for: pick(CALL_TOPICS, c.call_for) ?? [],
  notFor: pick(CALL_NOT_FOR, c.call_not_for) ?? [],
})

/** From a row with call_on, call_price, call_roles, call_for, call_not_for and call_followers. Null when calls are off. */
export function publicCall(c: Record<string, unknown>): PublicCall | null {
  if (c.call_on !== true || c.call_price == null) return null
  const n = c.call_followers == null ? 0 : Number(c.call_followers)
  return { ...profileOf(c), followers: n >= MIN_FOLLOWERS_SHOWN ? n : null }
}

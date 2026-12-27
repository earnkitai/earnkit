import { isOwner } from '../booking/admin'
import { sql } from '../db'
import { checkEmail, normaliseEmail } from '../home'
import { makeLimiter } from '../rate-limit'
import { listCallPeople, MAX_WANTS, type CallPerson, type CallSearch } from './list'

/** Who founders look for and don't find (kit.call_wants), so we learn who to invite. */

export { MAX_WANTS }
/** Saves an hour, per address and per signed-in person. */
export const WANTS_PER_HOUR = 20
/** Searches a minute, per address and per signed-in person. */
export const SEARCHES_PER_MINUTE = 60
const HOUR_MS = 3600_000
const MAX_KEYS = 10_000

/** Who is asking. ip: clientIp of the request; null when it isn't theirs (an assistant's server), then xUserId counts. */
export type Asker = { ip: string | null; xUserId?: string | null }

type Limiter = ReturnType<typeof makeLimiter>
/** One store per process, even across route bundles (as allowColdLookup). A full one drops its oldest key, so it never blocks someone new. */
const g = globalThis as { __kitCallWants?: Limiter; __kitCallSearches?: Limiter }
const savesLeft: Limiter = (k) => (g.__kitCallWants ??= makeLimiter(WANTS_PER_HOUR, HOUR_MS, MAX_KEYS, { evict: true }))(k)
const searchesLeft: Limiter = (k) => (g.__kitCallSearches ??= makeLimiter(SEARCHES_PER_MINUTE, 60_000, MAX_KEYS, { evict: true }))(k)

function allowed(limit: Limiter, who: Asker): boolean {
  const keys = [who.ip ? `ip:${who.ip}` : null, who.xUserId ? `x:${who.xUserId}` : null].filter((k) => k !== null)
  // Every key counts the try, even when another is used up.
  return (keys.length ? keys : ['ip:unknown']).map((k) => limit(k)).every(Boolean)
}

/**
 * Saves who they want to meet, with an email if they left one. The email joins the row their search just made (same
 * words, same person or both signed out, within the hour), so one wish is one row.
 */
export async function saveWant(input: { text: string; email?: string }, who: Asker): Promise<{ ok: true } | { error: string }> {
  const text = typeof input?.text === 'string' ? input.text.replace(/[\s\p{Cc}]+/gu, ' ').trim() : ''
  if (!/[\p{L}\p{N}]/u.test(text)) return { error: 'Who would you like to meet?' }
  if (text.length > MAX_WANTS) return { error: `There's room for ${MAX_WANTS} characters here.` }
  const raw = typeof input.email === 'string' ? input.email : ''
  if (checkEmail(raw)) return { error: "We couldn't read that email address." }
  const email = normaliseEmail(raw)
  if (!allowed(savesLeft, who)) return { error: 'We have a lot from you already, thank you. You can add more in an hour.' }
  const xUserId = who.xUserId || null
  if (email) {
    const joined = await sql`
      update call_wants set email = ${email} where id = (
        select id from call_wants
        where lower(wants) = lower(${text}) and email is null and x_user_id is not distinct from ${xUserId}::text and at > now() - interval '1 hour'
        order by id desc limit 1 for update skip locked)
      returning id`
    if (joined.length) return { ok: true }
  }
  await sql`insert into call_wants (wants, email, x_user_id) values (${text}, ${email}, ${xUserId})`
  return { ok: true }
}

/**
 * A search someone sent (not one per key press). When nobody at all fits what they typed, the words are saved. When only
 * their role or highest price ruled people out, instead has who fits the words, and nothing is saved. The answer never depends on the save: over that limit, or if it fails, saved is false.
 */
export async function findCallPeople(p: CallSearch, who: Asker): Promise<{ people: CallPerson[]; saved: boolean; instead?: CallPerson[] } | { error: string }> {
  if (!allowed(searchesLeft, who)) return { error: 'Search is taking a short break. It works again in a minute.' }
  const people = await listCallPeople(p)
  if (people.length || typeof p.q !== 'string' || !p.q.trim()) return { people, saved: false }
  try {
    if (p.role !== undefined || p.maxPrice !== undefined) {
      const instead = await listCallPeople({ q: p.q, limit: p.limit })
      if (instead.length) return { people, saved: false, instead }
    }
    return { people, saved: 'ok' in (await saveWant({ text: p.q }, who)) }
  } catch (e) {
    console.error(`calls: want not saved ${e instanceof Error ? e.name : 'unknown'}`)
    return { people, saved: false }
  }
}

/** One thing people looked for, however they capitalised it. */
export type SavedWant = { wants: string; count: number; emails: string[]; lastAt: Date }

/** For /admin: what nobody fitted, newest first, with how often and who left an email. Null unless the owner asks. */
export async function savedWants(ownerXId: string | null | undefined, limit = 200): Promise<SavedWant[] | null> {
  if (!isOwner(ownerXId)) return null
  const rows = await sql`
    select (array_agg(wants order by id desc))[1] as wants, count(*)::int as n, max(at) as last_at,
      coalesce(array_agg(distinct email) filter (where email is not null), '{}') as emails
    from call_wants group by lower(wants) order by max(at) desc, max(id) desc limit ${limit}`
  return rows.map((r) => ({ wants: r.wants as string, count: Number(r.n), emails: (r.emails as string[]).slice().sort(), lastAt: r.last_at as Date }))
}

/** Deletes an email from every saved search (someone asked us to). The searches stay, with nobody attached by email. */
export async function deleteWantEmail(ownerXId: string | null | undefined, email: string): Promise<{ ok: true; removed: number } | { error: string }> {
  if (!isOwner(ownerXId)) return { error: "You can't do that." }
  // As typed, for one saved before domains were stored in ASCII, and as it is stored now.
  const typed = String(email ?? '').trim()
  const rows = await sql`update call_wants set email = null where lower(email) = any(${[typed, normaliseEmail(typed) ?? typed].map((e) => e.toLowerCase())}::text[]) returning id`
  return { ok: true, removed: rows.length }
}

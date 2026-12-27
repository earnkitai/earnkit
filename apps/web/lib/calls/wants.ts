import { sql } from '../db'
import { checkEmail, normaliseEmail } from '../home'
import { makeLimiter } from '../rate-limit'
import { listCallPeople, MAX_WANTS, type CallPerson, type CallSearch } from './list'

/** Who founders look for and don't find (kit.call_wants), so we learn who to invite. */

export { MAX_WANTS }
/** Saves an hour, per address and per signed-in person. */
export const WANTS_PER_HOUR = 20
const HOUR_MS = 3600_000

/** Who is asking. ip: clientIp of the request; null when it isn't theirs (an assistant's server), then xUserId counts. */
export type Asker = { ip: string | null; xUserId?: string | null }

const limit = makeLimiter(WANTS_PER_HOUR, HOUR_MS)

function allowed(who: Asker): boolean {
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
  if (!allowed(who)) return { error: 'We have a lot from you already, thank you. You can add more in an hour.' }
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
 * A search someone sent (not one per key press). When nobody fits what they typed, the words are saved. The answer
 * never depends on the save: over the limit, or if it fails, saved is false.
 */
export async function findCallPeople(p: CallSearch, who: Asker): Promise<{ people: CallPerson[]; saved: boolean }> {
  const people = await listCallPeople(p)
  if (people.length || typeof p.q !== 'string' || !p.q.trim()) return { people, saved: false }
  try {
    return { people, saved: 'ok' in (await saveWant({ text: p.q }, who)) }
  } catch (e) {
    console.error(`calls: want not saved ${e instanceof Error ? e.name : 'unknown'}`)
    return { people, saved: false }
  }
}

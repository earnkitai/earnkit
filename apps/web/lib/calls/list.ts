import { sql } from '../db'
import { CALL_ROLES } from '../formats'
import { publicCall, type PublicCall } from './profile'

/** Someone who takes calls, as /people shows them. Public: never the booking link. */
export type CallPerson = PublicCall & { handle: string; name: string; avatarUrl: string | null; bio: string | null }

export type CallSearch = { q?: string; role?: string; maxPrice?: number; limit?: number }

export const MAX_WANTS = 140
/** /people lists everyone; 200 is far above how many there are, and only keeps one answer from growing without end. */
const MAX_LIST = 200

const MAX_WORDS = 8

/** Words that say nothing about who: "someone who runs payments" looks for runs and payments. */
const FILLER = new Set(
  (
    'a an the and or of in on at to for from by with about as is are be been am was i im me my we us our you your he she they them their it this that these those ' +
    'who whom whose which what where how can could would should will do does did has have had want wants need needs like love looking look find search get know ' +
    'meet talk speak chat call calls hire help someone somebody anyone anybody person people any some please'
  ).split(' '),
)

/** A word as a pattern that also finds its singular: companies, coaches, investors. It is only letters, digits and _. */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}(y|ie)`
  if (/.(ch|sh|x|ss|zz)es$/.test(w)) return w.slice(0, -2)
  return w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w
}

/** What to look for in what they typed: the first 8 words that say something. */
function searchWords(q: unknown): string[] {
  const typed = typeof q === 'string' ? q.slice(0, MAX_WANTS).toLowerCase().replace(/['\u2019]/g, '') : ''
  const all = typed.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []
  return [...new Set(all.filter((w) => !FILLER.has(w)).map(stem))].slice(0, MAX_WORDS)
}

/**
 * Everyone with calls on (up to 200), most followed first. A parked row (handle_lc '~id') is left out: its handle now
 * belongs to someone else. Each word typed must start a word of their name, handle, bio or roles.
 * Reads only: use findCallPeople (wants.ts) for a search someone sent, so what nobody fits is saved.
 */
export async function listCallPeople(p: CallSearch = {}): Promise<CallPerson[]> {
  const words = searchWords(p.q)
  const role = (CALL_ROLES as readonly unknown[]).includes(p.role) ? p.role! : null
  const maxPrice = typeof p.maxPrice === 'number' && Number.isFinite(p.maxPrice) ? p.maxPrice : null
  const limit = Math.min(MAX_LIST, Math.max(1, Math.floor(p.limit ?? MAX_LIST) || MAX_LIST))
  const rows = await sql`
    select c.handle, coalesce(c.name, x.name) as name, coalesce(c.avatar_url, x.avatar_url) as avatar_url, coalesce(c.bio, x.bio) as bio,
      c.call_on, c.call_price, c.call_roles, c.call_for, c.call_not_for, coalesce(c.x_followers, x.followers) as call_followers
    from creators c left join x_profiles x on x.x_user_id = c.x_user_id
    where c.live and c.call_on and c.handle_lc not like '~%'
      and (${role}::text is null or ${role}::text = any(c.call_roles))
      and (${maxPrice}::numeric is null or c.call_price <= ${maxPrice}::numeric)
      and not exists (
        select 1 from unnest(${words}::text[]) w
        where concat_ws(' ', coalesce(c.name, x.name), c.handle, coalesce(c.bio, x.bio), array_to_string(c.call_roles, ' ')) !~* ('\\m' || w))
    order by coalesce(c.x_followers, x.followers) desc nulls last, c.handle_lc
    limit ${limit}`
  return rows.map((r) => ({
    handle: r.handle as string,
    name: (r.name as string | null) || (r.handle as string),
    avatarUrl: (r.avatar_url as string | null) ?? null,
    bio: (r.bio as string | null) ?? null,
    ...publicCall(r)!,
  }))
}

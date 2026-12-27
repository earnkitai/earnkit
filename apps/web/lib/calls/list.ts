import { sql } from '../db'
import { CALL_ROLES } from '../formats'
import { publicCall, type PublicCall } from './profile'

/** Someone who takes calls, as /people shows them. Public: never the booking link. */
export type CallPerson = PublicCall & { handle: string; name: string; avatarUrl: string | null; bio: string | null }

export type CallSearch = { q?: string; role?: string; maxPrice?: number; limit?: number }

export const MAX_WANTS = 140
const MAX_LIST = 200

/** Words that say nothing about who: "someone who runs payments" looks for runs and payments. */
const FILLER = new Set('a an and at for from i in is like me meet my of on or people person somebody someone that the to want who with'.split(' '))

/** What to look for in what they typed. Letters, digits and _ only, so each word is safe in a pattern; plurals lose their s. */
function searchWords(q: unknown): string[] {
  const typed = typeof q === 'string' ? q.slice(0, MAX_WANTS).toLowerCase() : ''
  const all = typed.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []
  return [...new Set(all.filter((w) => !FILLER.has(w)).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)))]
}

/**
 * Everyone with calls on, most followed first. Each word typed must start a word of their name, handle, bio or roles.
 * Reads only: use findCallPeople (wants.ts) for a search someone sent, so what nobody fits is saved.
 */
export async function listCallPeople(p: CallSearch = {}): Promise<CallPerson[]> {
  const words = searchWords(p.q)
  const role = (CALL_ROLES as readonly unknown[]).includes(p.role) ? p.role! : null
  const maxPrice = typeof p.maxPrice === 'number' && Number.isFinite(p.maxPrice) ? p.maxPrice : null
  const limit = Math.min(MAX_LIST, Math.max(1, Math.floor(p.limit ?? MAX_LIST) || MAX_LIST))
  const rows = await sql`
    select c.handle, c.name, coalesce(c.avatar_url, x.avatar_url) as avatar_url, coalesce(c.bio, x.bio) as bio,
      c.call_on, c.call_price, c.call_roles, c.call_for, c.call_not_for, coalesce(c.x_followers, x.followers) as call_followers
    from creators c left join x_profiles x on x.x_user_id = c.x_user_id
    where c.live and c.call_on
      and (${role}::text is null or ${role}::text = any(c.call_roles))
      and (${maxPrice}::numeric is null or c.call_price <= ${maxPrice}::numeric)
      and not exists (
        select 1 from unnest(${words}::text[]) w
        where concat_ws(' ', c.name, c.handle, coalesce(c.bio, x.bio), array_to_string(c.call_roles, ' ')) !~* ('\\m' || w))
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

import { sql } from './db'
import { pricesFromRow, type PriceSet } from './prices'
import { TOPICS } from './worth/topics'
import { prices as defaultPrices } from './worth/worth'

export type CreatorCard = {
  handle: string
  name: string
  avatarUrl: string | null
  reach: number
  pricePost: number
  /** Every format on sale; an unset one is its default (pricesFromRow). */
  prices: PriceSet
  topics: string[]
}

export type SearchParams = { q?: string; topic?: string; maxPrice?: number; limit?: number }

export const MAX_Q = 60

/** Escape LIKE wildcards so user input matches literally. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => '\\' + c)
}

/** Live creators with a post price and a reach, best value first. */
export async function searchCreators(p: SearchParams = {}): Promise<CreatorCard[]> {
  const limit = Math.min(60, Math.max(1, Math.floor(p.limit ?? 30)))
  const q = (p.q ?? '').trim().slice(0, MAX_Q)
  const pat = q ? `%${escapeLike(q)}%` : null
  const topic = p.topic && (TOPICS as readonly string[]).includes(p.topic) ? p.topic : null
  const maxPrice = p.maxPrice !== undefined && Number.isFinite(p.maxPrice) ? p.maxPrice : null

  const rows = await sql`
    select c.handle, c.name, c.avatar_url, c.topics, c.price_post, c.price_video, c.price_podcast, c.price_quote, c.price_reply, x.typical_reach
    from kit.creators c
    join kit.x_profiles x on x.x_user_id = c.x_user_id
    where c.live
      and c.price_post is not null
      and x.typical_reach is not null and x.typical_reach > 0
      and (${topic}::text is null or ${topic}::text = any(c.topics))
      and (${maxPrice}::numeric is null or c.price_post <= ${maxPrice}::numeric)
      and (${pat}::text is null
        or c.name ilike ${pat} escape '\\'
        or c.handle ilike ${pat} escape '\\'
        or c.bio ilike ${pat} escape '\\'
        or array_to_string(c.topics, ' ') ilike ${pat} escape '\\')
    order by c.price_post::numeric / x.typical_reach asc, x.typical_reach desc, c.handle_lc asc
    limit ${limit}`
  return rows.map((r) => ({
    handle: r.handle as string,
    name: (r.name as string | null) || (r.handle as string),
    avatarUrl: (r.avatar_url as string | null) ?? null,
    reach: Number(r.typical_reach),
    pricePost: Number(r.price_post),
    prices: pricesFromRow(r, defaultPrices(Number(r.typical_reach))),
    topics: (r.topics as string[]) ?? [],
  }))
}

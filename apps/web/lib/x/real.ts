import type { XProvider, XUserProfile, XPost, XTweet, XTweetKind, XTweetRef } from './provider'
import { largerAvatar } from './avatar'

const BASE = 'https://api.x.com/2'

export class XApiError extends Error {
  constructor(public status: number) {
    super(`x api ${status}`)
  }
}

export function parseUser(json: any): XUserProfile | 'not_found' | 'suspended' {
  const d = json?.data
  if (!d?.id) {
    const errs: any[] = Array.isArray(json?.errors) ? json.errors : []
    return errs.some((e) => /suspended/i.test(`${e?.detail ?? ''} ${e?.title ?? ''}`)) ? 'suspended' : 'not_found'
  }
  return {
    id: String(d.id),
    handle: String(d.username ?? ''),
    name: String(d.name ?? ''),
    avatarUrl: largerAvatar(typeof d.profile_image_url === 'string' ? d.profile_image_url : null),
    bio: String(d.description ?? ''),
    followers: Number(d.public_metrics?.followers_count ?? 0),
    verified: d.verified === true,
    protected: d.protected === true,
  }
}

export function parsePosts(json: any): XPost[] {
  const num = (v: unknown) => (typeof v === 'number' ? v : 0)
  return (Array.isArray(json?.data) ? json.data : []).map((t: any) => {
    const m = t.public_metrics ?? {}
    return {
      text: String(t.text ?? ''),
      metrics: {
        impressions: typeof m.impression_count === 'number' ? m.impression_count : Number.NaN,
        likes: num(m.like_count),
        reposts: num(m.retweet_count),
        replies: num(m.reply_count),
        quotes: num(m.quote_count),
        createdAt: new Date(t.created_at),
      },
    }
  })
}

/** t.co links in `text` replaced by their expanded URLs (X shortens every link in a post's text). */
function expand(text: string, entities: any): string {
  const urls: any[] = Array.isArray(entities?.urls) ? entities.urls : []
  let out = text
  for (const u of urls) {
    if (typeof u?.url === 'string' && typeof u?.expanded_url === 'string' && u.url) out = out.split(u.url).join(u.expanded_url)
  }
  return out
}

/** The expanded URLs X lists for a post's links (entities.urls[].expanded_url), at most 20. */
function entityUrls(entities: any): string[] {
  const urls: any[] = Array.isArray(entities?.urls) ? entities.urls : []
  return urls.map((u) => u?.expanded_url).filter((u): u is string => typeof u === 'string' && u.length > 0 && u.length <= 2000).slice(0, 20)
}

/** GET /2/tweets/:id. No data (deleted, protected, suspended author) or a bad date is 'not_found'. Long posts read note_tweet. */
export function parseTweet(json: any): XTweet | 'not_found' {
  const d = json?.data
  if (!d?.author_id) return 'not_found'
  const createdAt = new Date(d.created_at)
  if (Number.isNaN(createdAt.getTime())) return 'not_found'
  const note = d.note_tweet
  const long = typeof note?.text === 'string'
  const text = long ? expand(note.text, note.entities) : expand(String(d.text ?? ''), d.entities)
  const urls = entityUrls(long ? note.entities : d.entities)
  const imp = d.public_metrics?.impression_count
  const referenced: any[] = Array.isArray(d.referenced_tweets) ? d.referenced_tweets : []
  const has = (type: XTweetRef['type']) => referenced.some((r) => r?.type === type)
  const kind: XTweetKind = has('retweeted') ? 'repost' : has('replied_to') ? 'reply' : has('quoted') ? 'quote' : 'post'
  const refs: XTweetRef[] = referenced
    .filter((r) => r?.id && (r.type === 'replied_to' || r.type === 'quoted' || r.type === 'retweeted'))
    .map((r) => ({ type: r.type, id: String(r.id) }))
  const conversationId = d.conversation_id ? String(d.conversation_id) : null
  return { authorId: String(d.author_id), createdAt, text, impressions: typeof imp === 'number' ? imp : null, kind, refs, conversationId, ...(urls.length ? { urls } : {}) }
}

/** True when X_BEARER_TOKEN is set. Without it every X call is a 401, so lookups pause instead. */
export function hasBearerToken(): boolean {
  return (process.env.X_BEARER_TOKEN ?? '').trim() !== ''
}

async function get(path: string, notFoundOk = false): Promise<any> {
  if (!hasBearerToken()) throw new XApiError(401)
  const res = await fetch(`${BASE}${path}`, {
    headers: { Authorization: `Bearer ${(process.env.X_BEARER_TOKEN ?? '').trim()}` },
    signal: AbortSignal.timeout(10_000),
    cache: 'no-store',
  })
  if (res.status === 401 || res.status === 403) console.error(`x: auth error ${res.status}`)
  if (res.status === 404 && notFoundOk) return {}
  if (!res.ok) throw new XApiError(res.status)
  return res.json()
}

export const realProvider: XProvider = {
  ready: hasBearerToken,
  async userByHandle(h) {
    const json = await get(
      `/users/by/username/${encodeURIComponent(h)}?user.fields=description,profile_image_url,public_metrics,protected,verified,verified_type`,
      true,
    )
    return parseUser(json)
  },
  async recentPosts(userId, max) {
    const n = Math.min(Math.max(max, 5), 100)
    const json = await get(
      `/users/${encodeURIComponent(userId)}/tweets?max_results=${n}&exclude=replies,retweets&tweet.fields=public_metrics,created_at`,
    )
    return parsePosts(json).slice(0, max)
  },
  async tweetById(id) {
    if (!/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) return 'not_found'
    const json = await get(`/tweets/${id}?tweet.fields=author_id,created_at,public_metrics,entities,note_tweet,referenced_tweets,conversation_id`, true)
    return parseTweet(json)
  },
}

import type { XProvider, XUserProfile, XPost } from './provider'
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
      `/users/by/username/${encodeURIComponent(h)}?user.fields=description,profile_image_url,public_metrics,protected`,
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
}

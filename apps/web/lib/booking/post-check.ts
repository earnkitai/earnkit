import { sql } from '../db'
import { now as clockNow } from '../clock'
import { X_COSTS } from '../x/costs'
import { chargeX } from '../x/spend'
import { getProvider, type XProvider } from '../x/provider'
import type { Booking } from './machine'
import { POST_USED } from './store'

/**
 * The post check (spec 5.1 step 5): the creator pastes the link to their post, and it counts when it is
 * theirs, made after they accepted and by the due date, and carries the booking's go link when the founder
 * gave one. One X read at most (charged to the spend guard first); everything that can be refused without
 * X is refused before it. Called only from the creator's paste action, which is rate-limited per user.
 */

const NOT_X = 'Paste a link to your post on X.'
const HOSTS = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'])

/** Post checks one booking may run in all (each may read X once). */
export const MAX_POST_CHECKS = 30

/**
 * `x.com` or `twitter.com/<user>/status/<id>`, or `/i/web/status/<id>` (https, or no scheme). The canonical URL
 * is on x.com. The handle in the URL is never trusted: the author check uses X's author_id.
 */
export function parsePostUrl(raw: string): { postId: string; url: string } | null {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s || s.length > 300) return null
  let u: URL
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`)
  } catch {
    return null
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.port) return null
  if (!HOSTS.has(u.hostname.toLowerCase())) return null
  const m = /^\/(i\/web|[A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,20})(?:\/.*)?$/.exec(u.pathname)
  if (!m) return null
  return { postId: m[2], url: `https://x.com/${m[1]}/status/${m[2]}` }
}

/** True when `text` has earnkit.com/go/<code> (any scheme or www), not as the start of a longer code. */
function hasGoLink(text: string, code: string): boolean {
  const esc = code.replace(/[^a-z0-9]/gi, '')
  return new RegExp(`(?:^|[^a-z0-9.])(?:www\\.)?earnkit\\.com/go/${esc}(?![a-z0-9])`, 'i').test(text)
}

type Deps = { provider?: Pick<XProvider, 'tweetById' | 'ready'>; now?: Date }

export async function checkPost(
  b: Booking,
  url: string,
  deps: Deps = {},
): Promise<{ postId: string; impressions: number | null; url: string; text: string; createdAt: Date } | { error: string }> {
  const parsed = parsePostUrl(url)
  if (!parsed) return { error: NOT_X }
  if (b.state !== 'accepted' || !b.acceptedAt || !b.dueAt) return { error: "This booking can't do that now." }

  const [c] = await sql`select x_user_id, handle from creators where id = ${b.creatorId}`
  if (!c) return { error: "This booking can't do that now." }
  const [used] = await sql`select 1 from bookings where post_id = ${parsed.postId} and id <> ${b.id} limit 1`
  if (used) return { error: POST_USED }

  const provider = deps.provider ?? getProvider()
  const now = deps.now ?? clockNow()
  const OFF = "We can't check posts right now. Try again soon."
  if (provider.ready && !provider.ready()) return { error: OFF }
  // Counted before the charge, per booking and in the DB (the per-user hourly limit is in memory).
  const counted = await sql`update bookings set post_checks = post_checks + 1 where id = ${b.id} and post_checks < ${MAX_POST_CHECKS} returning post_checks`
  if (counted.length === 0) return { error: 'Too many tries. Contact EarnKit.' }
  // Creators are members: the full monthly cap, not the public share.
  if (!(await chargeX(X_COSTS.postRead, 'member', now))) return { error: OFF }

  let post: Awaited<ReturnType<XProvider['tweetById']>>
  try {
    post = await provider.tweetById(parsed.postId)
  } catch (e) {
    console.error(`post check: x read failed ${e instanceof Error ? e.name : 'unknown'}`)
    return { error: "We can't reach X. Try again in a minute." }
  }
  if (post === 'not_found') return { error: "We can't see that post." }
  if (post.authorId !== String(c.x_user_id)) return { error: `That post isn't from @${c.handle}.` }
  if (post.kind === 'repost') return { error: "Post it yourself. Reposts don't count." }
  if (post.kind === 'reply') return { error: 'Post it on your timeline, not as a reply.' }
  // X gives created_at to the second: a post in the same second as the accept counts.
  const acceptedSec = Math.floor(b.acceptedAt.getTime() / 1000) * 1000
  if (post.createdAt.getTime() < acceptedSec) return { error: 'That post is from before you accepted.' }
  if (post.createdAt.getTime() > b.dueAt.getTime()) return { error: 'That post is after the due date.' }
  if (b.goCode && !hasGoLink(post.text, b.goCode)) return { error: `Add your link: earnkit.com/go/${b.goCode}` }
  return { postId: parsed.postId, impressions: post.impressions, url: parsed.url, text: post.text, createdAt: post.createdAt }
}

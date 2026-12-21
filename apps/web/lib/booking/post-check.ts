import { sql } from '../db'
import { currentChainId } from '../chain/config'
import { now as clockNow } from '../clock'
import { X_COSTS } from '../x/costs'
import { chargeX } from '../x/spend'
import { getProvider, type XProvider } from '../x/provider'
import { XApiError } from '../x/real'
import type { Booking } from './machine'
import { act, confirmSubmission, getBooking, POST_USED, rejectSubmission, submitPost } from './store'

/**
 * The post check (spec 5.1 step 5): the creator pastes the link to their post, and it counts when it is
 * theirs, made after they accepted and by the due date, and carries the booking's go link when the founder
 * gave one. One X read at most (charged to the spend guard's post lane first); everything that can be
 * refused without X is refused before it. Called from the creator's paste action (rate-limited per user)
 * and the daily sweep (verifySubmitted).
 *
 * Post checks are never starved by the X cap: they have a reserved lane (spend.ts 'post'). If the charge is
 * refused anyway, or X is unreachable or not set up, the link is kept as submitted (no refusal) and the
 * sweep checks it later; a submission made before the due date holds the missed clock.
 */

const NOT_X = 'Paste a link to your post on X.'
const HOSTS = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'])

const MAX_POST_ID = 9223372036854775807n
const CANT_SEE = "We can't see that post."

/**
 * An X read error that says something about the post: 400 (a bad id) and 404 are a definite "can't see".
 * Anything else (401, 403, 429, 5xx, a timeout, the network) means X can't be checked now.
 */
function definiteXError(e: unknown): boolean {
  return e instanceof XApiError && (e.status === 400 || e.status === 404)
}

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
  // A post id is a positive int64: at most 19 digits, no leading zero, at most 2^63 - 1.
  const m = /^\/(i\/web|[A-Za-z0-9_]{1,15})\/status(?:es)?\/([1-9]\d{0,18})(?:\/.*)?$/.exec(u.pathname)
  if (!m || BigInt(m[2]) > MAX_POST_ID) return null
  return { postId: m[2], url: `https://x.com/${m[1]}/status/${m[2]}` }
}

/** True when `text` has earnkit.com/go/<code> (any scheme or www), not as the start of a longer code. */
function hasGoLink(text: string, code: string): boolean {
  const esc = code.replace(/[^a-z0-9]/gi, '')
  return new RegExp(`(?:^|[^a-z0-9.])(?:www\\.)?earnkit\\.com/go/${esc}(?![a-z0-9])`, 'i').test(text)
}

type Deps = { provider?: Pick<XProvider, 'tweetById' | 'ready'>; now?: Date }

const CANT = "This booking can't do that now."
const TOO_MANY = 'Too many tries. Contact EarnKit.'
export const SUBMITTED = "Got it. We'll confirm your post shortly."

export type Checked = { postId: string; impressions: number | null; url: string; text: string; createdAt: Date }
/** The post could not be checked now: why, and the link to keep. */
export type Unverified = { unverified: 'off' | 'cap' | 'unreachable'; postId: string; url: string }

/**
 * The check. `count: false` (the sweep) leaves post_checks alone; every paste of the creator that passes the
 * free checks counts, at most 30 per booking, whether X is read or not.
 */
export async function checkPost(b: Booking, url: string, deps: Deps & { count?: boolean } = {}): Promise<Checked | Unverified | { error: string }> {
  const parsed = parsePostUrl(url)
  if (!parsed) return { error: NOT_X }
  if (b.state !== 'accepted' || !b.acceptedAt || !b.dueAt) return { error: CANT }

  const [c] = await sql`select x_user_id, handle from creators where id = ${b.creatorId}`
  if (!c) return { error: CANT }
  const [used] = await sql`select 1 from bookings where chain_id = ${currentChainId()} and post_id = ${parsed.postId} and id <> ${b.id} limit 1`
  if (used) return { error: POST_USED }

  const provider = deps.provider ?? getProvider()
  const now = deps.now ?? clockNow()
  const later = (why: Unverified['unverified']): Unverified => ({ unverified: why, postId: parsed.postId, url: parsed.url })
  // Every paste that gets this far counts, read or not (each one may become a submission): at most 30 per
  // booking, in the DB (the per-user hourly limit is in memory). The sweep's own checks don't count.
  if (deps.count !== false) {
    const counted = await sql`update bookings set post_checks = post_checks + 1 where id = ${b.id} and post_checks < ${MAX_POST_CHECKS} returning post_checks`
    if (counted.length === 0) return { error: TOO_MANY }
  }
  if (provider.ready && !provider.ready()) return later('off')
  // The post lane: the whole cap, and the last 10% of it is kept for post checks alone.
  if (!(await chargeX(X_COSTS.postRead, 'post', now))) return later('cap')

  let post: Awaited<ReturnType<XProvider['tweetById']>>
  try {
    post = await provider.tweetById(parsed.postId)
  } catch (e) {
    console.error(`post check: x read failed ${e instanceof XApiError ? e.status : e instanceof Error ? e.name : 'unknown'}`)
    return definiteXError(e) ? { error: CANT_SEE } : later('unreachable')
  }
  if (post === 'not_found') return { error: CANT_SEE }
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

/**
 * The creator's paste: checked now and taken live, or, when X can't be checked now, kept as submitted
 * ("Got it. We'll confirm your post shortly."). Refusals are one line.
 */
export async function pastePost(b: Booking, who: { xUserId: string }, url: string, deps: Deps = {}): Promise<{ ok: true; note?: string } | { error: string }> {
  const r = await checkPost(b, url, deps)
  if ('error' in r) return r
  if ('unverified' in r) {
    const s = await submitPost(b.code, who, r.url, deps.now)
    return 'error' in s ? s : { ok: true, note: SUBMITTED }
  }
  const a = await act(b.code, who, 'live', { liveUrl: r.url, postId: r.postId, impressions: r.impressions ?? undefined, postText: r.text, postedAt: r.createdAt }, deps.now)
  return 'error' in a ? a : { ok: true }
}

/** Errors that say nothing about the post itself: the submission keeps waiting. */
const NOT_DEFINITE = new Set([CANT, TOO_MANY, NOT_X])

/**
 * The daily sweep (Task 6) checks a waiting post link, before it settles the booking: no clock runs first,
 * so the hold's expiry (due + 72h) never voids a post X would confirm. live: it passed and the booking is
 * live with the post's data (store.confirmSubmission, even past the hold). rejected: X definitely refused
 * it (rejectSubmission: the reason is kept, the due clock runs again, and a passed due date gets the one
 * grace while it still gives time). waiting: still can't check, or the booking is busy. none: nothing waits.
 */
export async function verifySubmitted(code: string, deps: Deps = {}): Promise<'live' | 'rejected' | 'waiting' | 'none'> {
  const now = deps.now ?? clockNow()
  const b = await getBooking(code)
  if (!b || b.state !== 'accepted' || !b.postSubmittedUrl) return 'none'
  const url = b.postSubmittedUrl
  const r = await checkPost(b, url, { ...deps, now, count: false })
  if ('unverified' in r) return 'waiting'
  if ('error' in r) {
    if (NOT_DEFINITE.has(r.error)) return 'waiting'
    return (await rejectSubmission(code, r.error, now, url)) ? 'rejected' : 'waiting'
  }
  const a = await confirmSubmission(code, { liveUrl: r.url, postId: r.postId, impressions: r.impressions ?? undefined, postText: r.text, postedAt: r.createdAt }, now, url)
  if (!('error' in a)) return 'live'
  if (a.error === POST_USED) return (await rejectSubmission(code, POST_USED, now, url)) ? 'rejected' : 'waiting'
  return 'waiting'
}

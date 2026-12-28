import { sql } from '../db'
import { currentChainId } from '../chain/config'
import { now as clockNow } from '../clock'
import { X_COSTS } from '../x/costs'
import { chargeX } from '../x/spend'
import { getProvider, type XProvider, type XTweet } from '../x/provider'
import { XApiError } from '../x/real'
import type { Booking } from './machine'
import { act, confirmSubmission, getBooking, POST_USED, rejectSubmission, submitPost } from './store'

/**
 * The post check (spec 5.1 step 5): the creator pastes the link to their post, and it counts when it is
 * theirs, made after the payment (funded_at) and by the due date, and carries the founder's must-haves: the
 * link (hasMustLink) and the tag (hasMustTag), when the founder ticked them. A reply or a quote must also be
 * one of the founder's target post (formatError, v7.4). One X read at most (charged to the spend guard's post lane first); everything that can be
 * refused without X is refused before it. Called from the creator's paste action (rate-limited per user)
 * and the hourly sweep (verifySubmitted).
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

// ---- must-haves ----

/** One trailing slash off a path: "/" and "" are the same root, "/pricing/" is "/pricing". */
const trimSlash = (path: string) => (path.endsWith('/') ? path.slice(0, -1) : path)
const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '')

function parseLink(raw: string): URL | null {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null
  } catch {
    return null
  }
}

/** The must-have link as the creator is told it: no scheme, no www, no trailing slash, no query. */
export function shownLink(link: string): string {
  const u = parseLink(link)
  if (!u) return link
  return `${bareHost(u.hostname)}${trimSlash(u.pathname)}`
}

/** A URL in text: it ends at the first character that can't be in a URL (RFC 3986 unreserved, reserved and %). */
const URL_IN_TEXT = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi

/** True when one URL points at the must-have link: same host without www (any case), same path ignoring one trailing slash. */
function sameLink(raw: string, host: string, path: string): boolean {
  // Trailing punctuation belongs to the sentence, not the URL.
  const u = parseLink(raw.replace(/[.,;:!?)\]}'"]+$/, ''))
  return !!u && bareHost(u.hostname) === host && trimSlash(u.pathname) === path
}

/**
 * True when the post links the must-have link: in X's expanded URL entities (`urls`) when the read gave any
 * (then only there, never the text), else in the text (t.co links already expanded by the provider). Host without www (any case), path
 * ignoring one trailing slash; scheme, port, query and fragment ignored. A longer path (/pricing-old for
 * /pricing) or another host never matches. In text, a URL ends at the first non-URL character, so an emoji,
 * CJK punctuation or a dash right after the link doesn't hide it.
 */
export function hasMustLink(text: string, link: string, urls?: readonly string[]): boolean {
  const want = parseLink(link)
  if (!want) return false
  const host = bareHost(want.hostname)
  const path = trimSlash(want.pathname)
  // When X gave URL entities, they alone decide: the text is read only when the post has none.
  if (Array.isArray(urls) && urls.length > 0) return urls.some((u) => typeof u === 'string' && sameLink(u, host, path))
  if (typeof text !== 'string') return false
  for (const m of text.matchAll(URL_IN_TEXT)) if (sameLink(m[0], host, path)) return true
  return false
}

/** True when the text tags @tag as a whole handle (any case): never inside @tagx, an email or after a dot. */
export function hasMustTag(text: string, tag: string): boolean {
  const t = typeof tag === 'string' ? tag.trim().replace(/^@/, '') : ''
  if (!/^[A-Za-z0-9_]{1,15}$/.test(t) || typeof text !== 'string') return false
  return new RegExp(`(?<![A-Za-z0-9_@.])@${t}(?![A-Za-z0-9_])`, 'i').test(text)
}

/**
 * Why a post isn't what the booking asked for (null: it is). A reply is under the target, or deeper in the
 * conversation the target started; a quote quotes it, also when it is a reply too, so this reads `refs`, not
 * `kind`. The other formats are the creator's own post or a quote. Asked on the paste, by the sweep, and
 * again before the payout.
 */
function formatError(b: Booking, post: XTweet): string | null {
  if (b.format === 'reply' || b.format === 'quote') {
    const target = b.targetPostId
    const points = (type: 'replied_to' | 'quoted') => post.refs.some((r) => r.type === type && r.id === target)
    const counts = target !== null && post.kind !== 'repost'
    if (b.format === 'reply') return counts && (points('replied_to') || post.conversationId === target) ? null : "That isn't a reply to the post they asked for."
    return counts && points('quoted') ? null : "That isn't a quote of the post they asked for."
  }
  if (post.kind === 'repost') return "Post it yourself. Reposts don't count."
  if (post.kind === 'reply') return 'Post it on your timeline, not as a reply.'
  return null
}

const notFrom = (handle: string) => `That post isn't from @${handle}.`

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
  // Only a paid booking (Review Focus 1): an accepted request has no money held.
  if (b.format === 'call' || b.state !== 'funded' || !b.fundedAt || !b.dueAt) return { error: CANT }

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
  if (post.authorId !== String(c.x_user_id)) return { error: notFrom(String(c.handle)) }
  const wrong = formatError(b, post)
  if (wrong) return { error: wrong }
  // X gives created_at to the second: a post in the same second as the payment counts (M5: funded_at, not the yes).
  const fundedSec = Math.floor(b.fundedAt.getTime() / 1000) * 1000
  if (post.createdAt.getTime() < fundedSec) return { error: 'That post is from before the payment.' }
  if (post.createdAt.getTime() > b.dueAt.getTime()) return { error: 'That post is after the due date.' }
  if (b.link && !hasMustLink(post.text, b.link, post.urls)) return { error: `Add your link: ${shownLink(b.link)}` }
  if (b.mustTag && !hasMustTag(post.text, b.mustTag)) return { error: `Tag @${b.mustTag.replace(/^@/, '')} in the post.` }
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
 * The hourly sweep checks a waiting post link, before it settles the booking: no clock runs first,
 * so the hold's expiry (due + 24h) never voids a post X would confirm. live: it passed and the booking is
 * live with the post's data (store.confirmSubmission, even past the hold). rejected: X definitely refused
 * it (rejectSubmission: the reason is kept, the due clock runs again, and a passed due date gets the one
 * grace while it still gives time). waiting: still can't check, or the booking is busy. none: nothing waits.
 */
export async function verifySubmitted(code: string, deps: Deps = {}): Promise<'live' | 'rejected' | 'waiting' | 'none'> {
  const now = deps.now ?? clockNow()
  const b = await getBooking(code)
  if (!b || b.format === 'call' || b.state !== 'funded' || !b.postSubmittedUrl) return 'none'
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

// ---- the payout re-read (live + 24h) ----

/** A post is re-read at most once in this long, and only a second not_found at least this long after the first refunds. */
export const REREAD_GAP_MS = 10 * 60_000

/**
 * X shows the post. M-2: an earlier not_found is cleared here, even if the settle that follows finds the row
 * busy. `wrong`: it is no longer what they paid for, so it pays nobody. The reason is kept for /admin, and the
 * first time a needs_owner event is written (one per booking), which the sweep turns into one owner alert
 * (notify alertsDue). No state or money moves: a later read that matches pays as usual.
 */
async function recordReread(id: number, wrong: string | null, now: Date): Promise<void> {
  await sql.begin(async (tx) => {
    const [live] = await tx`update bookings set post_gone_at = null, post_reject_reason = ${wrong} where id = ${id} and state = 'live' returning id`
    if (!live || !wrong) return
    await tx`
      insert into booking_events (booking_id, kind, at, data)
      select ${id}, 'needs_owner', ${now}, ${tx.json({ payoutReread: true, reason: wrong })}
      where not exists (select 1 from booking_events where booking_id = ${id} and kind = 'needs_owner' and data ? 'payoutReread')`
  })
}

/**
 * The payout re-read of a live post at flag_by (store.settle calls it outside the row lock, then decides
 * under it). Charged to the post lane. present: X shows the creator's post. gone: X said not_found (or a
 * definite 400/404) now and at least 10 minutes before (post_gone_at). unknown: anything else (X not set up,
 * the cap refused, X unreachable, a first not_found, a read under 10 minutes old, not live, or a post that is
 * no longer the creator's or no longer the format they paid for, which the owner is told of once): no money moves.
 * At most one read per booking per 10 minutes, claimed in the DB before the charge (post_rechecked_at), so
 * two settles at once read once.
 */
export async function rereadPost(b: Booking, deps: Deps = {}): Promise<'present' | 'gone' | 'unknown'> {
  const now = deps.now ?? clockNow()
  if (b.format === 'call' || b.state !== 'live' || !b.postId) return 'unknown'
  const provider = deps.provider ?? getProvider()
  if (provider.ready && !provider.ready()) return 'unknown'
  const [claim] = await sql`
    update bookings set post_rechecked_at = ${now}
    where id = ${b.id} and state = 'live' and post_id = ${b.postId}
      and (post_rechecked_at is null or post_rechecked_at <= ${new Date(now.getTime() - REREAD_GAP_MS)})
    returning post_gone_at, (select x_user_id from creators where id = ${b.creatorId}) as creator_x,
      (select handle from creators where id = ${b.creatorId}) as creator_handle`
  if (!claim) return 'unknown'
  if (!(await chargeX(X_COSTS.postRead, 'post', now))) return 'unknown'

  let gone = false
  try {
    const post = await provider.tweetById(b.postId)
    if (post === 'not_found') gone = true
    else {
      const wrong = post.authorId === String(claim.creator_x) ? formatError(b, post) : notFrom(String(claim.creator_handle))
      await recordReread(b.id, wrong, now)
      if (!wrong) return 'present'
      console.error('payout re-read: the post no longer matches')
      return 'unknown'
    }
  } catch (e) {
    console.error(`payout re-read: x read failed ${e instanceof XApiError ? e.status : e instanceof Error ? e.name : 'unknown'}`)
    if (!definiteXError(e)) return 'unknown'
    gone = true
  }
  if (!gone) return 'unknown'
  const first = claim.post_gone_at as Date | null
  if (first && now.getTime() - first.getTime() >= REREAD_GAP_MS) return 'gone'
  if (!first) await sql`update bookings set post_gone_at = ${now}, post_reject_reason = null where id = ${b.id} and post_gone_at is null`
  return 'unknown'
}

'use server'

import { getSession } from '../../../lib/auth/session'
import { act } from '../../../lib/booking/store'
import { viewFor } from '../../../lib/booking/view'
import { checkPost } from '../../../lib/booking/post-check'
import { approveChange, cancelChange, flagBooking, type Reauthorize } from '../../../lib/booking/change'
import { chainConfig } from '../../../lib/chain/config'
import { makeLimiter } from '../../../lib/rate-limit'

/**
 * The creator's and the founder's actions on /b/<code>. Each one starts with viewFor (which settles first) and goes on only
 * for the booking's creator; act checks the role again under the row lock. Store errors are shown as they are.
 */

type Result = { ok: true } | { error: string }

const SIGN_IN = 'Sign in again.'
const TOO_MANY = 'Too many tries. Wait a minute.'
const WRONG = 'Something went wrong. Try again.'
const NOT_YOURS = "You can't do that on this booking."
const CODE = /^[a-z2-7]{10}$/
const D = 86_400_000

const actLimit = makeLimiter(20, 60_000)
/** Each paste may read X once ($0.005): 10 an hour per creator keeps the $20 cap out of reach. */
const pasteLimit = makeLimiter(10, 3600_000)

function logged(what: string, e: unknown) {
  console.error(`booking: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
}

const done = (r: object): Result => ('error' in r ? { error: String((r as { error: string }).error) } : { ok: true })

export async function acceptAction(code: string): Promise<Result> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!actLimit(s.xUserId)) return { error: TOO_MANY }
  try {
    // Same answer for a stranger and an unknown code: nobody learns whether a booking exists.
    if ((await viewFor(String(code), s))?.role !== 'creator') return { error: NOT_YOURS }
    return done(await act(String(code), { xUserId: s.xUserId }, 'accept'))
  } catch (e) {
    logged('accept', e)
    return { error: WRONG }
  }
}

export async function declineAction(code: string, reason?: string): Promise<Result> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!actLimit(s.xUserId)) return { error: TOO_MANY }
  try {
    if ((await viewFor(String(code), s))?.role !== 'creator') return { error: NOT_YOURS }
    const why = typeof reason === 'string' ? reason.slice(0, 500) : undefined
    return done(await act(String(code), { xUserId: s.xUserId }, 'decline', { reason: why }))
  } catch (e) {
    logged('decline', e)
    return { error: WRONG }
  }
}

/**
 * date: the new due day, YYYY-MM-DD (UTC). The time of day stays the booking's, so "5 days later" is exactly
 * 5 days. price: whole dollars, only when the creator asks for a different one. note: the angle, optional.
 */
export async function changeAction(code: string, input: { date: string; price?: number | null; note?: string }): Promise<Result> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!actLimit(s.xUserId)) return { error: TOO_MANY }
  try {
    const v = await viewFor(String(code), s)
    if (!v || v.role !== 'creator') return { error: NOT_YOURS }
    const due = v.booking.dueAt
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(input?.date ?? ''))
    if (!due || !m) return { error: 'Pick a new date.' }
    const day = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    const dueAt = new Date(day + (due.getTime() % D))
    if (Number.isNaN(dueAt.getTime())) return { error: 'Pick a new date.' }
    let priceCents: number | undefined
    if (input?.price !== undefined && input.price !== null) {
      const p = Number(input.price)
      if (!Number.isFinite(p) || p <= 0 || p > 1_000_000) return { error: 'Pick a price above $0.' }
      priceCents = Math.round(p * 100)
    }
    const note = typeof input?.note === 'string' ? input.note.slice(0, 500) : undefined
    return done(await act(String(code), { xUserId: s.xUserId }, 'change', { dueAt, priceCents, note }))
  } catch (e) {
    logged('change', e)
    return { error: WRONG }
  }
}

/** The creator pastes the link to their post. At most one X read per paste; 10 pastes an hour. */
export async function liveAction(code: string, url: string): Promise<Result> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!pasteLimit(s.xUserId)) return { error: 'Too many tries. Wait an hour.' }
  try {
    const v = await viewFor(String(code), s)
    if (!v || v.role !== 'creator') return { error: NOT_YOURS }
    if (v.confirming) return { error: 'A payment is still confirming. Try again in a moment.' }
    const r = await checkPost(v.booking, String(url ?? ''))
    if ('error' in r) return r
    return done(await act(String(code), { xUserId: s.xUserId }, 'live', { liveUrl: r.url, postId: r.postId, impressions: r.impressions ?? undefined, postText: r.text, postedAt: r.createdAt }))
  } catch (e) {
    logged('live', e)
    return { error: WRONG }
  }
}

// ---- the founder (Task 5) ----

async function asFounder(code: string): Promise<{ xUserId: string } | { error: string }> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!actLimit(s.xUserId)) return { error: TOO_MANY }
  if ((await viewFor(String(code), s))?.role !== 'founder') return { error: NOT_YOURS }
  return { xUserId: s.xUserId }
}

/**
 * Approve the creator's change. Same or lower price: done. Higher: the new payment to sign (then payAction
 * with the signature: the server authorizes it, then voids the old one).
 */
export async function approveChangeAction(code: string): Promise<Result | (Reauthorize & { chainId: number })> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    const r = await approveChange(String(code), f.xUserId)
    return 'reauthorize' in r ? { ...r, chainId: chainConfig().chainId } : r
  } catch (e) {
    logged('approve', e)
    return { error: WRONG }
  }
}

export async function cancelChangeAction(code: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return await cancelChange(String(code), f.xUserId)
  } catch (e) {
    logged('cancel', e)
    return { error: WRONG }
  }
}

export async function flagAction(code: string, note?: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return await flagBooking(String(code), f.xUserId, typeof note === 'string' ? note : undefined)
  } catch (e) {
    logged('flag', e)
    return { error: WRONG }
  }
}

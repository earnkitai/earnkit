'use server'

import { getSession } from '../../../lib/auth/session'
import { act } from '../../../lib/booking/store'
import { viewFor } from '../../../lib/booking/view'
import { pastePost } from '../../../lib/booking/post-check'
import { makeLimiter } from '../../../lib/rate-limit'
import { acceptRequest, bookPerMinute, counterRequest, createRequest, declineRequest, refuseCounter, takeCounter, withdrawRequest, type RequestInput } from '../../../lib/booking/request'
import { TOO_MANY as PAYOUT_TOO_MANY, payoutAllowed } from '../../../lib/payout'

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

const actLimit = makeLimiter(20, 60_000)
/** Each paste may read X once ($0.005): 10 an hour per creator keeps the $20 cap out of reach. */
const pasteLimit = makeLimiter(10, 3600_000)

function logged(what: string, e: unknown) {
  console.error(`booking: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
}

const done = (r: object): Result => ('error' in r ? { error: String((r as { error: string }).error) } : { ok: true })

/** A creator's answer (accept, counter, decline): the session, then viewFor (which settles first), then the rule. */
async function asCreator(code: string, input: { payout?: string } | null = null): Promise<{ xUserId: string } | { error: string }> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!actLimit(s.xUserId)) return { error: TOO_MANY }
  // A name lookup costs RPC calls: the same per-minute cap as the payout sheet, charged only when a wallet is given.
  if (typeof input?.payout === 'string' && input.payout.trim() && !payoutAllowed(s.xUserId)) return { error: PAYOUT_TOO_MANY }
  // Same answer for a stranger and an unknown code: nobody learns whether a booking exists.
  if ((await viewFor(String(code), s))?.role !== 'creator') return { error: NOT_YOURS }
  return { xUserId: s.xUserId }
}

type Answer = { payout?: string; via?: string; email?: string }
const text = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : undefined)
const answerOf = (i: Answer) => ({ payout: text(i?.payout, 120), via: text(i?.via, 10), email: text(i?.email, 254) })

export async function acceptAction(code: string, input: { dueAt: string } & Answer): Promise<Result> {
  try {
    const c = await asCreator(code, input)
    if ('error' in c) return c
    return done(await acceptRequest(String(code), c.xUserId, { dueAt: String(input?.dueAt ?? ''), ...answerOf(input) }))
  } catch (e) {
    logged('accept', e)
    return { error: WRONG }
  }
}

export async function counterAction(code: string, input: { priceCents?: number | null; dueAt?: string | null; note?: string } & Answer): Promise<Result> {
  try {
    const c = await asCreator(code, input)
    if ('error' in c) return c
    const price = typeof input?.priceCents === 'number' ? input.priceCents : null
    const dueAt = typeof input?.dueAt === 'string' && input.dueAt ? input.dueAt : null
    return done(await counterRequest(String(code), c.xUserId, { priceCents: price, dueAt, note: text(input?.note), ...answerOf(input) }))
  } catch (e) {
    logged('counter', e)
    return { error: WRONG }
  }
}

export async function declineAction(code: string, input: { reason: 'not_a_fit' | 'too_much' | 'note'; note?: string }): Promise<Result> {
  try {
    const c = await asCreator(code)
    if ('error' in c) return c
    return done(await declineRequest(String(code), c.xUserId, { reason: input?.reason, note: text(input?.note, 600) }))
  } catch (e) {
    logged('decline', e)
    return { error: WRONG }
  }
}

/**
 * The creator pastes the link to their post. At most one X read per paste; 10 pastes an hour. If X can't be
 * checked now the link is kept and the page says "Got it. We'll confirm your post shortly."
 */
export async function liveAction(code: string, url: string): Promise<Result> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!pasteLimit(s.xUserId)) return { error: 'Too many tries. Wait an hour.' }
  try {
    const v = await viewFor(String(code), s)
    if (!v || v.role !== 'creator') return { error: NOT_YOURS }
    if (v.confirming) return { error: 'A payment is still confirming. Try again in a moment.' }
    return done(await pastePost(v.booking, { xUserId: s.xUserId }, String(url ?? '')))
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

/** v7.2 stub until Task 6: flag takes a reason (FlagReason) there; without one act refuses it. */
export async function flagAction(code: string, note?: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return done(await act(String(code), f, 'flag', { note: typeof note === 'string' ? note.slice(0, 500) : undefined }))
  } catch (e) {
    logged('flag', e)
    return { error: WRONG }
  }
}

/** The founder answers a counter or takes the request back. */
export async function takeCounterAction(code: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return done(await takeCounter(String(code), f.xUserId))
  } catch (e) {
    logged('take counter', e)
    return { error: WRONG }
  }
}

export async function refuseCounterAction(code: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return done(await refuseCounter(String(code), f.xUserId))
  } catch (e) {
    logged('refuse counter', e)
    return { error: WRONG }
  }
}

export async function withdrawAction(code: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return done(await withdrawRequest(String(code), f.xUserId))
  } catch (e) {
    logged('withdraw', e)
    return { error: WRONG }
  }
}

const requestLimit = makeLimiter(bookPerMinute(), 60_000)

/**
 * The founder's request. createRequest checks the format, the creator's rule and the open-request cap again on
 * the server. Errors are logged by name only: never the session, the brief or the link.
 */
export async function requestAction(input: RequestInput): Promise<{ code: string } | { error: string }> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!requestLimit(s.xUserId)) return { error: TOO_MANY }
  try {
    return await createRequest(s.xUserId, input)
  } catch (e) {
    logged('request', e)
    return { error: WRONG }
  }
}

'use server'

import { getSession } from '../../lib/auth/session'
import { isOwner, markTxDropped, ownerRefund, ownerRelease } from '../../lib/booking/admin'
import { deleteWantEmail } from '../../lib/calls/wants'
import { makeLimiter } from '../../lib/rate-limit'

/** The owner's buttons on /admin. Each checks KIT_OWNER_X_IDS again; the store checks the owner role too. */

type Result = { ok: true } | { error: string }
const NOT_YOU = "You can't do that."
const CODE = /^[a-z2-7]{10}$/
const limit = makeLimiter(30, 60_000)

async function owner(): Promise<string | null> {
  const s = await getSession()
  return s && isOwner(s.xUserId) && limit(s.xUserId) ? s.xUserId : null
}

function logged(what: string, e: unknown): Result {
  console.error(`admin: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
  return { error: 'Something went wrong. Try again.' }
}

export async function releaseAction(code: string): Promise<Result> {
  const who = await owner()
  if (!who || !CODE.test(String(code))) return { error: NOT_YOU }
  try {
    return await ownerRelease(String(code), who)
  } catch (e) {
    return logged('release', e)
  }
}

export async function refundAction(code: string): Promise<Result> {
  const who = await owner()
  if (!who || !CODE.test(String(code))) return { error: NOT_YOU }
  try {
    return await ownerRefund(String(code), who)
  } catch (e) {
    return logged('refund', e)
  }
}

export async function droppedAction(nonce: number): Promise<Result> {
  const who = await owner()
  if (!who) return { error: NOT_YOU }
  try {
    return await markTxDropped(Number(nonce), who)
  } catch (e) {
    return logged('dropped', e)
  }
}

/** Someone asked us to forget their email: it goes from every saved search. */
export async function forgetEmailAction(email: string): Promise<Result> {
  const who = await owner()
  if (!who) return { error: NOT_YOU }
  try {
    const r = await deleteWantEmail(who, String(email))
    return 'error' in r ? r : { ok: true }
  } catch (e) {
    return logged('forget email', e)
  }
}

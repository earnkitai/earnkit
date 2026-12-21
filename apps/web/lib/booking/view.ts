import { sql } from '../db'
import { now as clockNow } from '../clock'
import { IN_FLIGHT, txsToResolve } from '../chain/outbox'
import { getBooking, ownerXIds, settle } from './store'
import type { Booking } from './machine'

export type Role = 'creator' | 'founder' | 'owner'
export type BookingView = {
  role: Role
  booking: Booking
  creator: { handle: string; name: string }
  /** site: the founder link's host, without www (null without a link). */
  founder: { handle: string; name: string; site: string | null }
  /** A chain write is in flight (pending_tx, or an outbox row still signed, sent or waiting on the owner). */
  confirming: boolean
}

const CODE = /^[a-z2-7]{10}$/

function siteOf(link: string | null): string | null {
  if (!link) return null
  try {
    return new URL(link).hostname.replace(/^www\./, '') || null
  } catch {
    return null
  }
}

/**
 * Who is looking at /b/<code>, and what they see. The read path: settle first (it never waits; a busy row
 * reads as it stands). Null for anyone who is not the creator, the founder or an owner, and for an unknown
 * code, so the page answers 404 and never says whether a booking exists.
 */
export async function viewFor(code: string, session: { xUserId: string } | null, now: Date = clockNow()): Promise<BookingView | null> {
  if (!session || typeof code !== 'string' || !CODE.test(code)) return null
  // settle throws only for an unknown code; anything else falls back to the row as it stands.
  let b: Booking | null
  try {
    b = await settle(code, now)
  } catch {
    b = await getBooking(code)
  }
  if (!b) return null

  const [me] = await sql`select id from creators where x_user_id = ${session.xUserId}`
  const id = me ? Number(me.id) : null
  const role: Role | null = id === b.creatorId ? 'creator' : id === b.founderId ? 'founder' : ownerXIds().includes(session.xUserId) ? 'owner' : null
  if (!role) return null

  const people = await sql`select id, handle, coalesce(nullif(name, ''), handle) as name from creators where id in (${b.creatorId}, ${b.founderId})`
  const c = people.find((p) => Number(p.id) === b!.creatorId)
  const f = people.find((p) => Number(p.id) === b!.founderId)
  const rows = await txsToResolve(b.id, b.pendingNonce)
  const confirming = b.pendingTx !== null || rows.some((r) => IN_FLIGHT.includes(r.status) || r.status === 'needs_owner')
  return {
    role,
    booking: b,
    creator: { handle: String(c?.handle ?? ''), name: String(c?.name ?? '') },
    founder: { handle: String(f?.handle ?? ''), name: String(f?.name ?? ''), site: siteOf(b.link) },
    confirming,
  }
}

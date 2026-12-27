import { sql } from '../db'
import { now as clockNow } from '../clock'
import { currentChainId } from '../chain/config'
import { ownerXIds, settle } from './store'
import { FINAL_STATES, type BookingState, type Format } from './machine'

/**
 * The two lists on /bookings (v7.2), newest first: "Requests to you" (the creator's side) and "Your requests" (the
 * founder's). Every booking shows, from the first request on. Open ones are settled first (the read path;
 * settle never waits), so a state shown here is the one the booking page would show.
 */

export type ListedBooking = {
  code: string
  format: Format
  state: BookingState
  /** The offer, then the agreed price, in cents (what the person sees first). */
  priceCents: number
  createdAt: Date
  /** The next deadline for this state (null once it is closed or paid). */
  by: Date | null
  /** The other person: the creator on "Your requests", the founder on "Requests to you". */
  person: { handle: string; name: string; avatarUrl: string | null }
}

const MAX = 100

/** The date that matters now: the answer, the pay, the post or the payout deadline. */
export function byDate(state: BookingState, r: { reply_by: Date | null; due_at: Date | null; flag_by: Date | null }): Date | null {
  switch (state) {
    case 'requested':
    case 'countered':
    case 'accepted':
      return r.reply_by
    case 'funded':
      return r.due_at
    case 'live':
    case 'flagged':
      return r.flag_by
    default:
      return null
  }
}

async function rows(xId: string, side: 'creator' | 'founder') {
  const me = side === 'creator' ? sql`b.creator_id` : sql`b.founder_id`
  const other = side === 'creator' ? sql`b.founder_id` : sql`b.creator_id`
  return sql`
    select b.code, b.format, b.state, b.price_cents, b.created_at, b.reply_by, b.due_at, b.flag_by,
      p.handle, coalesce(nullif(p.name, ''), p.handle) as name, p.avatar_url
    from bookings b join creators m on m.id = ${me} join creators p on p.id = ${other}
    where b.chain_id = ${currentChainId()} and m.x_user_id = ${xId}
    order by b.created_at desc limit ${MAX}`
}

async function listFor(xId: string, side: 'creator' | 'founder', now: Date): Promise<ListedBooking[]> {
  const first = await rows(xId, side)
  const open = first.filter((r) => !FINAL_STATES.includes(r.state as BookingState))
  for (const r of open) await settle(String(r.code), now).catch(() => null)
  const list = open.length ? await rows(xId, side) : first
  return list.map((r) => ({
    code: String(r.code),
    format: r.format as Format,
    state: r.state as BookingState,
    priceCents: Number(r.price_cents),
    createdAt: r.created_at,
    by: byDate(r.state as BookingState, { reply_by: r.reply_by, due_at: r.due_at, flag_by: r.flag_by }),
    person: { handle: String(r.handle), name: String(r.name), avatarUrl: (r.avatar_url as string | null) ?? null },
  }))
}

/** Requests this person sent as a founder. */
export const yourRequests = (xId: string, now: Date = clockNow()) => listFor(xId, 'founder', now)
/** Requests sent to this person as a creator. */
export const requestsToYou = (xId: string, now: Date = clockNow()) => listFor(xId, 'creator', now)

/** Home shows "Launching something? Book creators on X." only from this many live creators (owner amendment). */
export const FOUNDER_LINE_MIN = 10

/** Live creators selling posts, not counting owner accounts (KIT_OWNER_X_IDS) or people who only take calls. */
export async function liveCreatorCount(): Promise<number> {
  const owners = ownerXIds()
  const [r] = await sql`select count(*)::int as n from creators where live = true and cardinality(formats_on) > 0 and not (x_user_id = any(${owners}::text[]))`
  return Number(r.n)
}

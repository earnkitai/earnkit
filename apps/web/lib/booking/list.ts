import { sql } from '../db'
import { now as clockNow } from '../clock'
import { currentChainId } from '../chain/config'
import { ownerXIds, settle } from './store'
import { FINAL_STATES, type BookingState, type Format } from './machine'

/**
 * The founder's bookings for /bookings (Task 5), newest first. Open ones are settled first (the read path;
 * settle never waits), so a state shown here is the one the booking page would show. Never-paid bookings
 * (pending, abandoned) are left out: nothing was booked.
 */

export type ListedBooking = {
  code: string
  format: Format
  state: BookingState
  totalCents: number
  createdAt: Date
  creator: { handle: string; name: string; avatarUrl: string | null }
}

const MAX = 100

async function rows(founderXId: string) {
  return sql`
    select b.code, b.format, b.state, b.total_cents, b.created_at, c.handle, coalesce(nullif(c.name, ''), c.handle) as name, c.avatar_url
    from bookings b join creators f on f.id = b.founder_id join creators c on c.id = b.creator_id
    where b.chain_id = ${currentChainId()} and f.x_user_id = ${founderXId} and b.funded_at is not null
    order by b.created_at desc limit ${MAX}`
}

export async function foundersBookings(founderXId: string, now: Date = clockNow()): Promise<ListedBooking[]> {
  const first = await rows(founderXId)
  const open = first.filter((r) => !FINAL_STATES.includes(r.state as BookingState))
  for (const r of open) await settle(String(r.code), now).catch(() => null)
  const list = open.length ? await rows(founderXId) : first
  return list.map((r) => ({
    code: String(r.code),
    format: r.format as Format,
    state: r.state as BookingState,
    totalCents: Number(r.total_cents),
    createdAt: r.created_at,
    creator: { handle: String(r.handle), name: String(r.name), avatarUrl: (r.avatar_url as string | null) ?? null },
  }))
}


/** Home shows "Launching something? Book creators on X." only from this many live creators (owner amendment). */
export const FOUNDER_LINE_MIN = 10

/** Live creators, not counting owner accounts (KIT_OWNER_X_IDS). */
export async function liveCreatorCount(): Promise<number> {
  const owners = ownerXIds()
  const [r] = await sql`select count(*)::int as n from creators where live = true and not (x_user_id = any(${owners}::text[]))`
  return Number(r.n)
}

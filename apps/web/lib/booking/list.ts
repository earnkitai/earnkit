import { sql } from '../db'
import { now as clockNow } from '../clock'
import { currentChainId } from '../chain/config'
import { getBooking, ownerXIds, settle } from './store'
import { FINAL_STATES, type Booking, type BookingState, type Format } from './machine'
import type { CallTopic } from '../formats'
import { callCan, callScreen, firstName, yourTurn } from '../calls/view'
import { turnEnds, type Turn } from '../calls/says'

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
  /** The next deadline for this state (null once it is closed or paid). For a call, the end of whatever is open now. */
  by: Date | null
  /** The other person: the creator on "Your requests", the founder on "Requests to you". */
  person: { handle: string; name: string; avatarUrl: string | null }
  /** The next step is theirs. */
  needsYou: boolean
  /** A call (v8.0): what it is about, and where it is as this side sees it. */
  call: ({ topic: CallTopic | null } & Turn) | null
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

/** Whose turn a post is: the creator answers and posts; the founder answers a counter and pays. */
const postNeeds = (state: BookingState, side: 'creator' | 'founder', posted: boolean): boolean =>
  side === 'creator' ? state === 'requested' || (state === 'funded' && !posted) : state === 'countered' || state === 'accepted'

function callPart(b: Booking, side: 'creator' | 'founder', now: Date, saidFine: boolean, person: { name: string; handle: string }): Pick<ListedBooking, 'needsYou' | 'call' | 'by'> {
  const screen = callScreen(b, side, now, { confirming: b.pendingTx !== null, saidFine, name: { creator: '', founder: '' } })
  const at = b.callAt?.toISOString() ?? null
  const ends = turnEnds(screen, at)
  return {
    needsYou: yourTurn(screen, side, callCan(b, side, now)),
    by: ends ? new Date(ends) : null,
    // total: only for the founder. The person sees their own price.
    call: { topic: b.callTopic ?? null, side, first: firstName(person), price: b.priceCents, total: side === 'founder' ? b.totalCents : null, at, agreed: b.callAgreed === true, screen },
  }
}

async function rows(xId: string, side: 'creator' | 'founder', callsOpen: boolean) {
  const me = side === 'creator' ? sql`b.creator_id` : sql`b.founder_id`
  const other = side === 'creator' ? sql`b.founder_id` : sql`b.creator_id`
  return sql`
    select b.code, b.format, b.state, b.price_cents, b.created_at, b.reply_by, b.due_at, b.flag_by, b.post_submitted_url is not null as posted,
      (b.format = 'call' and b.state = 'live' and exists (select 1 from booking_events e where e.booking_id = b.id and e.kind = 'confirm')) as said_fine,
      p.handle, coalesce(nullif(p.name, ''), p.handle) as name, p.avatar_url
    from bookings b join creators m on m.id = ${me} join creators p on p.id = ${other}
    where b.chain_id = ${currentChainId()} and m.x_user_id = ${xId}
      ${callsOpen ? sql`and b.format = 'call' and b.state <> all(${FINAL_STATES as string[]}::text[])` : sql``}
    order by b.created_at desc limit ${MAX}`
}

async function listFor(xId: string, side: 'creator' | 'founder', now: Date, callsOpen = false): Promise<ListedBooking[]> {
  const first = await rows(xId, side, callsOpen)
  const open = first.filter((r) => !FINAL_STATES.includes(r.state as BookingState))
  for (const r of open) await settle(String(r.code), now).catch(() => null)
  const list = open.length ? await rows(xId, side, callsOpen) : first
  const calls = new Map<string, Booking>()
  for (const r of list) if (r.format === 'call') calls.set(String(r.code), (await getBooking(String(r.code)))!)
  return list.map((r) => ({
    code: String(r.code),
    format: r.format as Format,
    state: r.state as BookingState,
    priceCents: Number(r.price_cents),
    createdAt: r.created_at,
    person: { handle: String(r.handle), name: String(r.name), avatarUrl: (r.avatar_url as string | null) ?? null },
    ...(calls.has(String(r.code)) ? callPart(calls.get(String(r.code))!, side, now, r.said_fine === true, { name: String(r.name), handle: String(r.handle) }) : { needsYou: postNeeds(r.state as BookingState, side, r.posted === true), call: null, by: byDate(r.state as BookingState, { reply_by: r.reply_by, due_at: r.due_at, flag_by: r.flag_by }) }),
  }))
}

/** Requests this person sent as a founder. */
export const yourRequests = (xId: string, now: Date = clockNow()) => listFor(xId, 'founder', now)
/** Requests sent to this person as a creator. */
export const requestsToYou = (xId: string, now: Date = clockNow()) => listFor(xId, 'creator', now)

/** The calls that wait on this person, whichever side they are on, soonest deadline first. For /home. */
export async function callsNeedingYou(xId: string, now: Date = clockNow()): Promise<ListedBooking[]> {
  const [asPerson, asFounder] = await Promise.all([listFor(xId, 'creator', now, true), listFor(xId, 'founder', now, true)])
  return [...asPerson, ...asFounder].filter((b) => b.needsYou).sort(byDeadline)
}

/** Soonest deadline first; one with none goes last. */
export const byDeadline = (a: { by: Date | null }, b: { by: Date | null }): number => (a.by?.getTime() ?? Infinity) - (b.by?.getTime() ?? Infinity)

/** Home shows "Launching something? Book creators on X." only from this many live creators (owner amendment). */
export const FOUNDER_LINE_MIN = 10

/** Live creators selling posts, not counting owner accounts (KIT_OWNER_X_IDS) or people who only take calls. */
export async function liveCreatorCount(): Promise<number> {
  const owners = ownerXIds()
  const [r] = await sql`select count(*)::int as n from creators where live = true and cardinality(formats_on) > 0 and not (x_user_id = any(${owners}::text[]))`
  return Number(r.n)
}

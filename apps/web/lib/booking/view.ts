import { sql } from '../db'
import { now as clockNow } from '../clock'
import { IN_FLIGHT, txsToResolve } from '../chain/outbox'
import { getBooking, ownerXIds, settle } from './store'
import type { Booking, Counter } from './machine'

export type Role = 'creator' | 'founder' | 'owner'
export type BookingView = {
  role: Role
  booking: Booking
  creator: { handle: string; name: string; avatarUrl: string | null }
  founder: { handle: string; name: string; avatarUrl: string | null; bio: string | null }
  /** What the creator won't do (their own words), shown on the request; null when blank. */
  wontDo: string | null
  /** What the founder asked for in the post: a link to include and a handle to tag. */
  mustHaves: { link: string | null; tag: string | null }
  /** The creator's one counter, when there is one. */
  counter: Counter | null
  /** The creator has a payout wallet saved (so Accept needs no wallet step). Only for the creator's own view. */
  payoutSaved: boolean
  /** A chain write is in flight (pending_tx, or an outbox row still signed, sent or waiting on the owner). */
  confirming: boolean
  /** Released with a write still open (the remainder void), or a write waiting on the owner: money is safe, EarnKit finishes. */
  finishing: boolean
  /** When the oldest open write started (null when nothing is open). */
  confirmingSince: Date | null
  /** A waiting post link ran out its hold before X could confirm it (a submission_expired event). */
  submissionExpired: boolean
  /** How the creator's payout address was picked: 'base' (Base Account) or 'wallet' (their own); null when unknown. */
  payoutVia: 'base' | 'wallet' | null
  /** 'base' only when today's payout address is still the one this booking pays, so a later change never relabels it. */
  paidVia: 'base' | 'wallet'
  /** A call whose person said it went fine: kept as an event only, so the page asks them once. Never told to the founder. */
  saidFine: boolean
}

const CODE = /^[a-z2-7]{10}$/

/** The line shown while finishing: "Paid." only when the booking really is released. */
export function finishingLine(state: Booking['state']): string {
  return state === 'released' ? 'Paid. EarnKit is finishing up.' : 'EarnKit is finishing up. Nothing for you to do.'
}

/**
 * Who is looking at /b/<code>, and what they see. The role is checked first, on the row as it stands (M5): a
 * stranger never triggers a settle (no chain reads or writes on their request). Then the read path: settle
 * (it never waits; a busy row reads as it stands). Null for anyone who is not the creator, the founder or an
 * owner, and for an unknown code, so the page answers 404 and never says whether a booking exists.
 */
export async function viewFor(code: string, session: { xUserId: string } | null, now: Date = clockNow()): Promise<BookingView | null> {
  if (!session || typeof code !== 'string' || !CODE.test(code)) return null
  const found = await getBooking(code)
  if (!found) return null
  const [me] = await sql`select id from creators where x_user_id = ${session.xUserId}`
  const id = me ? Number(me.id) : null
  const role: Role | null = id === found.creatorId ? 'creator' : id === found.founderId ? 'founder' : ownerXIds().includes(session.xUserId) ? 'owner' : null
  if (!role) return null

  // settle throws only for an unknown code; anything else falls back to the row as it stands.
  let b: Booking | null
  try {
    b = await settle(code, now)
  } catch {
    b = await getBooking(code)
  }
  if (!b) return null

  const people = await sql`select id, handle, coalesce(nullif(name, ''), handle) as name, avatar_url, bio, payout_via, payout_address, wont_do from creators where id in (${b.creatorId}, ${b.founderId})`
  const c = people.find((p) => Number(p.id) === b!.creatorId)
  const f = people.find((p) => Number(p.id) === b!.founderId)
  const rows = await txsToResolve(b.id, b.pendingNonce)
  const open = rows.filter((r) => IN_FLIGHT.includes(r.status) || r.status === 'needs_owner')
  const confirming = b.pendingTx !== null || open.length > 0
  const finishing = confirming && (b.state === 'released' || open.some((r) => r.status === 'needs_owner'))
  const starts = open.map((r) => r.sentAt.getTime())
  // A hash-less retry has no outbox row: the row's last update is when it was queued.
  if (b.pendingTx !== null && b.pendingNonce === null) starts.push(b.updatedAt.getTime())
  const confirmingSince = confirming && starts.length ? new Date(Math.min(...starts)) : confirming ? b.updatedAt : null
  const [expired] = b.state === 'missed' ? await sql`select 1 from booking_events where booking_id = ${b.id} and kind = 'submission_expired' limit 1` : []
  const [fine] = role === 'creator' && b.format === 'call' && b.state === 'live' ? await sql`select 1 from booking_events where booking_id = ${b.id} and kind = 'confirm' limit 1` : []
  const via = c?.payout_via
  return {
    role,
    booking: b,
    creator: { handle: String(c?.handle ?? ''), name: String(c?.name ?? ''), avatarUrl: (c?.avatar_url as string | null) ?? null },
    founder: { handle: String(f?.handle ?? ''), name: String(f?.name ?? ''), avatarUrl: (f?.avatar_url as string | null) ?? null, bio: (f?.bio as string | null) ?? null },
    wontDo: (c?.wont_do as string | null) || null,
    mustHaves: { link: b.link, tag: b.mustTag },
    counter: b.counter,
    payoutSaved: role === 'creator' && !!c?.payout_address,
    confirming,
    finishing,
    confirmingSince,
    submissionExpired: !!expired,
    payoutVia: via === 'base' || via === 'wallet' ? via : null,
    paidVia: via === 'base' && !!b.receiver && String(c?.payout_address ?? '').toLowerCase() === b.receiver.toLowerCase() ? 'base' : 'wallet',
    saidFine: !!fine,
  }
}

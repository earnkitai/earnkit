import { sql } from '../db'
import { now as clockNow } from '../clock'
import { getBooking } from './store'
import type { Booking, Format } from './machine'
import { chainConfig } from '../chain/config'
import { basescanTx } from '../share'

/**
 * What /b/<code> shows someone who is not a party (signed out, or signed in as anyone else) (v7.3): the
 * receipt of any released booking, or for an offer to a creator who isn't on EarnKit, the teaser. Built from the stored row only: no settle, so no chain read or write
 * and no X read on a stranger's request. It never carries the brief, the must-haves, a counter or a decline
 * reason. Null means there is no public view (the page then asks for sign-in or answers 404).
 */
export type PublicView =
  | {
      kind: 'teaser'
      code: string
      founder: { handle: string; name: string; avatarUrl: string | null }
      creatorHandle: string
      format: Format
      priceCents: number
      preferredAt: Date | null
    }
  | { kind: 'ended' }
  | {
      kind: 'receipt'
      code: string
      creator: { handle: string; name: string; avatarUrl: string | null }
      founder: { handle: string; name: string }
      format: Format
      /** What the creator got: the agreed price, no fee. */
      paidCents: number
      postUrl: string | null
      basescan: string | null
    }

export type Receipt = Extract<PublicView, { kind: 'receipt' }>

const CODE = /^[a-z2-7]{10}$/

export async function publicViewFor(code: string, now: Date = clockNow()): Promise<PublicView | null> {
  if (typeof code !== 'string' || !CODE.test(code)) return null
  const b = await getBooking(code)
  // A call is between two people: no public view of it, paid or not (v8.0).
  if (!b || b.format === 'call') return null
  if (b.state === 'released') return receiptOf(b)
  if (!b.unclaimed) return null
  // An open offer is one still waiting on the creator. Past its reply time it has ended, even before the
  // sweep moves the row (this read never settles it).
  const open = (b.state === 'requested' || b.state === 'countered') && !!b.replyBy && now.getTime() < b.replyBy.getTime()
  if (!open) return { kind: 'ended' }
  const { c, f } = await parties(b)
  if (!c || !f) return null
  return {
    kind: 'teaser',
    code: b.code,
    founder: { handle: String(f.handle), name: String(f.name), avatarUrl: (f.avatar_url as string | null) ?? null },
    creatorHandle: String(c.handle),
    format: b.format,
    priceCents: b.priceCents,
    preferredAt: b.preferredAt,
  }
}

async function parties(b: Booking) {
  const people = await sql`select id, handle, coalesce(nullif(name, ''), handle) as name, avatar_url from creators where id in (${b.creatorId}, ${b.founderId})`
  return { c: people.find((p) => Number(p.id) === b.creatorId), f: people.find((p) => Number(p.id) === b.founderId) }
}

/** The public receipt of a released booking, built field by field (an allowlist: never the brief or the must-haves). */
async function receiptOf(b: Booking): Promise<Receipt | null> {
  const { c, f } = await parties(b)
  if (!c || !f) return null
  return {
    kind: 'receipt',
    code: b.code,
    creator: { handle: String(c.handle), name: String(c.name), avatarUrl: (c.avatar_url as string | null) ?? null },
    founder: { handle: String(f.handle), name: String(f.name) },
    format: b.format,
    paidCents: b.priceCents,
    postUrl: b.liveUrl,
    basescan: basescanTx(b.captureTx, chainConfig().chain),
  }
}

/** The receipt for the OG card, or null for anything not released (the card is then the site card). */
export async function receiptFor(code: string): Promise<Receipt | null> {
  if (typeof code !== 'string' || !CODE.test(code)) return null
  const b = await getBooking(code)
  return b && b.format !== 'call' && b.state === 'released' ? receiptOf(b) : null
}

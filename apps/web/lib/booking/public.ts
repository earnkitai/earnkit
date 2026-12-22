import { sql } from '../db'
import { now as clockNow } from '../clock'
import { getBooking } from './store'
import type { Format } from './machine'

/**
 * What /b/<code> shows someone who is not a party (signed out, or signed in as anyone else) for an offer to a
 * creator who isn't on EarnKit (v7.3). Built from the stored row only: no settle, so no chain read or write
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

const CODE = /^[a-z2-7]{10}$/

export async function publicViewFor(code: string, now: Date = clockNow()): Promise<PublicView | null> {
  if (typeof code !== 'string' || !CODE.test(code)) return null
  const b = await getBooking(code)
  if (!b || !b.unclaimed) return null
  // An open offer is one still waiting on the creator. Past its reply time it has ended, even before the
  // sweep moves the row (this read never settles it).
  const open = (b.state === 'requested' || b.state === 'countered') && !!b.replyBy && now.getTime() < b.replyBy.getTime()
  if (!open) return b.state === 'released' ? null : { kind: 'ended' }
  const people = await sql`select id, handle, coalesce(nullif(name, ''), handle) as name, avatar_url from creators where id in (${b.creatorId}, ${b.founderId})`
  const c = people.find((p) => Number(p.id) === b.creatorId)
  const f = people.find((p) => Number(p.id) === b.founderId)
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

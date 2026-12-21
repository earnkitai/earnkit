/**
 * One line per notification kind (Task 6). Short, money first where money moves, no em dash, no emoji.
 * Task 9 builds emails and the bell from these lines; `to` says who the line is for.
 */

export const NOTIFY_KINDS = ['booked', 'accepted', 'change', 'change_answered', 'declined', 'live', 'released', 'refunded', 'flagged_owner'] as const
export type NotifyKind = (typeof NOTIFY_KINDS)[number]
export type Audience = 'creator' | 'founder' | 'owner'

/** What a line reads from the booking (a Booking fits). */
export type NoticeBooking = {
  format: 'post' | 'video' | 'podcast'
  state: string
  priceCents: number
  totalCents: number
  replyBy: Date | null
  dueAt: Date | null
  flagBy: Date | null
  change: { dueAt: string; priceCents: number | null; totalCents: number | null; answer: 'approved' | 'cancelled' | null } | null
}

export type NoticeContext = { booking: NoticeBooking; founder: string; creator: string }

const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const FORMAT = { post: 'post', video: 'video', podcast: 'podcast' } as const

const REFUND_WHY: Record<string, (c: NoticeContext) => string> = {
  refunded: () => ', after a review.',
  expired: (c) => `. ${c.creator} didn't answer in time.`,
  missed: () => '. The due date passed.',
  cancelled: () => '. The change was not approved.',
  declined: (c) => `. ${c.creator} declined.`,
}

/** The one line for `kind`, and who it is for. */
export function noticeLine(kind: NotifyKind, c: NoticeContext): { to: Audience; line: string } {
  const b = c.booking
  const f = FORMAT[b.format]
  const price = money(b.priceCents)
  const total = money(b.totalCents)
  switch (kind) {
    case 'booked':
      return { to: 'creator', line: `${c.founder} booked you for a ${f}. ${price}, funded.` }
    case 'accepted':
      return { to: 'founder', line: `${total} held. ${c.creator} accepted your ${f}${b.dueAt ? `, live by ${day(b.dueAt)}` : ''}.` }
    case 'change': {
      const by = b.replyBy ? ` Answer by ${day(b.replyBy)}.` : ''
      const t = b.change?.totalCents
      if (t !== null && t !== undefined && t !== b.totalCents) return { to: 'founder', line: `${money(t)} instead of ${total}. ${c.creator} wants a change.${by}` }
      return { to: 'founder', line: `${total} held. ${c.creator} wants a new date.${by}` }
    }
    case 'change_answered':
      if (b.change?.answer === 'cancelled') return { to: 'creator', line: `${total} back to ${c.founder}. They did not take the change.` }
      return { to: 'creator', line: `${price} ${f}: ${c.founder} approved your change.` }
    case 'declined':
      return { to: 'founder', line: `${total} back to you. ${c.creator} declined the ${f}.` }
    case 'live':
      return { to: 'founder', line: `${price} to ${c.creator}${b.flagBy ? ` on ${day(b.flagBy)}` : ''}. The ${f} is live.` }
    case 'released':
      return { to: 'creator', line: `${price} is yours. Paid in USDC on Base.` }
    case 'refunded':
      return { to: 'founder', line: `${total} back to you${(REFUND_WHY[b.state] ?? (() => '.'))(c)}` }
    case 'flagged_owner':
      return { to: 'owner', line: `${total} on hold. ${c.founder} flagged the ${f} by ${c.creator}.` }
  }
}

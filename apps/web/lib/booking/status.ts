import type { BookingState, Format } from './machine'

export type StatusLabel = 'Requested' | 'Accepted' | 'Locked' | 'Live' | 'Scheduled' | 'Paid' | 'Refunded' | 'Flagged' | 'Closed'
export type Status = { label: StatusLabel; step: 0 | 1 | 2 | 3 | 4; money: 'none' | 'held' | 'paid' | 'refunded' }

/**
 * What a person sees for a state: one word, its step on the Requested, Accepted, Locked, Live, Paid track,
 * and where the money is. A counter is still a request; a request that ended with no money is Closed.
 * A call (v8.0) with a time picked is Scheduled, never Live.
 */
export function statusOf(state: BookingState, format: Format = 'post'): Status {
  switch (state) {
    case 'requested':
    case 'countered':
      return { label: 'Requested', step: 0, money: 'none' }
    case 'accepted':
      return { label: 'Accepted', step: 1, money: 'none' }
    case 'funded':
      return { label: 'Locked', step: 2, money: 'held' }
    case 'live':
      return { label: format === 'call' ? 'Scheduled' : 'Live', step: 3, money: 'held' }
    case 'flagged':
      return { label: 'Flagged', step: 3, money: 'held' }
    case 'released':
      return { label: 'Paid', step: 4, money: 'paid' }
    case 'missed':
    case 'refunded':
      return { label: 'Refunded', step: 4, money: 'refunded' }
    case 'declined':
    case 'expired':
    case 'lapsed':
    case 'cancelled':
      return { label: 'Closed', step: 0, money: 'none' }
  }
}

/**
 * The line on an expired request: the reply window it had (7 days for an offer to someone not on EarnKit,
 * else 72 hours). `who` names the creator for the founder; null is the creator's own view.
 */
export function noAnswerLine(unclaimed: boolean, who: string | null): string {
  const window = unclaimed ? '7 days' : '72 hours'
  return who ? `${who} didn't answer in ${window}. Nothing was charged.` : `There was no answer in ${window}. Nothing was charged.`
}

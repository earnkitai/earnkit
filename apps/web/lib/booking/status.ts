import type { BookingState } from './machine'

export type StatusLabel = 'Requested' | 'Accepted' | 'Locked' | 'Live' | 'Paid' | 'Refunded' | 'Flagged' | 'Closed'
export type Status = { label: StatusLabel; step: 0 | 1 | 2 | 3 | 4; money: 'none' | 'held' | 'paid' | 'refunded' }

/**
 * What a person sees for a state: one word, its step on the Requested, Accepted, Locked, Live, Paid track,
 * and where the money is. A counter is still a request; a request that ended with no money is Closed.
 */
export function statusOf(state: BookingState): Status {
  switch (state) {
    case 'requested':
    case 'countered':
      return { label: 'Requested', step: 0, money: 'none' }
    case 'accepted':
      return { label: 'Accepted', step: 1, money: 'none' }
    case 'funded':
      return { label: 'Locked', step: 2, money: 'held' }
    case 'live':
      return { label: 'Live', step: 3, money: 'held' }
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

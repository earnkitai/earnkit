/**
 * What a person can be paid for. A reply and a quote post are for a founder's post on X (v7.4). A call is a 15 minute
 * video call (v8.0): it is sold on its own (creators.call_on), so it is never in FORMATS_ON_SALE or formats_on.
 */
export type Format = 'post' | 'video' | 'podcast' | 'reply' | 'quote' | 'call'

/** What the founder pays on top of the price, and the cap the escrow puts on the fee, both in basis points. */
export type FeeRule = { feeBps: number; maxFeeBps: number }

/**
 * The one fee rule. feeBps is of the price, maxFeeBps is of the total (what the escrow checks): a call is 25% on
 * top, which is 20% of the total; everything else is 10% on top under a 10% cap.
 */
export function feeRule(format: Format): FeeRule {
  return format === 'call' ? { feeBps: 2500, maxFeeBps: 2000 } : { feeBps: 1000, maxFeeBps: 1000 }
}

/** What a call can be about: a person picks theirs (creators.call_for), a booking has one (bookings.call_topic). */
export const CALL_TOPICS = ['pitch', 'feedback', 'advice', 'hiring', 'partnerships'] as const
export type CallTopic = (typeof CALL_TOPICS)[number]
/** What a person who takes calls is (creators.call_roles, one or two). */
export const CALL_ROLES = ['founder', 'operator', 'investor', 'engineer', 'designer', 'marketer', 'creator'] as const
export type CallRole = (typeof CALL_ROLES)[number]
/** What they don't take calls for (creators.call_not_for). */
export const CALL_NOT_FOR = ['fundraising', 'jobs', 'agency', 'tokens', 'intros'] as const
export type CallNotFor = (typeof CALL_NOT_FOR)[number]
/** What Not for starts with, given the roles picked. Only a starting point for the form: they can untick it. */
export const presetNotFor = (roles: readonly string[]): CallNotFor[] => (roles.includes('investor') ? ['fundraising'] : [])
/** The lowest price of a call, in whole dollars. */
export const MIN_CALL_PRICE = 50
/** The longest note a founder may send with a call request. */
export const MAX_CALL_BRIEF = 280

/**
 * The formats on sale, in page order: every list, price and offer reads this. Reply is built but off, because X has
 * no Paid partnership label on replies; to turn it on, add it here and write a formats_on migration.
 */
export const FORMATS_ON_SALE = ['post', 'video', 'quote', 'podcast'] as const satisfies readonly Format[]
export type SaleFormat = (typeof FORMATS_ON_SALE)[number]

/** What a founder may offer someone not on EarnKit (v7.3): everything on sale but a podcast. */
export const UNCLAIMED_FORMATS: readonly SaleFormat[] = FORMATS_ON_SALE.filter((f) => f !== 'podcast')

/** The word for one, after "a": "a quote post". Never a bare "quote", which reads as a price. */
export const NOUN: Record<Format, string> = { post: 'post', video: 'video', quote: 'quote post', reply: 'reply', podcast: 'podcast mention', call: 'call' }

/** ["a", "b", "c"] to "a, b or c". */
export const orList = (words: string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`)

/** "post, video, quote post or podcast mention", for the "Book a ..." lines. */
export const SOLD_WORDS = orList(FORMATS_ON_SALE.map((f) => NOUN[f]))

/** The formats made for a founder's post: the field's label, and the line when its link is missing or not a post. */
export const TARGET: Partial<Record<Format, { label: string; missing: string }>> = {
  quote: { label: 'Post to quote', missing: 'Paste the link to the post you want them to quote.' },
  reply: { label: 'Post to reply to', missing: 'Paste the link to the post you want them to reply to.' },
}

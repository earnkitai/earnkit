/** The five things a creator can be paid for. A reply and a quote post are for a founder's post on X (v7.4). */
export type Format = 'post' | 'video' | 'podcast' | 'reply' | 'quote'

/**
 * The formats on sale, in page order: every list, price and offer reads this. Reply is built but off, because X has
 * no Paid partnership label on replies; to turn it on, add it here and write a formats_on migration.
 */
export const FORMATS_ON_SALE = ['post', 'video', 'quote', 'podcast'] as const satisfies readonly Format[]
export type SaleFormat = (typeof FORMATS_ON_SALE)[number]

/** What a founder may offer someone not on EarnKit (v7.3): everything on sale but a podcast. */
export const UNCLAIMED_FORMATS: readonly SaleFormat[] = FORMATS_ON_SALE.filter((f) => f !== 'podcast')

/** The word for one, after "a": "a quote post". Never a bare "quote", which reads as a price. */
export const NOUN: Record<Format, string> = { post: 'post', video: 'video', quote: 'quote post', reply: 'reply', podcast: 'podcast mention' }

/** ["a", "b", "c"] to "a, b or c". */
export const orList = (words: string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`)

/** "post, video, quote post or podcast mention", for the "Book a ..." lines. */
export const SOLD_WORDS = orList(FORMATS_ON_SALE.map((f) => NOUN[f]))

/** The formats made for a founder's post: the field's label, and the line when its link is missing or not a post. */
export const TARGET: Partial<Record<Format, { label: string; missing: string }>> = {
  quote: { label: 'Post to quote', missing: 'Paste the link to the post you want them to quote.' },
  reply: { label: 'Post to reply to', missing: 'Paste the link to the post you want them to reply to.' },
}

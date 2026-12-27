import { money } from './money'
import type { Format } from './booking/machine'

/**
 * The share moments (v7.3): x.com intent links the person clicks themselves. EarnKit never posts.
 * Copy is fixed by the design: money first, no emojis, no em dashes.
 */

const INTENT = 'https://x.com/intent/post?text='

/** "https://earnkit.com" -> "earnkit.com": the link as people read it in a post. */
export function siteHost(site: string): string {
  return new URL(site).host
}

/** The tx on Basescan for the running chain, or null when there is no full tx hash. */
export function basescanTx(tx: string | null, chain: 'base' | 'base-sepolia'): string | null {
  if (!tx || !/^0x[0-9a-fA-F]{64}$/.test(tx)) return null
  return `${chain === 'base' ? 'https://basescan.org' : 'https://sepolia.basescan.org'}/tx/${tx}`
}

const OFFER_WORDS: Record<Format, string> = { post: 'a post on X', video: 'a video', podcast: 'a podcast mention', quote: 'a quote post on X', reply: 'a reply on X', call: 'a call' }
const PAYOUT_WORDS: Record<Format, string> = { post: 'one post on X', video: 'one video', podcast: 'one podcast mention', quote: 'one quote post on X', reply: 'one reply on X', call: 'one call' }

const link = (site: string, code: string) => `${siteHost(site)}/b/${code}`

/** The founder's offer post: "Offering @maya_builds $150 for a post on X. Paid in USDC on Base 24h after it's live. earnkit.com/b/CODE". */
export function offerIntent(p: { handle: string; priceCents: number; format: Format; code: string; site: string }): string {
  const text = `Offering @${p.handle} ${money(p.priceCents)} for ${OFFER_WORDS[p.format]}. Paid in USDC on Base 24h after it's live. ${link(p.site, p.code)}`
  return INTENT + encodeURIComponent(text)
}

/** The creator's payout post: "Got paid $150 for one post on X. Paid in USDC on Base: <basescan> earnkit.com/b/CODE". */
export function payoutIntent(p: { priceCents: number; format: Format; code: string; site: string; basescan: string }): string {
  const text = `Got paid ${money(p.priceCents)} for ${PAYOUT_WORDS[p.format]}. Paid in USDC on Base: ${p.basescan} ${link(p.site, p.code)}`
  return INTENT + encodeURIComponent(text)
}

import type { Format } from './booking/machine'
import { WORTH } from './worth/config'

export const MAX_PRICE = 100_000

export type PriceSet = Record<Format, number>

/** The lowest price per format: post, video and podcast $20, a quote post $10, a reply $5. */
export const FORMAT_FLOOR: Record<Format, number> = {
  post: WORTH.minPostPrice,
  video: WORTH.minPostPrice,
  podcast: WORTH.minPostPrice,
  quote: WORTH.minQuotePrice,
  reply: WORTH.minReplyPrice,
}

/** Whole dollars between the format's floor and $100,000. Anything unreadable becomes the floor. */
export function clampPrice(format: Format, n: number): number {
  const floor = FORMAT_FLOOR[format]
  if (!Number.isFinite(n)) return floor
  return Math.min(MAX_PRICE, Math.max(floor, Math.round(n)))
}

/** The niceRound step for a value: $5 under 100, $10 under 1000, $50 from 1000. */
function stepFor(n: number): number {
  return n < 100 ? 5 : n < 1000 ? 10 : 50
}

/** Next step up, snapped to the step grid. */
export function stepUp(format: Format, n: number): number {
  const v = clampPrice(format, n)
  const s = stepFor(v)
  return clampPrice(format, (Math.floor(v / s) + 1) * s)
}

/** Next step down, snapped to the grid of the value just below (so 100 goes to 95, 1000 to 990). */
export function stepDown(format: Format, n: number): number {
  const v = clampPrice(format, n)
  const s = stepFor(v - 1)
  return clampPrice(format, (Math.ceil(v / s) - 1) * s)
}

export function clampPrices(p: PriceSet): PriceSet {
  return {
    post: clampPrice('post', p.post),
    video: clampPrice('video', p.video),
    podcast: clampPrice('podcast', p.podcast),
    quote: clampPrice('quote', p.quote),
    reply: clampPrice('reply', p.reply),
  }
}

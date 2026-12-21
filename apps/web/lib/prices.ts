import { WORTH } from './worth/config'

export const MAX_PRICE = 100_000

export type PriceSet = { post: number; video: number; podcast: number }

/** Whole dollars between the minimum post price ($20) and $100,000. Anything unreadable becomes $20. */
export function clampPrice(n: number): number {
  if (!Number.isFinite(n)) return WORTH.minPostPrice
  return Math.min(MAX_PRICE, Math.max(WORTH.minPostPrice, Math.round(n)))
}

/** The niceRound step for a value: $5 under 100, $10 under 1000, $50 from 1000. */
function stepFor(n: number): number {
  return n < 100 ? 5 : n < 1000 ? 10 : 50
}

/** Next step up, snapped to the step grid. */
export function stepUp(n: number): number {
  const v = clampPrice(n)
  const s = stepFor(v)
  return clampPrice((Math.floor(v / s) + 1) * s)
}

/** Next step down, snapped to the grid of the value just below (so 100 goes to 95, 1000 to 990). */
export function stepDown(n: number): number {
  const v = clampPrice(n)
  const s = stepFor(v - 1)
  return clampPrice((Math.ceil(v / s) - 1) * s)
}

export function clampPrices(p: PriceSet): PriceSet {
  return { post: clampPrice(p.post), video: clampPrice(p.video), podcast: clampPrice(p.podcast) }
}

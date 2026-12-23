import { FORMATS_ON_SALE, type Format, type SaleFormat } from './formats'
import { WORTH } from './worth/config'

export const MAX_PRICE = 100_000

/** A price for each format on sale. */
export type PriceSet = Record<SaleFormat, number>
/** Prices as a form sends them: any may be missing. */
export type PriceInput = Partial<Record<Format, number | null>>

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

/** The price step for a value: $5 under 100, $10 under 1000, $50 from 1000. */
function stepFor(n: number): number {
  return n < 100 ? 5 : n < 1000 ? 10 : 50
}

/** Rounded to that step. */
export function niceRound(n: number): number {
  const s = stepFor(n)
  return Math.round(n / s) * s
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

/**
 * Prices from a form, clamped. A price that isn't there is left out, so the caller keeps the stored one (never the
 * floor); a format not on sale is dropped.
 */
export function clampPrices(p: PriceInput): Partial<Record<Format, number>> {
  const out: Partial<Record<Format, number>> = {}
  for (const f of FORMATS_ON_SALE) if (p?.[f] != null) out[f] = clampPrice(f, Number(p[f]))
  return out
}

/**
 * The prices on sale from a creators row (price_post, price_quote, ...). An unset one is its default from reach,
 * except the quote post: half the post price shown (stored or from reach), rounded, never under its floor.
 */
export function pricesFromRow(row: Record<string, unknown>, defaults: PriceSet): PriceSet {
  const stored = (f: SaleFormat) => row[`price_${f}`] as number | null | undefined
  const out = Object.fromEntries(FORMATS_ON_SALE.map((f) => [f, stored(f) ?? defaults[f]])) as PriceSet
  out.quote = stored('quote') ?? clampPrice('quote', niceRound(out.post * WORTH.quoteMultiplier))
  return out
}

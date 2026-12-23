import { rangeWords } from './worth/worth'
import { FORMATS_ON_SALE, type Format, type SaleFormat } from './formats'
import type { PriceSet } from './prices'

const INFO: Record<Format, { label: string; description: string }> = {
  post: { label: 'Post', description: 'A post on their timeline' },
  video: { label: 'Video', description: 'Records and posts a video' },
  quote: { label: 'Quote post', description: 'A quote of your post, with their take' },
  reply: { label: 'Reply', description: 'A reply under your post' },
  podcast: { label: 'Podcast or Space', description: 'A mention on their show' },
}

/** The formats on sale, in page order, as the pages show them. Icons live in app/ui/booking/format.ts. */
export const FORMATS: { key: SaleFormat; label: string; description: string }[] = FORMATS_ON_SALE.map((key) => ({ key, ...INFO[key] }))

export type CreatorRoute = { rewrite: string } | { redirect: string } | null

/**
 * The proxy's rule for creator pages: /@handle (and anything under it) is served by /u/handle;
 * the bare /u/handle redirects to /@handle so there is one public URL. /u/handle/opengraph-image
 * stays reachable as is.
 */
export function creatorRoute(pathname: string): CreatorRoute {
  const at = pathname.match(/^\/(?:@|%40)([^/]+)(\/.*)?$/i)
  if (at) return { rewrite: `/u/${at[1]}${at[2] ?? ''}` }
  const u = pathname.match(/^\/u\/([^/]+)\/?$/)
  if (u) return { redirect: `/@${u[1]}` }
  return null
}

/** 0.0312 to "3.1%". Null when there is no number to show. */
export function formatEngagement(e: number | null | undefined): string | null {
  if (e == null || !Number.isFinite(e)) return null
  return `${(e * 100).toFixed(1)}%`
}

/** The first non-empty line of a bio. */
export function bioLine(bio: string | null | undefined): string | null {
  if (!bio) return null
  const line = bio.split('\n').map((l) => l.trim()).find(Boolean)
  return line ?? null
}

/** The `book` search param, when it names a format on sale. */
export function bookFormat(v: unknown): SaleFormat | null {
  return FORMATS.some((f) => f.key === v) ? (v as SaleFormat) : null
}

/** One-tap X post that tags the creator and links their page. EarnKit never posts. */
export function inviteHref(handle: string, low: number, high: number, site: string): string {
  const text = `@${handle} a post from you is worth ${rangeWords({ low, high })}. Get booked for it: ${site}/@${handle}`
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}`
}

/** schema.org ProfilePage > Person with an offer per format. */
export function creatorJsonLd(
  c: { handle: string; name: string; avatarUrl: string | null; prices: PriceSet; formats?: Format[] },
  site: string,
): object {
  const url = `${site}/@${c.handle}`
  return {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    url,
    mainEntity: {
      '@type': 'Person',
      name: c.name,
      alternateName: `@${c.handle}`,
      sameAs: `https://x.com/${c.handle}`,
      url,
      ...(c.avatarUrl ? { image: c.avatarUrl } : {}),
      makesOffer: FORMATS.filter((f) => !c.formats || c.formats.includes(f.key)).map((f) => ({
        '@type': 'Offer',
        name: f.label,
        description: f.description,
        price: c.prices[f.key],
        priceCurrency: 'USD',
        url: `${url}?book=${f.key}`,
      })),
    },
  }
}

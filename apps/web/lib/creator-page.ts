import { FORMATS_ON_SALE, type Format, type SaleFormat } from './formats'
import type { PriceSet } from './prices'
import type { PublicCall } from './calls/profile'

const INFO: Record<Format, { label: string; description: string }> = {
  post: { label: 'Post', description: 'A post on their timeline' },
  video: { label: 'Video', description: 'Records and posts a video' },
  quote: { label: 'Quote post', description: 'A quote of your post, with their take' },
  reply: { label: 'Reply', description: 'A reply under your post' },
  podcast: { label: 'Podcast or Space', description: 'A mention on their show' },
  call: { label: 'Call', description: 'A 15 minute video call' },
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

/**
 * What /@handle is: their posts, with a call as one more row when they take them (v8.3.1); only calls, for someone who does
 * no posts; or the page of someone who turned calls off and does no posts.
 */
export function pageKind(c: { call: PublicCall | null; callsOff: boolean; formats: SaleFormat[] }): 'calls' | 'posts' | 'calls_off' {
  if (c.formats.length > 0) return 'posts'
  return c.call ? 'calls' : c.callsOff ? 'calls_off' : 'posts'
}

/** What their page offers today: while intros are on (open false) nobody asks for a new call, so to a visitor they are not taking any. */
export const offered = <C extends { call: PublicCall | null; callsOff: boolean }>(c: C, open: boolean): C => (open || !c.call ? c : { ...c, call: null, callsOff: true })

/** schema.org ProfilePage > Person with an offer for a call and one per format. */
export function creatorJsonLd(
  c: { handle: string; name: string; avatarUrl: string | null; prices: PriceSet; formats?: Format[]; call?: PublicCall | null },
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
      makesOffer: [
        ...(c.call ? [{ '@type': 'Offer', name: INFO.call.label, description: INFO.call.description, price: c.call.price, priceCurrency: 'USD', url }] : []),
        ...FORMATS.filter((f) => !c.formats || c.formats.includes(f.key)).map((f) => ({
          '@type': 'Offer',
          name: f.label,
          description: f.description,
          price: c.prices[f.key],
          priceCurrency: 'USD',
          url: `${url}?book=${f.key}`,
        })),
      ],
    },
  }
}

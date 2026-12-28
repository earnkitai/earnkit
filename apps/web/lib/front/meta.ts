import type { Metadata } from 'next'
import { SITE_CARD_SIZE } from '../site'

export const INTROS_CARD_ALT = "EarnKit: Meet the people you're building for."
export const CALLS_CARD_ALT = "EarnKit: What you've built deserves to be seen."

const homeMeta = (title: string, description: string, image: string, alt: string): Metadata => {
  const card = { url: image, ...SITE_CARD_SIZE, alt }
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: '/' },
    openGraph: { type: 'website', siteName: 'EarnKit', url: '/', title, description, images: [card] },
    twitter: { card: 'summary_large_image', site: '@EarnKitAI', title, description, images: [card] },
  }
}
/** Title, description and card of the home page while intros are on (introsOn). */
export const introsMeta = (): Metadata => homeMeta("EarnKit: Meet the people you're building for", 'Talk to people who already want what you make.', '/intro/opengraph-image', INTROS_CARD_ALT)
/** The same of the calls home page (v8.0), at / and at /people/welcome while intros are off. */
export const callsMeta = (): Metadata =>
  homeMeta("EarnKit: What you've built deserves to be seen", "Meet founders, operators and investors who'd like to hear about what you've built. 15 minute video calls, free to ask.", '/people/welcome/opengraph-image', CALLS_CARD_ALT)

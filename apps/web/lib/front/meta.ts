import type { Metadata } from 'next'
import { SITE_CARD_SIZE } from '../site'

export const INTROS_CARD_ALT = "EarnKit: Meet the people you're building for."
export const CALLS_CARD_ALT = "EarnKit: What you've built deserves to be seen."

/** The site itself while intros are on, for every page that says nothing else (app/layout.tsx). */
export const INTROS_SITE = { title: "EarnKit: Meet the people you're building for", description: 'Talk to people who already want what you make.', card: '/intro/opengraph-image', twitterCard: '/intro/opengraph-image', alt: INTROS_CARD_ALT }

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
export const introsMeta = (): Metadata => homeMeta(INTROS_SITE.title, INTROS_SITE.description, INTROS_SITE.card, INTROS_CARD_ALT)
/** The same of the calls home page (v8.0), at / and at /people/welcome while intros are off. */
export const callsMeta = (): Metadata =>
  homeMeta("EarnKit: What you've built deserves to be seen", "Meet founders, operators and investors who'd like to hear about what you've built. 15 minute video calls, free to ask.", '/people/welcome/opengraph-image', CALLS_CARD_ALT)

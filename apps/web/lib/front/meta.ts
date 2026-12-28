import type { Metadata } from 'next'
import { SITE_CARD_SIZE } from '../site'

const TITLE = "EarnKit: Meet the people you're building for"
const DESCRIPTION = 'Talk to people who already want what you make.'
export const INTROS_CARD_ALT = "EarnKit: Meet the people you're building for."
const CARD = { url: '/intro/opengraph-image', ...SITE_CARD_SIZE, alt: INTROS_CARD_ALT }

/** Title, description and card of the home page. */
export const introsMeta = (): Metadata => ({
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: { type: 'website', siteName: 'EarnKit', url: '/', title: TITLE, description: DESCRIPTION, images: [CARD] },
  twitter: { card: 'summary_large_image', site: '@EarnKitAI', title: TITLE, description: DESCRIPTION, images: [CARD] },
})

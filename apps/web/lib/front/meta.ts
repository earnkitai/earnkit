import type { Metadata } from 'next'
import { SITE_CARD_SIZE } from '../site'

const TITLE = "EarnKit: What you've built deserves to be seen"
const DESCRIPTION = "Meet founders, operators and investors who'd like to hear about what you've built. 15 minute video calls, free to ask."
export const CALLS_CARD_ALT = "EarnKit: What you've built deserves to be seen."
const CARD = { url: '/people/welcome/opengraph-image', ...SITE_CARD_SIZE, alt: CALLS_CARD_ALT }

/** Title, description and card of the calls home page, at / and at /people/welcome. */
export const callsMeta = (): Metadata => ({
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: { type: 'website', siteName: 'EarnKit', url: '/', title: TITLE, description: DESCRIPTION, images: [CARD] },
  twitter: { card: 'summary_large_image', site: '@EarnKitAI', title: TITLE, description: DESCRIPTION, images: [CARD] },
})

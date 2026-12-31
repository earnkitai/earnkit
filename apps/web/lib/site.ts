/** The public origin, no trailing slash. KIT_SITE_URL in production, localhost in dev and tests. */
export function siteUrl(): string {
  return (process.env.KIT_SITE_URL || 'http://localhost:3107').replace(/\/+$/, '');
}

export const X_URL = 'https://x.com/EarnKitAI';
export const LINKEDIN_URL = 'https://www.linkedin.com/company/earnkit';
export const ESCROW_ADDRESS = '0xf96815976523E00e65Be8f34cA5e64b4f41EB19c';
export const ESCROW_BASESCAN = `https://basescan.org/address/${ESCROW_ADDRESS}`;

/** The site card (app/opengraph-image): size and alt text, shared with the root metadata. */
export const SITE_CARD_SIZE = { width: 1200, height: 630 };
export const SITE_CARD_ALT = 'EarnKit: Get your launch seen on X.';

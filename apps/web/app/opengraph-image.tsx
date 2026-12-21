import { SITE_CARD_ALT, SITE_CARD_SIZE, siteCard } from '../lib/og/site-card';

export const runtime = 'nodejs';
export const alt = SITE_CARD_ALT;
export const size = SITE_CARD_SIZE;
export const contentType = 'image/png';

export default function Image() {
  return siteCard();
}

import { cityCard } from '../../../lib/og/city-card';
import { CALLS_CARD_ALT } from '../../../lib/front/meta';
import { SITE_CARD_SIZE } from '../../../lib/site';

export const runtime = 'nodejs';
export const alt = CALLS_CARD_ALT;
export const size = SITE_CARD_SIZE;
export const contentType = 'image/png';

export default function Image() {
  return cityCard("What you've built deserves to be seen.");
}

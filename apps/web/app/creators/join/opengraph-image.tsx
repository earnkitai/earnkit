import { cityCard } from '../../../lib/og/city-card';
import { SITE_CARD_SIZE } from '../../../lib/site';

export const runtime = 'nodejs';
export const alt = 'EarnKit: Get paid to post on X.';
export const size = SITE_CARD_SIZE;
export const contentType = 'image/png';

export default function Image() {
  return cityCard('Get paid to post on X.');
}

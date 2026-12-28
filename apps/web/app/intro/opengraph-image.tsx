import { introsCard } from '../../lib/og/intros-card';
import { INTROS_CARD_ALT } from '../../lib/front/meta';
import { SITE_CARD_SIZE } from '../../lib/site';

export const runtime = 'nodejs';
export const alt = INTROS_CARD_ALT;
export const size = SITE_CARD_SIZE;
export const contentType = 'image/png';

export default function Image() {
  return introsCard();
}

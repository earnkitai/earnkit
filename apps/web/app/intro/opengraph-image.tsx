import { introsOn } from '../../lib/intros/base';
import { cityCard } from '../../lib/og/city-card';
import { INTROS_CARD_ALT } from '../../lib/front/meta';
import { SITE_CARD_SIZE } from '../../lib/site';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const alt = INTROS_CARD_ALT;
export const size = SITE_CARD_SIZE;
export const contentType = 'image/png';

export default function Image() {
  return introsOn() ? cityCard("Meet the people you're building for.") : new Response(null, { status: 404 });
}

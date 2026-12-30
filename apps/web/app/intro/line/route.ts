import { introsOn } from '../../../lib/intros/base';
import { draftMakes } from '../../../lib/intros/makes';
import { asker } from '../../../lib/intros/who';
import { clientIp, introsPerHour, makeLimiter } from '../../../lib/rate-limit';

export const dynamic = 'force-dynamic';

/** Looks an hour from one visitor. A few for each form they may send, as a reload looks again. */
const limit = makeLimiter(introsPerHour() * 4, 3600_000, 10_000, { evict: true });

/** The draft of the line about what they make, for "You're in." and nobody else. It opens their website, so it can take a while. */
export async function POST(request: Request) {
  if (!introsOn()) return new Response(null, { status: 404 });
  const o = { headers: { 'Cache-Control': 'no-store' } };
  if (!limit(clientIp(request.headers))) return Response.json({ draft: null }, { ...o, status: 429 });
  return Response.json({ draft: await draftMakes(await asker()) }, o);
}

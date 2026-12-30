import { introsOn } from '../../../lib/intros/base';
import { draftMakes } from '../../../lib/intros/makes';
import { asker } from '../../../lib/intros/who';

export const dynamic = 'force-dynamic';

/** The draft of the line about what they make, for "You're in." and nobody else. It opens their website, so it can take a while. */
export async function POST() {
  if (!introsOn()) return new Response(null, { status: 404 });
  return Response.json({ draft: await draftMakes(await asker()) }, { headers: { 'Cache-Control': 'no-store' } });
}

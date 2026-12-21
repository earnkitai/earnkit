import { NextResponse, type NextRequest } from 'next/server';
import { followGo } from '../../../lib/booking/go';
import { clientIp } from '../../../lib/rate-limit';

/**
 * earnkit.com/go/<code>: a 302 to the booking's stored link (https, checked when booked and again here),
 * never to anything taken from the request. Counts one visit per IP per UTC day, hashed with the auth
 * secret; the IP itself is never stored. Unknown codes are a plain 404.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const { code } = await ctx.params;
  let link: string | null = null;
  try {
    link = await followGo(code, clientIp(req.headers));
  } catch (e) {
    console.error(`go: failed ${e instanceof Error ? e.name : 'unknown'}`);
  }
  if (!link) return new NextResponse('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  return new NextResponse(null, { status: 302, headers: { location: link, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer-when-downgrade' } });
}

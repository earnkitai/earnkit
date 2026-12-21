import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { creatorRoute } from './lib/creator-page';
import { xCallbackTarget, OAUTH_COOKIE_NAME } from './lib/legacy';
import { sendHit } from './lib/hit';

/**
 * Creator pages: /@handle is the public URL, served by app/u/[handle] (a rewrite, so the address bar
 * keeps /@handle). A bare /u/handle is a 308 to /@handle; /u/handle/opengraph-image is left alone.
 * /x/callback is shared with the old app (one URL registered with X): unless ?state equals the state in
 * the new app's OAuth cookie, it is proxied to KIT_LEGACY_ORIGIN, query intact.
 * A page GET (plain next or a creator rewrite; never a redirect or /x/callback) also sends one first-party hit to
 * jenil.ai (lib/hit.ts), after the response, never blocking it.
 */
export function proxy(request: NextRequest, event: NextFetchEvent) {
  const hit = () => sendHit(request, (p) => event.waitUntil(p));
  if (request.nextUrl.pathname === '/x/callback') {
    const target = xCallbackTarget(process.env, request.cookies.get(OAUTH_COOKIE_NAME)?.value, request.nextUrl.search);
    return target ? NextResponse.rewrite(new URL(target)) : NextResponse.next();
  }
  const r = creatorRoute(request.nextUrl.pathname);
  if (!r) {
    hit();
    return NextResponse.next();
  }
  const url = request.nextUrl.clone();
  if ('redirect' in r) {
    url.pathname = r.redirect;
    return NextResponse.redirect(url, 308);
  }
  url.pathname = r.rewrite;
  hit();
  return NextResponse.rewrite(url);
}

export const config = {
  matcher: [
    '/((?:@|%40|u/).*)',
    '/x/callback',
    // Page GETs only: the `missing` conditions skip server-action POSTs and prefetches; /api, /_next and
    // file names never match. Written inline because Next reads the matcher statically.
    {
      source: '/((?!api/|_next/|.*\\..*).*)',
      missing: [
        { type: 'header', key: 'next-action' },
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose' },
      ],
    },
  ],
};

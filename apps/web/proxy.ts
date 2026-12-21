import { NextResponse, type NextRequest } from 'next/server';
import { creatorRoute } from './lib/creator-page';

/**
 * Creator pages: /@handle is the public URL, served by app/u/[handle] (a rewrite, so the address bar
 * keeps /@handle). A bare /u/handle is a 308 to /@handle; /u/handle/opengraph-image is left alone.
 */
export function proxy(request: NextRequest) {
  const r = creatorRoute(request.nextUrl.pathname);
  if (!r) return NextResponse.next();
  const url = request.nextUrl.clone();
  if ('redirect' in r) {
    url.pathname = r.redirect;
    return NextResponse.redirect(url, 308);
  }
  url.pathname = r.rewrite;
  return NextResponse.rewrite(url);
}

export const config = {
  matcher: ['/((?:@|%40|u/).*)'],
};

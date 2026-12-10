/**
 * The /me gate: no live session is a 302 to /grants/docs#record before the page renders (lib/v6/me-routes.ts).
 * On /oauth/authorize and /.well-known (no request body): a method no route can export (PROPFIND and any other) is 405
 * with that path's Allow before the route runs (L19-1); the rest go on to the route.
 * /mcp, /oauth/token and /oauth/register are never matched (v6.1.16 Task 5 fix round 1, I1): a matched path has its
 * whole body buffered by Next before the route runs, which defeats the 5 s body timeout and the body caps. Their
 * PUT, PATCH, GET and DELETE 405s come from the route files; PROPFIND-class methods there, and TRACE and CONNECT
 * everywhere (Next's fetch Request refuses them first: a bare 500), are parked as an edge rule.
 * L25-20 (v6.1.16): a page path with an upper-case letter is a 308 to its lower-case form, the query kept
 * (`/Programs/Thiel-Fellowship` to `/programs/thiel-fellowship`). The matcher picks only such paths, and never
 * /_next, /api (case-exact), /.well-known, a file name with a dot, /mcp, /oauth or /link in any case (a sign-in code
 * is case-sensitive: lower-casing /link/<code> broke every link, L27-4 v6.1.16). A POST to /link/<code> is 405.
 * L31-1 (v6.1.16 Task 17): every other path the proxy matches (every page, /me, /link/<code>) answers a method outside
 * its `METHODS_BY_ROUTE` set (lib/v5/route-methods.ts) with 405 and that set as Allow; TRACE and CONNECT get the same
 * answer here, but on a real server Next 16.4.1 refuses them before the proxy runs (a bare 500, the parked edge rule).
 * Routes with a body (/me/*, /link/<code>/confirm, /api/*) are not matched and answer from their route files.
 * L27-3 (v6.1.16): a guide path for an id no list shows is rewritten to a path no route serves, so the site's 404 page
 * renders in the server HTML (lang, main, the h1) with status 404. A notFound() thrown by the page itself reaches the
 * browser as Next's empty error shell (seen on a production build of Next 16.4.1), so it stays only as the fallback.
 * Brain v1 C2: a project's terms path (/t/<slug>) gets the same true 404 when the slug has no page (no such project,
 * a killed one, a needed field missing, or text that could be no slug). The slugs of the projects that are not
 * killed are kept for 30 seconds (Phase C fix round): a request for any other slug is a 404 with no read of its own,
 * so guessing slugs costs one read per 30 seconds, not one per request. A slug in the set is still read on every
 * request, with no cache: a page shows the moment its last field is reported and is gone the moment its project is
 * killed; a project made in the last 30 seconds may 404 until the set is read again. A failed read, of the set or
 * of the project, goes to the unavailable page, never a 404. Only the path is served; no host is rewritten here.
 */
import { NextResponse } from 'next/server';
import { notAllowed } from './lib/v5/http';
import { meGet } from './lib/v6/me-routes';
import { publicOrigin } from './lib/v5/oauth';
import { definiteGuideIds } from './lib/v5/guide-page';
import { allowOf, serves } from './lib/v5/route-methods';
import { liveSlugs, termsPageBySlug } from './lib/brain/terms';

/** The methods a route handler can be asked for; any other never reaches one. */
const ROUTE_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

/** The Allow of every endpoint the proxy matches past /me (authorize and discovery; the route files answer the same). */
const ALLOW = 'GET, HEAD, OPTIONS';

/**
 * The same URL with its path lower-cased when the path has an upper-case letter, else null. L43-21 (v6.1.19): only the
 * characters outside `%XX` escapes count and change (an escape's hex is not a letter of the path), so
 * `/programs/base%2Dbuilder%2Dgrants` is left alone rather than sent to a dead lower-case escape. Pure.
 */
export function lowerPath(url: URL): URL | null {
  const parts = url.pathname.split(/(%[0-9A-Fa-f]{2})/);
  const plain = (i: number) => i % 2 === 0;
  if (!parts.some((x, i) => plain(i) && /[A-Z]/.test(x))) return null;
  const to = new URL(url.href);
  to.pathname = parts.map((x, i) => (plain(i) ? x.toLowerCase() : x)).join('');
  return to;
}

/** Paths the lower-case redirect never touches (the matcher leaves them out too): case-exact or body-carrying routes. */
const NOT_A_PAGE = /^\/(?:_next\/|api\/|\.well-known\/|mcp(?:\/|$)|oauth\/|link\/)|\.[^/]*$/i;

/** A path no route serves: a rewrite to it renders the site's 404 page with status 404. */
export const NOT_A_ROUTE = '/_ek/not-found';
/**
 * The page a guide path is rewritten to when the guide ids could not be read (N3, v6.1.17 Task 4): the guide route is
 * ISR, where a failed render is an empty shell without JavaScript, so the proxy sends the request to this per-request
 * page (the unavailable panel, never cached, never a 404); the next request reads again.
 */
export const GUIDE_DOWN = '/guide-unavailable';
/** A guide path: never a logo file (`/programs/<id>.svg` has a dot). */
const GUIDE = /^\/programs\/([^/.]+)$/;

/**
 * The rewrite for a guide path whose id `ids` does not hold (NOT_A_ROUTE on the request's origin), or GUIDE_DOWN when
 * the read failed; else null: any other path or a listed id.
 */
export async function guideGate(url: URL, ids: () => Promise<ReadonlySet<string>>): Promise<URL | null> {
  const m = GUIDE.exec(url.pathname);
  if (!m) return null;
  let known: ReadonlySet<string>;
  try {
    known = await ids();
  } catch {
    return new URL(GUIDE_DOWN, url);
  }
  return known.has(m[1]) ? null : new URL(NOT_A_ROUTE, url);
}

/**
 * A read kept for `ttl` ms after it succeeds (N3, v6.1.17 Task 4): a failed read (an empty id list throws, see
 * definiteGuideIds) keeps nothing and throws, so the gate sends that request to GUIDE_DOWN and the next one reads again.
 */
export function okFor<T>(read: () => Promise<T>, ttl: number, clock: () => number = Date.now): () => Promise<T> {
  let kept: { at: number; value: T } | null = null;
  return async () => {
    if (kept && clock() - kept.at < ttl) return kept.value;
    const value = await read();
    kept = { at: clock(), value };
    return value;
  };
}

/** The page a terms path is rewritten to when its project could not be read: per request, never cached, never a 404. */
export const TERMS_DOWN = '/terms-unavailable';
/** A project's terms path. */
const TERMS = /^\/t\/([^/]+)$/;

/**
 * The rewrite for a terms path whose slug has no page (NOT_A_ROUTE on the request's origin), or TERMS_DOWN when a
 * read failed; else null: any other path, or a slug with a page. With `known` (the kept set of slugs that may have
 * a page), a slug outside it is NOT_A_ROUTE and `hasPage` is never called for it. `hasPage` makes no query for text
 * that could be no slug.
 */
export async function termsGate(url: URL, hasPage: (slug: string) => Promise<boolean>, known?: () => Promise<ReadonlySet<string>>): Promise<URL | null> {
  const m = TERMS.exec(url.pathname);
  if (!m) return null;
  let found: boolean;
  try {
    if (known && !(await known()).has(m[1])) return new URL(NOT_A_ROUTE, url);
    found = await hasPage(m[1]);
  } catch {
    return new URL(TERMS_DOWN, url);
  }
  return found ? null : new URL(NOT_A_ROUTE, url);
}
/** Whether a slug has a terms page now: one read of its project, on every request. */
const hasTermsPage = async (slug: string): Promise<boolean> => (await termsPageBySlug(slug)) !== null;
/** How long the set of slugs that may have a terms page is kept. */
export const TERMS_SLUGS_TTL_MS = 30_000;
/** The slugs of the projects that are not killed, read at most once in 30 seconds per process. */
let termsSlugs = okFor(() => liveSlugs(), TERMS_SLUGS_TTL_MS);
/** Drops the kept set, so the next terms request reads it again. For tests, which make a project and ask for its page at once. */
export function forgetTermsSlugs(): void {
  termsSlugs = okFor(() => liveSlugs(), TERMS_SLUGS_TTL_MS);
}

/** The listed guide ids, read at most once a minute per process (a new program shows within a minute). */
const guideIds = okFor(async (): Promise<ReadonlySet<string>> => new Set(await definiteGuideIds()), 60_000);

export async function proxy(request: Request) {
  const url = new URL(request.url);
  const { pathname } = url;
  if (pathname === '/oauth/authorize' || pathname.startsWith('/.well-known/')) {
    if (!ROUTE_METHODS.has(request.method.toUpperCase())) return notAllowed(ALLOW, true);
    return NextResponse.next();
  }
  // L31-1 (v6.1.16 Task 17): a method the path does not serve (L27-4: /link/<code> is a page; its POST is /confirm).
  // Read on the lower-case path, so a capitalised route path (/Me/Edit) keeps its 308 for the methods it serves.
  const allow = allowOf(pathname.toLowerCase());
  if (!serves(allow, request.method)) return notAllowed(allow);
  // L35-17 (v6.1.17 Task 4): an old-name session is read, never promoted into the new name.
  if (pathname === '/me') return meGet(request);
  const lower = NOT_A_PAGE.test(pathname) ? null : lowerPath(url);
  if (lower) return new Response(null, { status: 308, headers: { Location: `${publicOrigin(request)}${lower.pathname}${lower.search}` } });
  const gone = (await guideGate(url, guideIds)) ?? (await termsGate(url, hasTermsPage, () => termsSlugs()));
  if (gone) return NextResponse.rewrite(gone);
  return NextResponse.next();
}

/**
 * The page entry (L31-1, v6.1.16 Task 17) matches every path with no dot outside /_next, /api, /mcp, /oauth, /me/,
 * /link/ and /auth/ (in any case), so a page's unserved method is 405; the last entry matches only a path with an
 * upper-case letter and no dot, outside /_next, /api, /mcp, /oauth and /link (in any case). /mcp, /oauth/token,
 * /oauth/register and every route with a body are never matched (their bodies stay unbuffered, Task 5).
 */
export const config = {
  matcher: [
    '/me',
    '/oauth/authorize',
    '/.well-known/:path*',
    '/programs/:id([^/.]+)',
    '/link/:code([^/.]+)',
    '/((?!_next/|[Aa][Pp][Ii]/|[Mm][Cc][Pp](?:/|$)|[Oo][Aa][Uu][Tt][Hh]/|[Mm][Ee]/|[Ll][Ii][Nn][Kk]/|[Aa][Uu][Tt][Hh]/|\\.well-known/)[^.]*)',
    '/((?![Aa][Pp][Ii]/|_next/|[Mm][Cc][Pp](?:/|$)|[Oo][Aa][Uu][Tt][Hh]/|[Ll][Ii][Nn][Kk]/)[^.]*[A-Z][^.]*)',
    // L43-20 (v6.1.19): the two files a crawler reads answer OPTIONS as the pages do (405, Allow: GET, HEAD).
    '/sitemap.xml',
    '/robots.txt',
  ],
};

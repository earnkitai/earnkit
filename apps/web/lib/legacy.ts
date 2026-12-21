/**
 * Legacy passthrough. While earnkit.com is served by apps/web, every path the new app does not own is
 * proxied to the old service (apps/frontend) at KIT_LEGACY_ORIGIN. Unset means nothing is proxied.
 */
export const OAUTH_COOKIE_NAME = 'kit_x_oauth'

/** The origin without a trailing slash, or null when unset or blank. */
export function legacyOrigin(env: Record<string, string | undefined>): string | null {
  const o = (env.KIT_LEGACY_ORIGIN ?? '').trim().replace(/\/+$/, '')
  return o || null
}

/** next.config `rewrites()` value: fallback only, so apps/web pages, routes and files always win. */
export function legacyRewrites(env: Record<string, string | undefined>) {
  const origin = legacyOrigin(env)
  if (!origin) return { beforeFiles: [], afterFiles: [], fallback: [] }
  return { beforeFiles: [], afterFiles: [], fallback: [{ source: '/:path*', destination: `${origin}/:path*` }] }
}

/**
 * /x/callback is registered once with X and used by both apps. The new app starts its sign-in with a
 * state cookie; a request without it belongs to the old app. Returns the URL to proxy to, or null to
 * let the new route handle it.
 */
export function xCallbackTarget(
  env: Record<string, string | undefined>,
  hasNewOauthCookie: boolean,
  search: string,
): string | null {
  const origin = legacyOrigin(env)
  if (!origin || hasNewOauthCookie) return null
  return `${origin}/x/callback${search}`
}

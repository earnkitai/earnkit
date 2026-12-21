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

/** The state inside the new app's OAuth cookie (JSON {state, nonce, next}, maybe URL-encoded), or null. */
export function oauthCookieState(value: string | undefined): string | null {
  if (!value) return null
  for (const text of [value, safeDecode(value)]) {
    try {
      const v = JSON.parse(text ?? '') as { state?: unknown }
      if (typeof v?.state === 'string' && v.state) return v.state
    } catch {}
  }
  return null
}

function safeDecode(v: string): string | null {
  try {
    return decodeURIComponent(v)
  } catch {
    return null
  }
}

/**
 * /x/callback is registered once with X and used by both apps. The new app starts its sign-in with a
 * state cookie; only a callback whose ?state equals that cookie's state is the new app's (a stale
 * cookie from an abandoned sign-in must not swallow an old-app callback). Everything else goes to
 * the old app. The signature is checked by the route, not here. Returns the URL to proxy to, or null
 * to let the new route handle it.
 */
export function xCallbackTarget(
  env: Record<string, string | undefined>,
  oauthCookie: string | undefined,
  search: string,
): string | null {
  const origin = legacyOrigin(env)
  if (!origin) return null
  const mine = oauthCookieState(oauthCookie)
  if (mine && new URLSearchParams(search).get('state') === mine) return null
  return `${origin}/x/callback${search}`
}

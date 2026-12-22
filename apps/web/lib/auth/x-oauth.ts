import { createHash, createHmac, randomBytes } from 'node:crypto'
import type { XUserProfile } from '../x/provider'
import { largerAvatar } from '../x/avatar'

export const X_SCOPES = 'users.read tweet.read'
const AUTHORIZE = 'https://x.com/i/oauth2/authorize'
const TOKEN = 'https://api.x.com/2/oauth2/token'
const ME = 'https://api.x.com/2/users/me?user.fields=description,profile_image_url,public_metrics,protected,verified,verified_type'

export const OAUTH_COOKIE = 'kit_x_oauth'
export const OAUTH_MAX_AGE = 600

export class XAuthError extends Error {
  constructor(m: string, readonly step: string = 'oauth', readonly status: number | string = '-') {
    super(m)
    this.name = 'XAuthError'
  }
}

/** One line, never the URL, query, code or tokens. */
export function logSigninFailure(e: unknown): void {
  if (e instanceof XAuthError) console.error(`x signin: ${e.step} ${e.status}`)
  else console.error(`x signin: ${e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error'}`)
}

export const newOauthParts = () => ({ state: randomBytes(16).toString('base64url'), nonce: randomBytes(16).toString('base64url') })

export const verifierOf = (nonce: string, secret: string) => createHmac('sha256', secret).update(`x-pkce:${nonce}`).digest('base64url')
const challengeOf = (v: string) => createHash('sha256').update(v).digest('base64url')

export const callbackUrl = (origin: string) => `${origin}/x/callback`

export function origin(request: Request): string {
  const site = process.env.KIT_SITE_URL?.replace(/\/$/, '')
  return site || new URL(request.url).origin
}

export function authorizeUrl(state: string, nonce: string, secret: string, org: string): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: process.env.X_CLIENT_ID ?? '',
    redirect_uri: callbackUrl(org),
    scope: X_SCOPES,
    state,
    code_challenge: challengeOf(verifierOf(nonce, secret)),
    code_challenge_method: 'S256',
  })
  return `${AUTHORIZE}?${q.toString().replace(/\+/g, '%20')}`
}

async function call(url: string, init: RequestInit, what: string): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new XAuthError(`X ${what} did not answer.`, what, 'no-answer')
  }
}

export { largerAvatar }

/** Trades the code for a token, reads the account once, drops the token. */
export async function exchangeCode(code: string, nonce: string, secret: string, org: string): Promise<XUserProfile> {
  const id = process.env.X_CLIENT_ID ?? ''
  const basic = Buffer.from(`${id}:${process.env.X_CLIENT_SECRET ?? ''}`).toString('base64')
  const t = await call(TOKEN, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callbackUrl(org), code_verifier: verifierOf(nonce, secret), client_id: id }).toString(),
  }, 'token exchange')
  const token = t.ok ? ((await t.json().catch(() => null)) as { access_token?: unknown } | null)?.access_token : undefined
  if (typeof token !== 'string' || !token) throw new XAuthError(`X token exchange failed (${t.status}).`, 'token exchange', t.status)
  const u = await call(ME, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }, 'user read')
  if (!u.ok) throw new XAuthError(`X user read failed (${u.status}).`, 'user read', u.status)
  const d = ((await u.json().catch(() => null)) as { data?: Record<string, any> } | null)?.data
  if (typeof d?.id !== 'string' || !/^\d{1,20}$/.test(d.id) || typeof d.username !== 'string' || !d.username) throw new XAuthError('X user read had no id.', 'user read', 'no-id')
  return {
    id: d.id,
    handle: d.username,
    name: typeof d.name === 'string' ? d.name : d.username,
    avatarUrl: largerAvatar(typeof d.profile_image_url === 'string' ? d.profile_image_url : null),
    bio: typeof d.description === 'string' ? d.description : '',
    followers: Number(d.public_metrics?.followers_count) || 0,
    verified: d.verified === true,
    protected: d.protected === true,
  }
}

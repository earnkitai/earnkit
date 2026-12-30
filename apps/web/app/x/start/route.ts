import { NextResponse } from 'next/server'
import { authSecret, safeNext, signinFailedPath } from '../../../lib/auth/session'
import { OAUTH_COOKIE, XAuthError, logSigninFailure, OAUTH_MAX_AGE, authorizeUrl, newOauthParts, origin } from '../../../lib/auth/x-oauth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const url = new URL(request.url)
  const next = safeNext(url.searchParams.get('next'))
  if (!process.env.X_CLIENT_ID || !process.env.X_CLIENT_SECRET) {
    logSigninFailure(new XAuthError('X app not configured', 'start', 'not-configured'))
    return NextResponse.redirect(new URL(signinFailedPath(next), origin(request)))
  }
  const { state, nonce } = newOauthParts()
  const res = NextResponse.redirect(authorizeUrl(state, nonce, authSecret(), origin(request)))
  res.cookies.set(OAUTH_COOKIE, JSON.stringify({ state, nonce, next }), {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: OAUTH_MAX_AGE,
  })
  return res
}

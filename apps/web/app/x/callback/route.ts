import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'
import { SESSION_COOKIE, authSecret, cookieOptions, safeNext, signinFailedPath, signSession, upsertCreatorFromX } from '../../../lib/auth/session'
import { forgetLinks } from '../../../lib/intros/who'
import { OAUTH_COOKIE, XAuthError, exchangeCode, logSigninFailure, origin } from '../../../lib/auth/x-oauth'

export const dynamic = 'force-dynamic'

const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export async function GET(request: Request) {
  const org = origin(request)
  let next: string | undefined
  const fail = (e?: unknown) => {
    if (e !== undefined) logSigninFailure(e)
    const r = NextResponse.redirect(new URL(signinFailedPath(next), org))
    r.cookies.set(OAUTH_COOKIE, '', { path: '/', maxAge: 0 })
    return r
  }
  try {
    const url = new URL(request.url)
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    const raw = request.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${OAUTH_COOKIE}=`))?.slice(OAUTH_COOKIE.length + 1)
    const saved = JSON.parse(decodeURIComponent(raw ?? '%7B%7D')) as { state?: string; nonce?: string; next?: string }
    next = typeof saved.next === 'string' ? saved.next : undefined
    if (!code || !state || !raw) return fail(new XAuthError('missing code, state or cookie', 'callback', 'missing'))
    if (!saved.nonce || typeof saved.state !== 'string' || !sameText(saved.state, state)) return fail(new XAuthError('state mismatch', 'callback', 'state'))
    const user = await exchangeCode(code, saved.nonce, authSecret(), org)
    await upsertCreatorFromX(user)
    const res = NextResponse.redirect(new URL(safeNext(saved.next), org))
    res.cookies.set(SESSION_COOKIE, signSession({ xUserId: user.id, handle: user.handle }), cookieOptions())
    forgetLinks(request, res)
    res.cookies.set(OAUTH_COOKIE, '', { path: '/', maxAge: 0 })
    return res
  } catch (e) {
    return fail(e)
  }
}

import { NextResponse } from 'next/server'
import { SESSION_COOKIE, authSecret, cookieOptions, safeNext, signSession, upsertCreatorFromX } from '../../../lib/auth/session'
import { OAUTH_COOKIE, exchangeCode, origin } from '../../../lib/auth/x-oauth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const org = origin(request)
  const fail = () => {
    const r = NextResponse.redirect(new URL('/?signin=failed', org))
    r.cookies.set(OAUTH_COOKIE, '', { path: '/', maxAge: 0 })
    return r
  }
  try {
    const url = new URL(request.url)
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    const raw = request.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${OAUTH_COOKIE}=`))?.slice(OAUTH_COOKIE.length + 1)
    if (!code || !state || !raw) return fail()
    const saved = JSON.parse(decodeURIComponent(raw)) as { state?: string; nonce?: string; next?: string }
    if (!saved.nonce || saved.state !== state) return fail()
    const user = await exchangeCode(code, saved.nonce, authSecret(), org)
    await upsertCreatorFromX(user)
    const res = NextResponse.redirect(new URL(safeNext(saved.next), org))
    res.cookies.set(SESSION_COOKIE, signSession({ xUserId: user.id, handle: user.handle }), cookieOptions())
    res.cookies.set(OAUTH_COOKIE, '', { path: '/', maxAge: 0 })
    return res
  } catch {
    return fail()
  }
}

import { NextResponse } from 'next/server'
import { cookieOptions, SESSION_COOKIE } from '../../../lib/auth/session'
import { origin } from '../../../lib/auth/x-oauth'
import { INTRO_COOKIES } from '../../../lib/intros/who'
import { testOn } from '../on'

export const dynamic = 'force-dynamic'

/** An email opened by its reader: whoever this browser was is forgotten, then the real link opens. */
export async function GET(request: Request) {
  if (!testOn()) return new Response('Not found', { status: 404 })
  const res = NextResponse.redirect(new URL(`/intro/open${new URL(request.url).search}`, origin(request)))
  for (const name of [SESSION_COOKIE, ...INTRO_COOKIES]) res.cookies.set(name, '', { ...cookieOptions(), maxAge: 0 })
  return res
}

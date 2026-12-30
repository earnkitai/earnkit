import { NextResponse } from 'next/server'
import { cookieOptions, SESSION_COOKIE } from '../../../lib/auth/session'
import { origin } from '../../../lib/auth/x-oauth'
import { forgetLinks } from '../../../lib/intros/who'
import { testOn } from '../on'

export const dynamic = 'force-dynamic'

/** An email opened by its reader: whoever this browser was is forgotten, then the real link opens. */
export async function GET(request: Request) {
  if (!testOn()) return new Response('Not found', { status: 404 })
  const res = NextResponse.redirect(new URL(`/intro/open${new URL(request.url).search}`, origin(request)))
  res.cookies.set(SESSION_COOKIE, '', { ...cookieOptions(), maxAge: 0 })
  forgetLinks(request, res)
  return res
}

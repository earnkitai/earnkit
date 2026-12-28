import { NextResponse } from 'next/server'
import { SESSION_COOKIE, cookieOptions } from '../../../lib/auth/session'
import { forgetLinks } from '../../../lib/intros/who'
import { origin } from '../../../lib/auth/x-oauth'

export const dynamic = 'force-dynamic'

/** POST only (a form button works; a link or prefetch cannot sign anyone out). 303 so the browser follows with GET. */
export async function POST(request: Request) {
  const res = NextResponse.redirect(new URL('/', origin(request)), 303)
  res.cookies.set(SESSION_COOKIE, '', { ...cookieOptions(), maxAge: 0 })
  forgetLinks(request, res)
  return res
}

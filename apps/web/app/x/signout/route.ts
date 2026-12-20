import { NextResponse } from 'next/server'
import { SESSION_COOKIE, cookieOptions } from '../../../lib/auth/session'
import { origin } from '../../../lib/auth/x-oauth'

export const dynamic = 'force-dynamic'

function out(request: Request) {
  const res = NextResponse.redirect(new URL('/', origin(request)), 303)
  res.cookies.set(SESSION_COOKIE, '', { ...cookieOptions(), maxAge: 0 })
  return res
}
export const GET = out
export const POST = out

import { NextResponse } from 'next/server'
import { SESSION_COOKIE, cookieOptions, safeNext, signSession, upsertCreatorFromX } from '../../../lib/auth/session'
import { forgetLinks } from '../../../lib/intros/who'
import { getProvider } from '../../../lib/x/provider'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  if (process.env.KIT_FIXTURE_X !== '1' || process.env.NODE_ENV === 'production') return new NextResponse('Not found', { status: 404 })
  const url = new URL(request.url)
  const u = await getProvider().userByHandle(url.searchParams.get('handle') ?? '')
  if (typeof u === 'string') return new NextResponse('Not found', { status: 404 })
  await upsertCreatorFromX(u)
  const res = NextResponse.redirect(new URL(safeNext(url.searchParams.get('next')), url.origin))
  res.cookies.set(SESSION_COOKIE, signSession({ xUserId: u.id, handle: u.handle }), cookieOptions())
  forgetLinks(request, res)
  return res
}

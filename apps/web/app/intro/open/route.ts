import { NextResponse } from 'next/server'
import { origin } from '../../../lib/auth/x-oauth'
import { introsOn } from '../../../lib/intros/base'
import { keepLink } from '../../../lib/intros/who'

export const dynamic = 'force-dynamic'

/**
 * /intro/open?l=<signed link>&say=met|not_met: where every email leads. Keeps the link in an HttpOnly cookie and goes on to a clean
 * address, so it stays out of the history, the Referer and other people's logs. Mail scanners open it too, so it answers nothing: say
 * only chooses which button the next page puts first.
 */
export async function GET(request: Request) {
  if (!introsOn()) return new Response('Not found', { status: 404 })
  const q = new URL(request.url).searchParams
  const say = q.get('say')
  const link = await keepLink(q.get('l') ?? '')
  const to = !link ? '/intros?link=old' : link.kind === 'intro' ? `/i/${link.code}${say === 'met' || say === 'not_met' ? `?say=${say}` : ''}` : '/intros'
  const res = NextResponse.redirect(new URL(to, origin(request)))
  res.headers.set('Cache-Control', 'no-store')
  res.headers.set('Referrer-Policy', 'no-referrer')
  return res
}

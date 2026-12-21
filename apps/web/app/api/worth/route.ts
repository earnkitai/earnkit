import { lookup } from '../../../lib/lookup'
import { allowColdLookup, clientIp, makeLimiter } from '../../../lib/rate-limit'

export const dynamic = 'force-dynamic'

const allow = makeLimiter(20, 60_000)
const headers = { 'Cache-Control': 'no-store' }

export async function GET(request: Request) {
  const ip = clientIp(request.headers)
  if (!allow(ip)) {
    return Response.json({ kind: 'busy' }, { status: 429, headers })
  }
  const handle = new URL(request.url).searchParams.get('handle') ?? ''
  // Cached answers are free; a cold miss spends one of the IP's daily lookups.
  return Response.json(await lookup(handle.slice(0, 200), { allowCold: () => allowColdLookup(ip) }), { headers })
}

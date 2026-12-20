import { lookup } from '../../../lib/lookup'
import { clientIp, makeLimiter } from '../../../lib/rate-limit'

export const dynamic = 'force-dynamic'

const allow = makeLimiter(20, 60_000)
const headers = { 'Cache-Control': 'no-store' }

export async function GET(request: Request) {
  if (!allow(clientIp(request.headers))) {
    return Response.json({ kind: 'busy' }, { status: 429, headers })
  }
  const handle = new URL(request.url).searchParams.get('handle') ?? ''
  return Response.json(await lookup(handle.slice(0, 200)), { headers })
}

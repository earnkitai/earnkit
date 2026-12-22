import { sweep, sweepAuth } from '../../../lib/booking/sweep'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/**
 * POST /api/sweep: the hourly sweep (lib/booking/sweep.ts), called by the kit-sweep GitHub workflow with
 * `Authorization: Bearer KIT_CRON_SECRET`. 503 while the secret is unset, 401 for anything else, POST only
 * (no GET export, so other methods get 405). The header is never logged.
 */
export async function POST(request: Request) {
  const auth = sweepAuth(request.headers.get('authorization'), process.env.KIT_CRON_SECRET)
  if (auth === 'unset') return Response.json({ error: 'not configured' }, { status: 503, headers })
  if (auth !== 'ok') return Response.json({ error: 'unauthorized' }, { status: 401, headers })
  try {
    return Response.json(await sweep(), { headers })
  } catch (e) {
    console.error(`sweep: failed ${e instanceof Error ? e.name : 'unknown'}`)
    return Response.json({ error: 'sweep failed' }, { status: 500, headers })
  }
}

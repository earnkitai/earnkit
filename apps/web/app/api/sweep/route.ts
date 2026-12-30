import { sweep, sweepAuth } from '../../../lib/booking/sweep'
import { sweepIntros } from '../../../lib/intros/sweep'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/** The caller waits 300 seconds (kit-sweep.yml). The intros get what the bookings leave of this, 150 at most. */
const BOTH_MS = 240_000
const INTROS_MS = 150_000

/**
 * POST /api/sweep: the hourly sweep (lib/booking/sweep.ts, then lib/intros/sweep.ts), called by the kit-sweep GitHub workflow with
 * `Authorization: Bearer KIT_CRON_SECRET`. 503 while the secret is unset, 401 for anything else, POST only
 * (no GET export, so other methods get 405). The header is never logged. One of the two failing does not stop the other. That, a failed step of the
 * intros, or no way to send their emails is a 500, so that whoever calls it notices.
 */
export async function POST(request: Request) {
  const auth = sweepAuth(request.headers.get('authorization'), process.env.KIT_CRON_SECRET)
  if (auth === 'unset') return Response.json({ error: 'not configured' }, { status: 503, headers })
  if (auth !== 'ok') return Response.json({ error: 'unauthorized' }, { status: 401, headers })
  const start = performance.now()
  const safe = async <T>(run: () => Promise<T>) => {
    try {
      return { done: await run() }
    } catch (e) {
      console.error(`sweep: failed ${e instanceof Error ? e.name : 'unknown'}`)
      return null
    }
  }
  const bookings = await safe(() => sweep())
  const intros = await safe(() => sweepIntros(undefined, Math.min(INTROS_MS, BOTH_MS - (performance.now() - start))))
  const ok = bookings && intros && intros.done?.ok !== false
  return Response.json({ ...(ok ? {} : { error: 'sweep failed' }), ...bookings?.done, ...(intros?.done ? { intros: intros.done } : {}) }, { status: ok ? 200 : 500, headers })
}

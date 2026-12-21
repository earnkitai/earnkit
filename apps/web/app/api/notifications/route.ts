import { getSession } from '../../../lib/auth/session'
import { hasUnseen, listNotifications, markSeen } from '../../../lib/notify'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/**
 * The bell (Task 9). GET: the latest 20 for the signed-in person and whether any is unseen. POST: marks them
 * all seen (opening the panel). 401 without a session; never anyone else's rows.
 */
export async function GET() {
  const s = await getSession()
  if (!s) return Response.json({ error: 'unauthorized' }, { status: 401, headers })
  try {
    const [items, unseen] = await Promise.all([listNotifications(s.xUserId), hasUnseen(s.xUserId)])
    return Response.json({ items, unseen }, { headers })
  } catch (e) {
    console.error(`notifications: list failed ${e instanceof Error ? e.name : 'unknown'}`)
    return Response.json({ error: 'failed' }, { status: 500, headers })
  }
}

// The session cookie is SameSite=Lax, so a cross-site POST arrives signed out (401).
export async function POST() {
  const s = await getSession()
  if (!s) return Response.json({ error: 'unauthorized' }, { status: 401, headers })
  try {
    await markSeen(s.xUserId)
    return Response.json({ ok: true }, { headers })
  } catch (e) {
    console.error(`notifications: seen failed ${e instanceof Error ? e.name : 'unknown'}`)
    return Response.json({ error: 'failed' }, { status: 500, headers })
  }
}

import { createHash } from 'node:crypto'
import { sql } from '../db'
import { now as clockNow } from '../clock'
import { authSecret } from '../auth/session'

/**
 * earnkit.com/go/<code>: the founder's link in a creator's post. Redirects only to the booking's stored
 * link (validated as https when it was booked; checked again here), never to anything in the request.
 * Counts unique visitors per booking and UTC day as sha256(ip + KIT_AUTH_SECRET); the IP is never stored.
 */

const CODE = /^[a-z2-7]{10}$/

export function ipHash(ip: string): string {
  return createHash('sha256').update(`${ip}${authSecret()}`).digest('hex')
}

function safeLink(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && u.hostname && !u.username && !u.password ? u.toString() : null
  } catch {
    return null
  }
}

/** The link to send this visitor to (null: 404), counting them once per day. */
export async function followGo(code: string, ip: string, now: Date = clockNow()): Promise<string | null> {
  if (typeof code !== 'string' || !CODE.test(code)) return null
  const [b] = await sql`select id, link from bookings where go_code = ${code}`
  const link = b ? safeLink(b.link) : null
  if (!b || !link) return null
  const day = now.toISOString().slice(0, 10)
  const added = await sql`
    insert into go_clicks (go_code, day, ip_hash) values (${code}, ${day}, ${ipHash(ip)})
    on conflict do nothing returning go_code`
  if (added.length) await sql`update bookings set clicks = coalesce(clicks, 0) + 1 where id = ${b.id}`
  return link
}

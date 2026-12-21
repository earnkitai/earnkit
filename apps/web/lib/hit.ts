import { createHash, createHmac } from 'node:crypto'

/**
 * First-party visit hit to jenil.ai (/api/hit). Only a salted hash leaves the server, never the IP.
 * No-op unless HIT_URL, HIT_KEY and HIT_SALT_SECRET are all set. Never throws, never awaited by the response.
 */
type Env = Record<string, string | undefined>
type Wait = (p: Promise<unknown>) => void

const SITE = 'earnkit'
const SKIP = /^\/(?:api|_next)(?:\/|$)/

/** IST calendar date, YYYY-MM-DD. */
export function istDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** sha256(daySalt + ip + ua), daySalt = HMAC-SHA256(secret, IST date). 64 lowercase hex. */
export function visitorHash(secret: string, now: Date, ip: string, ua: string): string {
  const daySalt = createHmac('sha256', secret).update(istDate(now)).digest('hex')
  return createHash('sha256').update(daySalt + ip + ua).digest('hex')
}

/** Only GET page loads: html accept, no /api or /_next, no file extension, no prefetch. */
export function countsAsVisit(req: Request): boolean {
  if (req.method !== 'GET') return false
  const h = req.headers
  if (!(h.get('accept') ?? '').includes('text/html')) return false
  if (h.get('rsc') || h.get('next-router-prefetch') || (h.get('purpose') ?? '').toLowerCase() === 'prefetch') return false
  let path: string
  try { path = new URL(req.url).pathname } catch { return false }
  if (SKIP.test(path)) return false
  if (/\.[^/]+$/.test(path)) return false
  return true
}

export function sendHit(req: Request, wait: Wait, env: Env = process.env, now: Date = new Date(), fetchFn: typeof fetch = fetch): void {
  try {
    const { HIT_URL: url, HIT_KEY: key, HIT_SALT_SECRET: secret } = env
    if (!url || !key || !secret) return
    if (!countsAsVisit(req)) return
    const u = new URL(req.url)
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || (req.headers.get('x-real-ip') ?? '').trim()
    const ua = req.headers.get('user-agent') ?? ''
    const body: { site: string; path: string; ref?: string; ua: string; hash: string } = {
      site: SITE,
      path: u.pathname.slice(0, 200),
      ua: ua.slice(0, 200),
      hash: visitorHash(secret, now, ip, ua),
    }
    const ref = req.headers.get('referer')
    if (ref) {
      try {
        const own = (req.headers.get('host') ?? u.host).toLowerCase().replace(/^www\./, '')
        const r = new URL(ref)
        if (r.host.toLowerCase().replace(/^www\./, '') !== own) body.ref = r.origin
      } catch { /* bad referer: no ref */ }
    }
    // receiver limit is 1 KB: drop ref first, then cut the UA further
    const json = () => JSON.stringify(body)
    const size = () => new TextEncoder().encode(json()).length
    if (size() > 1000) delete body.ref
    while (size() > 1000 && body.ua.length > 0) body.ua = body.ua.slice(0, Math.max(0, body.ua.length - 50))
    wait(
      fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: json(),
        signal: AbortSignal.timeout(1500),
      }).catch(() => {}),
    )
  } catch { /* a hit must never break a page */ }
}

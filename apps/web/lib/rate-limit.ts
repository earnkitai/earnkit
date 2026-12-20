/** Fixed-window limiter in memory: `max` hits per `windowMs` per key. Returns true when allowed. */
export function makeLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { start: number; n: number }>()
  let lastSweep = 0
  return function allow(key: string, now: number = Date.now()): boolean {
    if (now - lastSweep > windowMs) {
      for (const [k, v] of hits) if (now - v.start >= windowMs) hits.delete(k)
      lastSweep = now
    }
    const cur = hits.get(key)
    if (!cur || now - cur.start >= windowMs) {
      hits.set(key, { start: now, n: 1 })
      return true
    }
    if (cur.n >= max) return false
    cur.n++
    return true
  }
}

/** First hop of x-forwarded-for, else 'local'. */
export function clientIp(h: Headers): string {
  const first = h.get('x-forwarded-for')?.split(',')[0]?.trim()
  return first || 'local'
}

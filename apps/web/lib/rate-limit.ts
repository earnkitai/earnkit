/**
 * Fixed-window limiter in memory: `max` hits per `windowMs` per key. Returns true when allowed.
 * The map holds at most `maxKeys` keys; when full, expired keys are swept, and if it is still
 * full, new keys are refused (known keys keep counting normally).
 */
export function makeLimiter(max: number, windowMs: number, maxKeys = 10_000) {
  const hits = new Map<string, { start: number; n: number }>()
  let lastSweep = 0
  const sweep = (now: number) => {
    for (const [k, v] of hits) if (now - v.start >= windowMs) hits.delete(k)
    lastSweep = now
  }
  return function allow(key: string, now: number = Date.now()): boolean {
    if (now - lastSweep > windowMs) sweep(now)
    const cur = hits.get(key)
    if (!cur || now - cur.start >= windowMs) {
      if (!cur && hits.size >= maxKeys) {
        sweep(now)
        if (hits.size >= maxKeys) return false
      }
      hits.set(key, { start: now, n: 1 })
      return true
    }
    if (cur.n >= max) return false
    cur.n++
    return true
  }
}

/**
 * Client IP for rate limiting: x-real-ip (set by Railway's edge) first, else the right-most
 * x-forwarded-for entry (the one our proxy appended; earlier hops are client-controlled), else 'local'.
 */
export function clientIp(h: Headers): string {
  const real = h.get('x-real-ip')?.trim()
  if (real) return real
  const last = h.get('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean).pop()
  return last || 'local'
}

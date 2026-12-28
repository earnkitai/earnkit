/**
 * Fixed-window limiter in memory: `max` hits per `windowMs` per key. Returns true when allowed.
 * The map holds at most `maxKeys` keys; when full, expired keys are swept, and if it is still
 * full, new keys are refused (known keys keep counting normally), or, with evict, the key whose window started
 * first is dropped to make room.
 */
export function makeLimiter(max: number, windowMs: number, maxKeys = 10_000, opts: { evict?: boolean } = {}) {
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
        if (hits.size >= maxKeys) {
          if (!opts.evict) return false
          hits.delete(hits.keys().next().value!)
        }
      }
      // Last in the map, so the first key is always the oldest window.
      hits.delete(key)
      hits.set(key, { start: now, n: 1 })
      return true
    }
    if (cur.n >= max) return false
    cur.n++
    return true
  }
}

/**
 * An IPv6 address as its /64 ("2001:db8:0:0::/64"): one subscriber usually holds a whole /64, so
 * per-address keys could be rotated for free. IPv4 (and IPv4-mapped IPv6, in any form) is the
 * IPv4 address. Same rule as apps/frontend/lib/v5/rate-limit.ts.
 */
export function ipKey(ip: string): string {
  const addr = ip
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
  if (!addr.includes(':')) return addr
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr)
  if (mapped) return mapped[1]
  const [head, tail] = addr.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups =
    tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  const n = groups.map((g) => parseInt(g, 16) || 0)
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  if (groups.length === 8 && n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) return v4(n[6], n[7])
  if (groups.length === 8 && n.slice(0, 4).every((x) => x === 0) && n[4] === 0xffff && n[5] === 0) return v4(n[6], n[7])
  return `${n.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`
}

/**
 * Client IP for rate limiting. Railway's edge appends the client's address to x-forwarded-for,
 * so its right-most entry is the one we trust; entries to its left and any x-real-ip are whatever
 * the client sent. x-real-ip counts only when there is no x-forwarded-for at all; else 'local'.
 * IPv6 is keyed by its /64.
 */
export function clientIp(h: Headers): string {
  const forwarded = h.get('x-forwarded-for')
  const ip = forwarded !== null ? forwarded.split(',').at(-1)?.trim() : h.get('x-real-ip')?.trim()
  return ip ? ipKey(ip) : 'local'
}

/** A limit the e2e suite raises, as it acts as the same few people all day on one server. In production it is ignored. */
function limit(env: Record<string, string | undefined>, name: string, real: number): number {
  if (env.NODE_ENV === 'production') return real
  const n = Number(env[name])
  return Number.isInteger(n) && n > 0 ? n : real
}

/** Post links one creator may paste an hour: 10, as each may read X once. KIT_PASTE_PER_HOUR raises it in e2e. */
export const pastesPerHour = (env: Record<string, string | undefined> = process.env) => limit(env, 'KIT_PASTE_PER_HOUR', 10)

/** Actions one person may take on bookings a minute, payment steps too: 20. KIT_ACT_PER_MINUTE raises it in e2e. */
export const actsPerMinute = (env: Record<string, string | undefined> = process.env) => limit(env, 'KIT_ACT_PER_MINUTE', 20)

/** Forms an hour from one visitor who asks for an intro: 5. KIT_INTROS_PER_HOUR raises it for e2e and local use. */
export const introsPerHour = (env: Record<string, string | undefined> = process.env) => limit(env, 'KIT_INTROS_PER_HOUR', 5)

const DAY_MS = 86_400_000
const DEFAULT_COLD_PER_DAY = 10

/** Cold lookups (ones that call X) one IP may make per 24h. KIT_IP_DAILY_LOOKUPS overrides 10 (tests only). */
export function coldLookupsPerDay(): number {
  const n = Number(process.env.KIT_IP_DAILY_LOOKUPS)
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_COLD_PER_DAY
}

type ColdLimiter = (key: string, now?: number) => boolean
const g = globalThis as { __kitColdLookups?: ColdLimiter }

/**
 * Spends one of the IP's daily cold lookups; false when they are used up. Shared by the /creators box,
 * offers and non-member /@handle pages (one store per process, even across route bundles). Call it only on a
 * cache miss: cached answers are free.
 */
export function allowColdLookup(ip: string, now: number = Date.now()): boolean {
  g.__kitColdLookups ??= makeLimiter(coldLookupsPerDay(), DAY_MS)
  return g.__kitColdLookups(ip, now)
}

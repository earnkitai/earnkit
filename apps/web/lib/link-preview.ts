import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'

/**
 * Title and description of a founder's link, to prefill a booking brief. It fetches a URL someone typed,
 * so it is built against SSRF:
 * - https only, default port, no credentials, no IP literals, URL at most 2048 characters;
 * - the host is resolved here and every address must be public (no private, loopback, link-local,
 *   CGNAT, multicast, reserved, IPv6 ULA, mapped or NAT64 ones);
 * - the connection is pinned to the vetted address (the socket never resolves the name again), with the
 *   name kept for TLS, so a DNS answer can't change between the check and the connect;
 * - at most 3 redirects, each checked the same way before it is requested;
 * - text/html only, at most 512KB, 3 seconds for everything.
 * Any refusal or failure is null: a preview is a nicety, never an error.
 */

export const MAX_BYTES = 512 * 1024
export const TIMEOUT_MS = 3000
export const MAX_REDIRECTS = 3
const MAX_URL = 2048

export type PreviewResponse = {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: AsyncIterable<Uint8Array>
  close(): void
}

export type PreviewDeps = {
  /** Every address the host resolves to. */
  resolve(host: string): Promise<string[]>
  /** One GET of `url`, connected to `ip` only. No redirects followed. */
  get(req: { url: URL; ip: string; signal: AbortSignal }): Promise<PreviewResponse>
  timeoutMs: number
}

// Two lists: a BlockList also matches IPv4 against IPv4-mapped IPv6 ranges, so each family is checked alone.
const blocked4 = new BlockList()
const blocked6 = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked4.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96], // IPv4-mapped
  ['::', 96], // IPv4-compatible (deprecated)
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48],
  ['100::', 64], // discard
  ['2001::', 23], // IETF special (Teredo, ORCHID, ...)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['fc00::', 7], // ULA
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local
  ['ff00::', 8], // multicast
] as const)
  blocked6.addSubnet(net, bits, 'ipv6')

/** True only for a well-formed public unicast address. */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip)
  if (v === 0) return false
  try {
    return v === 4 ? !blocked4.check(ip, 'ipv4') : !blocked6.check(ip, 'ipv6')
  } catch {
    return false
  }
}

/** The URL if it may be fetched at all (before DNS), else null. */
function allowedUrl(raw: string, base?: URL): URL | null {
  if (typeof raw !== 'string' || raw.length > MAX_URL) return null
  let u: URL
  try {
    u = base ? new URL(raw, base) : new URL(raw)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null
  if (u.port && u.port !== '443') return null
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (!host || isIP(host) !== 0) return null
  if (u.toString().length > MAX_URL) return null
  return u
}

const defaultDeps: PreviewDeps = {
  async resolve(host) {
    const all = await lookup(host, { all: true, verbatim: true })
    return all.map((a) => a.address)
  },
  get({ url, ip, signal }) {
    return new Promise((resolve, reject) => {
      const family = isIP(ip)
      const req = request(
        url,
        {
          method: 'GET',
          signal,
          servername: url.hostname,
          headers: { 'user-agent': 'EarnKitPreview/1.0', accept: 'text/html', 'accept-encoding': 'identity' },
          // Pinned: the socket connects to the vetted address, never a fresh DNS answer.
          lookup: ((_host: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) => {
            if (opts?.all) cb(null, [{ address: ip, family }])
            else cb(null, ip, family)
          }) as never,
        },
        (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res, close: () => res.destroy() }),
      )
      req.on('error', reject)
      req.end()
    })
  },
  timeoutMs: TIMEOUT_MS,
}

const header = (h: PreviewResponse['headers'], k: string) => {
  const v = h[k]
  return Array.isArray(v) ? v[0] : v
}

async function readCapped(body: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<string | null> {
  const parts: Buffer[] = []
  let n = 0
  for await (const chunk of body) {
    if (signal.aborted) return null
    n += chunk.length
    if (n > MAX_BYTES) return null
    parts.push(Buffer.from(chunk))
  }
  return signal.aborted ? null : Buffer.concat(parts).toString('utf8')
}

export async function linkPreview(url: string, overrides: Partial<PreviewDeps> = {}): Promise<{ title?: string; description?: string } | null> {
  const deps = { ...defaultDeps, ...overrides }
  let u = allowedUrl(url)
  if (!u) return null
  const ctl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      ctl.abort()
      resolve(null)
    }, deps.timeoutMs)
  })
  const work = (async () => {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const host = u!.hostname
      let ips: string[]
      try {
        ips = await deps.resolve(host)
      } catch {
        return null
      }
      if (ips.length === 0 || !ips.every(isPublicAddress)) return null
      if (ctl.signal.aborted) return null
      const res = await deps.get({ url: u!, ip: ips[0], signal: ctl.signal })
      try {
        if (res.status >= 300 && res.status < 400) {
          const loc = header(res.headers, 'location')
          const next: URL | null = loc ? allowedUrl(loc, u!) : null
          if (!next) return null
          u = next
          continue
        }
        if (res.status !== 200) return null
        const type = (header(res.headers, 'content-type') ?? '').toLowerCase()
        if (!/^text\/html\b/.test(type)) return null
        const enc = (header(res.headers, 'content-encoding') ?? 'identity').toLowerCase()
        if (enc !== 'identity') return null
        const len = Number(header(res.headers, 'content-length'))
        if (Number.isFinite(len) && len > MAX_BYTES) return null
        const html = await readCapped(res.body, ctl.signal)
        return html === null ? null : parsePreview(html)
      } finally {
        res.close()
      }
    }
    return null // a fourth redirect
  })().catch(() => null)
  try {
    return await Promise.race([work, expired])
  } finally {
    clearTimeout(timer)
    ctl.abort()
  }
}

// ---- parsing ----

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' }

function decode(s: string): string {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e: string) => {
      const k = e.toLowerCase()
      if (k in ENTITIES) return ENTITIES[k]
      const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : k.startsWith('#') ? parseInt(k.slice(1), 10) : NaN
      return Number.isFinite(code) && code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : m
    })
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined
}

/** og:/twitter: title and description, else <title> and meta description. */
export function parsePreview(html: string): { title?: string; description?: string } | null {
  const head = html.slice(0, MAX_BYTES)
  const meta: Record<string, string> = {}
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = (attr(tag, 'property') ?? attr(tag, 'name'))?.toLowerCase()
    const content = attr(tag, 'content')
    if (key && content !== undefined && !(key in meta)) meta[key] = decode(content)
  }
  const titleTag = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  const title = (meta['og:title'] || meta['twitter:title'] || (titleTag ? decode(titleTag) : '')).slice(0, 200)
  const description = (meta['og:description'] || meta['twitter:description'] || meta['description'] || '').slice(0, 500)
  if (!title && !description) return null
  const out: { title?: string; description?: string } = {}
  if (title) out.title = title
  if (description) out.description = description
  return out
}

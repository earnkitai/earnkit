import { sql } from '../db'
import { isOwner } from '../booking/admin'
import { getPublic, type Web } from '../safe-fetch'
import type { Asker } from './base'
import { personIdOf } from './people'

/**
 * The logo of someone's company: the icon their own website names, fetched once by our server and kept on their row. Only a PNG or a
 * JPEG, told by its own first bytes and never by what the site calls it; so nothing we serve from here can hold a script. No logo is fine.
 */
export type Logo = { type: 'image/png' | 'image/jpeg'; bytes: Buffer }

const PAGE_BYTES = 512 * 1024
/** As the column holds. */
const LOGO_BYTES = 256 * 1024
const ALL_MS = 10_000
/** Icons to try before giving up. */
const TRIES = 4
/** logo_type of a site we looked at without finding one. */
const NONE = 'none'

/** Its kind and size, from the bytes. Null for anything but a PNG or JPEG. */
function measure(b: Buffer): { type: Logo['type']; w: number; h: number } | null {
  if (b.length > 24 && b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && b.toString('latin1', 12, 16) === 'IHDR') return { type: 'image/png', w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null
  for (let at = 2; at + 9 < b.length && b[at] === 0xff; at += 2 + b.readUInt16BE(at + 2)) {
    const m = b[at + 1]
    // The frame header, which holds the size. C4, C8 and CC are not one.
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { type: 'image/jpeg', w: b.readUInt16BE(at + 7), h: b.readUInt16BE(at + 5) }
  }
  return null
}
/** Good for a small square: about as wide as high, not tiny, and not so large that it is heavy to draw. */
export function asLogo(bytes: Buffer): Logo | null {
  const m = bytes.length <= LOGO_BYTES ? measure(bytes) : null
  return m && Math.min(m.w, m.h) >= 32 && Math.max(m.w, m.h) <= 1024 && Math.max(m.w, m.h) / Math.min(m.w, m.h) <= 1.2 ? { type: m.type, bytes } : null
}

/** The icons a page names, best first: those for phones, then the largest. */
export function iconsIn(html: string, base: URL): URL[] {
  const found: { url: URL; rank: number }[] = []
  // Both patterns can start only where the last one stopped, so the worst page takes no longer than a long one.
  for (const [, tag] of html.matchAll(/<link\b([^<>]{0,2000})>/gi)) {
    const attr: Record<string, string> = {}
    for (const [, name, a, b, c] of tag.matchAll(/\s([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) attr[name.toLowerCase()] ??= a ?? b ?? c
    const rel = (attr.rel ?? '').toLowerCase().split(/\s+/)
    const phone = rel.some((r) => r.startsWith('apple-touch-icon'))
    if (!phone && !rel.includes('icon')) continue
    const href = (attr.href ?? '').replace(/&amp;/g, '&')
    if (!href || /svg/i.test(attr.type ?? '') || /\.(svg|ico)(\?|$)/i.test(href)) continue
    try {
      found.push({ url: new URL(href, base), rank: (phone ? 10_000 : 0) + (parseInt(attr.sizes ?? '', 10) || 0) })
    } catch { /* not an address */ }
  }
  return found.sort((a, b) => b.rank - a.rank).map((f) => f.url)
}

export async function findLogo(site: string, via?: Web, ms = ALL_MS): Promise<Logo | null> {
  const signal = AbortSignal.timeout(ms)
  try {
    const page = await getPublic(site, { signal, maxBytes: PAGE_BYTES, over: 'cut' }, via)
    const named = /^text\/html\b/i.test(page.type) ? iconsIn(page.body.toString('utf8'), page.url) : []
    for (const url of [...named.slice(0, TRIES - 1), new URL('/apple-touch-icon.png', page.url)]) {
      if (signal.aborted) break
      const logo = await getPublic(url, { signal, maxBytes: LOGO_BYTES }, via).then((r) => asLogo(r.body), () => null)
      if (logo) return logo
    }
  } catch { /* their site is down, slow, or not one we may open */ }
  return null
}

/** Looks once for each website, after its owner confirmed their address. Never throws. */
export async function keepLogo(who: Asker, via?: Web): Promise<void> {
  try {
    const id = await personIdOf(who)
    const [r] = id ? await sql`update intro_people set logo_type = ${NONE} where id = ${id} and logo_type is null and email is not null returning site` : []
    const logo = r ? await findLogo(r.site, via) : null
    if (logo) await sql`update intro_people set logo = ${logo.bytes}, logo_type = ${logo.type} where id = ${id} and site = ${r.site}`
  } catch (e) {
    console.error(`intros: logo failed ${e instanceof Error ? e.name : 'unknown'}`)
  }
}

export function toLogo(r: Record<string, any> | undefined): Logo | null {
  return r?.logo && (r.logo_type === 'image/png' || r.logo_type === 'image/jpeg') ? { type: r.logo_type, bytes: r.logo } : null
}
/** cache: only for a logo that anyone may see. */
export function logoResponse(logo: Logo | null, cache = 'private, no-store'): Response {
  const safe = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" }
  if (!logo) return new Response(null, { status: 404, headers: { ...safe, 'Cache-Control': 'no-store' } })
  return new Response(new Uint8Array(logo.bytes), { headers: { ...safe, 'Content-Type': logo.type, 'Cache-Control': cache } })
}
/** Anyone's, for the owner: they look at it before others do. */
export async function logoForOwner(who: Asker, personId: number): Promise<Logo | null> {
  if (!isOwner(who.xUserId) || !Number.isSafeInteger(personId)) return null
  const [r] = await sql`select logo, logo_type from intro_people where id = ${personId}`
  return toLogo(r)
}

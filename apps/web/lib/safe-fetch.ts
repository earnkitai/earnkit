import { Resolver } from 'node:dns/promises'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

/**
 * GETs on a website that somebody typed: https on 443, every address of the host public, the connection made to the very address we
 * checked, every redirect checked again like a first address, one deadline for all of it, and a body cut off at a limit. The same rules
 * as apps/frontend/lib/v5/safe-fetch.ts. The resolver and the connection can be replaced, so tests never touch the network.
 */
export class NotFetched extends Error {}

export type Answer = { status: number; type: string; location?: string; length?: number; body: AsyncIterable<Uint8Array>; close: () => void }
export type Web = {
  resolve: (host: string, signal: AbortSignal) => Promise<string[]>
  connect: (url: URL, address: string, signal: AbortSignal) => Promise<Answer>
}

const REDIRECTS = 3
const blocked = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as [string, number][]) blocked.addSubnet(net, bits, 'ipv4')
// Of IPv6 only global unicast, which leaves out loopback, link-local, private, multicast and IPv4 in disguise; and of that not the special ranges.
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as [string, number][]) blocked.addSubnet(net, bits, 'ipv6')

export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip)
  if (ip.includes('%') || !v) return false
  return v === 4 ? !blocked.check(ip, 'ipv4') : global6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6')
}

const web: Web = {
  async resolve(host, signal) {
    const dns = new Resolver({ timeout: 2_000, tries: 2 })
    signal.addEventListener('abort', () => dns.cancel(), { once: true })
    const none = () => [] as string[]
    return (await Promise.all([dns.resolve4(host).catch(none), dns.resolve6(host).catch(none)])).flat()
  },
  connect: (url, address, signal) =>
    new Promise((done, fail) => {
      const req = https.get(
        {
          // The address we checked; the name is for the certificate and the site. No second look-up can lead elsewhere.
          host: address, servername: url.hostname, path: `${url.pathname}${url.search}`, agent: false, signal, maxHeaderSize: 16_384,
          headers: { Host: url.hostname, 'User-Agent': 'Mozilla/5.0 (compatible; EarnKit/1; +https://earnkit.com)', Accept: 'text/html,image/png,image/jpeg;q=0.9,*/*;q=0.1', 'Accept-Encoding': 'identity' },
        },
        (res) => done({
          status: res.statusCode ?? 0, type: res.headers['content-type'] ?? '', location: res.headers.location, length: Number(res.headers['content-length']) || undefined,
          body: res, close: () => res.destroy(),
        }),
      )
      req.on('error', fail)
    }),
}

/** The address behind this, once every one of the host's is public. */
async function vetted(url: URL, signal: AbortSignal, via: Web): Promise<string> {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) throw new NotFetched('not a plain https address')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const all = isIP(host) ? [host] : await via.resolve(host, signal)
  if (!all.length || !all.every(isPublicAddress)) throw new NotFetched('not a public address')
  // IPv4 first: more servers of ours can reach it.
  return all.find((a) => isIP(a) === 4) ?? all[0]
}

/** over: what to do with a longer body: refuse it, or read only so much of it. url: where it was in the end. Throws when there is nothing usable. */
export async function getPublic(address: string | URL, o: { signal: AbortSignal; maxBytes: number; over?: 'refuse' | 'cut' }, via: Web = web): Promise<{ url: URL; type: string; body: Buffer }> {
  let url = new URL(address)
  for (let hops = 0; hops <= REDIRECTS; hops++) {
    o.signal.throwIfAborted()
    const res = await via.connect(url, await vetted(url, o.signal, via), o.signal)
    try {
      if (res.status >= 300 && res.status < 400 && res.location) {
        url = new URL(res.location, url)
        continue
      }
      if (res.status !== 200) throw new NotFetched(`answered ${res.status}`)
      if (o.over !== 'cut' && (res.length ?? 0) > o.maxBytes) throw new NotFetched('too large')
      const parts: Uint8Array[] = []
      let size = 0
      for await (const part of res.body) {
        o.signal.throwIfAborted()
        parts.push(part)
        size += part.length
        if (size <= o.maxBytes) continue
        if (o.over !== 'cut') throw new NotFetched('too large')
        break
      }
      return { url, type: res.type, body: Buffer.concat(parts).subarray(0, o.maxBytes) }
    } finally {
      res.close()
    }
  }
  throw new NotFetched('too many redirects')
}

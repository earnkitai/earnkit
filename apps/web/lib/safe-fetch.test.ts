import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getPublic, isPublicAddress, type Answer, type Web } from './safe-fetch'

const PUBLIC = '93.184.216.34'
async function* bytes(...parts: (string | Uint8Array)[]) { for (const p of parts) yield Buffer.from(p as string) }
const answer = (o: Partial<Answer> & { text?: string } = {}): Answer => ({ status: 200, type: 'text/html', body: bytes(o.text ?? 'hello'), close: () => {}, ...o })
/** A web made of these pages; every host is public unless told otherwise. Remembers where it connected. */
function web(pages: Record<string, Answer>, dns: Record<string, string[]> = {}): Web & { went: string[] } {
  const went: string[] = []
  return {
    went,
    resolve: async (host) => dns[host] ?? [PUBLIC],
    connect: async (url, address) => { went.push(`${url.href} ${address}`); return pages[url.href] ?? answer({ status: 404 }) },
  }
}
const opts = () => ({ signal: AbortSignal.timeout(2_000), maxBytes: 100 })

test('only public addresses count, in every way to write an inside one', () => {
  for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700::1111']) assert.equal(isPublicAddress(ip), true, ip)
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fd12::1', 'fe80::1', 'fe80::1%en0', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'localhost', ''])
    assert.equal(isPublicAddress(ip), false, ip)
})

test('reads a public page, at the very address that was checked', async () => {
  const w = web({ 'https://site.example/': answer() })
  const r = await getPublic('https://site.example', opts(), w)
  assert.equal(r.body.toString(), 'hello')
  assert.deepEqual(w.went, [`https://site.example/ ${PUBLIC}`])
})

test('never connects inside our network, to another port, or without https', async () => {
  const w = web({}, { 'inside.example': ['10.0.0.5'], 'both.example': [PUBLIC, '127.0.0.1'], 'nowhere.example': [] })
  for (const url of ['https://inside.example/', 'https://both.example/', 'https://nowhere.example/', 'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://169.254.169.254/latest', 'http://site.example/', 'https://site.example:8443/', 'https://a:b@site.example/', 'file:///etc/passwd'])
    await assert.rejects(getPublic(url, opts(), w), (e) => e instanceof Error, url)
  assert.deepEqual(w.went, [])
})

test('a redirect is checked like a first address, and they end', async () => {
  const to = (location: string) => answer({ status: 302, location })
  const w = web({
    'https://ok.example/': to('/there'), 'https://ok.example/there': answer({ text: 'there' }),
    'https://in.example/': to('https://inside.example/'), 'https://plain.example/': to('http://ok.example/'), 'https://loop.example/': to('https://loop.example/'),
  }, { 'inside.example': ['192.168.0.1'] })
  assert.equal((await getPublic('https://ok.example/', opts(), w)).url.href, 'https://ok.example/there')
  for (const h of ['in', 'plain', 'loop']) await assert.rejects(getPublic(`https://${h}.example/`, opts(), w))
  assert.ok(!w.went.some((x) => x.includes('inside')))
  assert.equal(w.went.filter((x) => x.includes('loop')).length, 4)
})

test('a body over the limit is refused, or read only so far', async () => {
  const big = () => web({ 'https://site.example/': answer({ body: bytes('x'.repeat(80), 'y'.repeat(80), 'z') }), 'https://said.example/': answer({ length: 101 }) })
  await assert.rejects(getPublic('https://site.example/', opts(), big()), /too large/)
  await assert.rejects(getPublic('https://said.example/', opts(), big()), /too large/)
  assert.equal((await getPublic('https://site.example/', { ...opts(), over: 'cut' }, big())).body.length, 100)
})

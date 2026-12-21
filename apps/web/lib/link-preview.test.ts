import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isPublicAddress, linkPreview, MAX_BYTES, MAX_REDIRECTS, TIMEOUT_MS, type PreviewDeps, type PreviewResponse } from './link-preview'

const PUBLIC = '93.184.216.34'
const PAGE = '<html><head><title>Draftbase</title><meta property="og:description" content="Turn a messy idea into a launch post &amp; ship it."></head><body>hi</body></html>'

function res(status: number, headers: Record<string, string>, body = ''): PreviewResponse {
  const bytes = Buffer.from(body)
  return {
    status,
    headers,
    body: (async function* () {
      if (bytes.length) yield bytes
    })(),
    close() {},
  }
}

/** Scripted deps: DNS answers by host, responses by URL. Records every request (url and the IP it was pinned to). */
function deps(dns: Record<string, string[]>, pages: Record<string, () => PreviewResponse>, extra: Partial<PreviewDeps> = {}) {
  const asked: { url: string; ip: string }[] = []
  const d: Partial<PreviewDeps> = {
    resolve: async (host) => {
      if (!(host in dns)) throw new Error('ENOTFOUND')
      return dns[host]
    },
    get: async ({ url, ip }) => {
      asked.push({ url: url.toString(), ip })
      const p = pages[url.toString()]
      if (!p) return res(404, { 'content-type': 'text/html' })
      return p()
    },
    ...extra,
  }
  return { d, asked }
}

test('isPublicAddress rejects private, loopback, link-local, CGNAT, ULA, mapped and special ranges', () => {
  for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '100.127.255.254', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', 'ff02::1', 'not-an-ip'])
    assert.equal(isPublicAddress(ip), false, ip)
  for (const ip of [PUBLIC, '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111'])
    assert.equal(isPublicAddress(ip), true, ip)
})

test('linkPreview reads title and description from https html, pinned to the vetted IP', async () => {
  const { d, asked } = deps({ 'draftbase.app': [PUBLIC] }, { 'https://draftbase.app/': () => res(200, { 'content-type': 'text/html; charset=utf-8' }, PAGE) })
  assert.deepEqual(await linkPreview('https://draftbase.app/', d), { title: 'Draftbase', description: 'Turn a messy idea into a launch post & ship it.' })
  assert.deepEqual(asked, [{ url: 'https://draftbase.app/', ip: PUBLIC }])
})

test('linkPreview prefers og:title and falls back to meta description', async () => {
  const html = '<head><title>Long site title</title><meta content="Draftbase" property="og:title"><meta name="description" content="Ship faster"></head>'
  const { d } = deps({ 'a.co': [PUBLIC] }, { 'https://a.co/': () => res(200, { 'content-type': 'text/html' }, html) })
  assert.deepEqual(await linkPreview('https://a.co/', d), { title: 'Draftbase', description: 'Ship faster' })
})

test('linkPreview refuses non-https, IP literals, credentials, odd ports and long URLs before any request', async () => {
  const { d, asked } = deps({ 'draftbase.app': [PUBLIC] }, {})
  for (const u of ['http://draftbase.app/', 'ftp://draftbase.app/', 'https://93.184.216.34/', 'https://[::1]/', 'https://[2606:4700::1111]/', 'https://u:p@draftbase.app/', 'https://draftbase.app:8443/', 'not a url', `https://draftbase.app/${'a'.repeat(2100)}`])
    assert.equal(await linkPreview(u, d), null, u)
  assert.equal(asked.length, 0)
})

test('linkPreview refuses hosts that resolve to private, loopback or link-local addresses (any of them)', async () => {
  const { d, asked } = deps(
    { 'internal.example': ['10.0.0.5'], 'local.example': ['127.0.0.1'], 'meta.example': ['169.254.169.254'], 'mixed.example': [PUBLIC, '192.168.0.2'], 'v6.example': ['fd00::1'], 'localhost': ['127.0.0.1'] },
    {},
  )
  for (const h of ['internal.example', 'local.example', 'meta.example', 'mixed.example', 'v6.example', 'localhost', 'unknown.example'])
    assert.equal(await linkPreview(`https://${h}/`, d), null, h)
  assert.equal(asked.length, 0)
})

test('linkPreview follows at most 3 redirects and re-checks each one', async () => {
  const hop = (to: string) => () => res(301, { location: to })
  const ok = () => res(200, { 'content-type': 'text/html' }, PAGE)
  // three hops is fine
  let s = deps({ 'a.co': [PUBLIC], 'b.co': [PUBLIC] }, { 'https://a.co/': hop('/1'), 'https://a.co/1': hop('https://b.co/2'), 'https://b.co/2': hop('/3'), 'https://b.co/3': ok })
  assert.equal((await linkPreview('https://a.co/', s.d))?.title, 'Draftbase')
  assert.equal(MAX_REDIRECTS, 3)
  // a fourth is refused
  s = deps({ 'a.co': [PUBLIC] }, { 'https://a.co/': hop('/1'), 'https://a.co/1': hop('/2'), 'https://a.co/2': hop('/3'), 'https://a.co/3': hop('/4'), 'https://a.co/4': ok })
  assert.equal(await linkPreview('https://a.co/', s.d), null)
  assert.equal(s.asked.length, 4)
  // a redirect to a private host, an IP literal or http is refused before it is requested
  for (const to of ['https://inside.co/', 'https://10.0.0.1/', 'http://a.co/x']) {
    s = deps({ 'a.co': [PUBLIC], 'inside.co': ['10.0.0.1'] }, { 'https://a.co/': hop(to), 'https://inside.co/': ok, 'http://a.co/x': ok })
    assert.equal(await linkPreview('https://a.co/', s.d), null, to)
    assert.equal(s.asked.length, 1, to)
  }
})

test('linkPreview refuses non-html, error statuses and bodies over 512KB', async () => {
  assert.equal(MAX_BYTES, 512 * 1024)
  const big = '<title>x</title>' + 'a'.repeat(MAX_BYTES)
  const cases: [string, () => PreviewResponse][] = [
    ['json', () => res(200, { 'content-type': 'application/json' }, '{"title":"x"}')],
    ['no type', () => res(200, {}, PAGE)],
    ['500', () => res(500, { 'content-type': 'text/html' }, PAGE)],
    ['declared big', () => res(200, { 'content-type': 'text/html', 'content-length': String(MAX_BYTES + 1) }, '<title>x</title>')],
    ['streamed big', () => res(200, { 'content-type': 'text/html' }, big)],
  ]
  for (const [name, page] of cases) {
    const { d } = deps({ 'a.co': [PUBLIC] }, { 'https://a.co/': page })
    assert.equal(await linkPreview('https://a.co/', d), null, name)
  }
})

test('linkPreview gives up after the time limit (3s by default)', async () => {
  assert.equal(TIMEOUT_MS, 3000)
  const { d } = deps({ 'a.co': [PUBLIC] }, {}, {
    timeoutMs: 80,
    get: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
  })
  const t0 = Date.now()
  assert.equal(await linkPreview('https://a.co/', d), null)
  assert.ok(Date.now() - t0 < 1000)
  // a body that trickles past the limit is also cut
  const slow = deps({ 'a.co': [PUBLIC] }, {}, {
    timeoutMs: 80,
    get: async () => ({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: (async function* () {
        yield Buffer.from('<title>x')
        await new Promise((r) => setTimeout(r, 300))
        yield Buffer.from('</title>')
      })(),
      close() {},
    }),
  })
  assert.equal(await linkPreview('https://a.co/', slow.d), null)
})

test('linkPreview returns null when the page has neither title nor description', async () => {
  const { d } = deps({ 'a.co': [PUBLIC] }, { 'https://a.co/': () => res(200, { 'content-type': 'text/html' }, '<p>nothing</p>') })
  assert.equal(await linkPreview('https://a.co/', d), null)
})

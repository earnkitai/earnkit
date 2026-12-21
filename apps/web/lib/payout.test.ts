import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPublicClient, custom, encodeErrorResult, parseAbi } from 'viem'
import { mainnet } from 'viem/chains'
import { NAME_NOT_FOUND, isNameInput, makePayoutLimiter, resolvePayout, shortAddress, viemResolver, type NameResolver } from './payout'
import { BAD_ADDRESS } from './creator'

const MAYA = '0x5a5A5a5a5A5a5a5a5a5A5a5A5A5a5a5A5A5A5A5A'
const VIT = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
const DEAD = '0x000000000000000000000000000000000000dEaD'

function fake(names: Record<string, string>, opts: { slow?: boolean; fail?: boolean } = {}) {
  const calls: string[] = []
  const r: NameResolver = {
    async address(name) {
      calls.push(`a:${name}`)
      if (opts.fail) throw new Error('rpc down')
      if (opts.slow) await new Promise((res) => setTimeout(res, 500))
      const hit = names[name]
      return hit ? (hit as `0x${string}`) : null
    },
    async name(address) {
      calls.push(`n:${address}`)
      if (opts.fail) throw new Error('rpc down')
      if (opts.slow) await new Promise((res) => setTimeout(res, 500))
      const hit = Object.entries(names).find(([, a]) => a.toLowerCase() === address.toLowerCase())
      return hit ? hit[0] : null
    },
  }
  return { r, calls }
}

test('shortAddress keeps 0x plus 4, an ellipsis, and the last 4', () => {
  assert.equal(shortAddress('0xA2a2264a811A1e4FbDc7049fEbb285E0887e9f00'), '0xA2a2…9f00')
})

test('isNameInput: basenames and ENS names, not addresses or junk', () => {
  for (const ok of ['maya.base.eth', 'Maya.Base.Eth ', 'vitalik.eth', 'a-b.eth', 'sub.maya.eth']) assert.equal(isNameInput(ok), true, ok)
  for (const no of ['', '0x123', DEAD, 'maya', 'maya.base', '.eth', 'maya..eth', 'ma ya.eth', 'maya.eth/x']) assert.equal(isNameInput(no), false, no)
})

test('an address resolves to itself, checksummed, with its name when there is one', async () => {
  const { r } = fake({ 'maya.base.eth': MAYA })
  assert.deepEqual(await resolvePayout(MAYA.toLowerCase(), r), { address: MAYA, name: 'maya.base.eth' })
  assert.deepEqual(await resolvePayout(` ${DEAD} `, r), { address: DEAD, name: null })
})

test('a basename or ENS name resolves to its address and keeps the name', async () => {
  const { r } = fake({ 'maya.base.eth': MAYA, 'vitalik.eth': VIT })
  assert.deepEqual(await resolvePayout('Maya.Base.eth', r), { address: MAYA, name: 'maya.base.eth' })
  assert.deepEqual(await resolvePayout('vitalik.eth', r), { address: VIT, name: 'vitalik.eth' })
})

test('a name that does not resolve says so', async () => {
  const { r } = fake({})
  assert.deepEqual(await resolvePayout('nobody.base.eth', r), { error: NAME_NOT_FOUND })
  assert.equal(NAME_NOT_FOUND, "We couldn't find that name.")
})

test('junk and the zero address are not Base addresses', async () => {
  const { r, calls } = fake({})
  for (const bad of ['', '0x123', 'maya', '0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000DEAd']) {
    assert.deepEqual(await resolvePayout(bad, r), { error: BAD_ADDRESS }, bad)
  }
  assert.deepEqual(calls, [], 'junk never reaches the resolver')
})

test('a name that resolves to the zero address is not found', async () => {
  const { r } = fake({ 'zero.eth': '0x0000000000000000000000000000000000000000' })
  assert.deepEqual(await resolvePayout('zero.eth', r), { error: NAME_NOT_FOUND })
})

test('slow or failing lookups: names are not found, addresses still save without a name', async () => {
  const slow = fake({ 'maya.base.eth': MAYA }, { slow: true }).r
  assert.deepEqual(await resolvePayout('maya.base.eth', slow, { timeoutMs: 50 }), { error: NAME_NOT_FOUND })
  assert.deepEqual(await resolvePayout(MAYA, slow, { timeoutMs: 50 }), { address: MAYA, name: null })
  const down = fake({}, { fail: true }).r
  assert.deepEqual(await resolvePayout('maya.base.eth', down), { error: NAME_NOT_FOUND })
  assert.deepEqual(await resolvePayout(MAYA, down), { address: MAYA, name: null })
})

test('input longer than 255 characters never reaches the resolver', async () => {
  const { r, calls } = fake({})
  const long = `${'a'.repeat(300)}.base.eth`
  assert.ok('error' in (await resolvePayout(long, r)))
  assert.ok('error' in (await resolvePayout(`0x${'a'.repeat(300)}`, r)))
  assert.deepEqual(calls, [])
})

test('payoutAllowed: 10 per minute per account, then a wait', () => {
  const allow = makePayoutLimiter(10)
  const t = 1_000_000
  for (let i = 0; i < 10; i++) assert.equal(allow('u1', t), true, `try ${i}`)
  assert.equal(allow('u1', t), false)
  assert.equal(allow('u2', t), true, 'other accounts are not affected')
  assert.equal(allow('u1', t + 60_000), true, 'a minute later it opens again')
})

// A gateway URL a hostile .eth resolver could hand us: cloud metadata, link-local.
const EVIL = 'http://169.254.169.254/latest/meta-data/{sender}/{data}'
const OFFCHAIN_ABI = parseAbi(['error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)'])

/** A transport where every eth_call reverts with OffchainLookup pointing at EVIL (sender = the called contract). */
function hostileTransport() {
  return custom({
    async request({ method, params }: { method: string; params?: unknown }) {
      if (method === 'eth_chainId') return '0x1'
      if (method === 'eth_blockNumber') return '0x1'
      if (method === 'eth_call') {
        const to = (params as [{ to: `0x${string}` }])[0].to
        const data = encodeErrorResult({
          abi: OFFCHAIN_ABI,
          errorName: 'OffchainLookup',
          args: [to, [EVIL], '0x', '0x12345678', '0x'],
        })
        throw Object.assign(new Error('execution reverted'), { code: 3, data })
      }
      throw new Error(`unexpected ${method}`)
    },
  })
}

async function withFetchSpy<T>(f: (urls: string[]) => Promise<T>): Promise<T> {
  const urls: string[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input instanceof Request ? input.url : input))
    return new Response('{"data":"0x"}', { status: 200 })
  }) as typeof fetch
  try {
    return await f(urls)
  } finally {
    globalThis.fetch = real
  }
}

test('control: a default viem client WOULD follow the hostile gateway (so the next test means something)', async () => {
  await withFetchSpy(async (urls) => {
    const c = createPublicClient({ chain: mainnet, transport: hostileTransport() })
    await c.getEnsAddress({ name: 'evil.eth' }).catch(() => null)
    assert.ok(urls.some((u) => u.includes('169.254.169.254')), `fetched: ${urls.join(', ')}`)
  })
})

test('our resolver never follows CCIP gateways: no fetch for names or reverse lookups', async () => {
  await withFetchSpy(async (urls) => {
    const r = viemResolver({ ethTransport: hostileTransport(), baseTransport: hostileTransport() })
    assert.equal(await r.address('evil.eth').catch(() => null), null)
    assert.equal(await r.address('evil.base.eth').catch(() => null), null)
    assert.equal(await r.name('0x000000000000000000000000000000000000dEaD').catch(() => null), null)
    assert.deepEqual(urls, [])
  })
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NAME_NOT_FOUND, isNameInput, resolvePayout, shortAddress, type NameResolver } from './payout'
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

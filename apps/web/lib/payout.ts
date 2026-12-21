import { createPublicClient, getAddress, http, namehash, parseAbi, zeroAddress, type Transport } from 'viem'
import { base, mainnet } from 'viem/chains'
import { normalize } from 'viem/ens'
import { BAD_ADDRESS, normalisePayout } from './creator'
import { makeLimiter } from './rate-limit'

export const NAME_NOT_FOUND = "We couldn't find that name."
/** Longest ENS name we will look up; anything longer never reaches an RPC. */
const MAX_INPUT = 255

/** Forward and reverse name lookups. Either may return null; neither should be trusted to be fast. */
export type NameResolver = {
  address(name: string): Promise<`0x${string}` | null>
  name(address: `0x${string}`): Promise<string | null>
}

export type ResolvedPayout = { address: `0x${string}`; name: string | null }

/** 0xA2a2…9f00 */
export function shortAddress(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`
}

/** name.eth, name.base.eth, sub.name.eth: dot-separated labels ending in .eth. */
export function isNameInput(input: string): boolean {
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/i.test(input.trim())
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(null)
      },
    )
  })
}

/**
 * Turns what a creator typed or picked into a payout address. A basename or ENS name resolves to its
 * address and keeps the name; an address keeps its name if it has one (best effort). Never throws.
 */
export async function resolvePayout(
  input: string,
  resolver: NameResolver = getResolver(),
  opts: { timeoutMs?: number } = {},
): Promise<ResolvedPayout | { error: string }> {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw.length > MAX_INPUT) return { error: BAD_ADDRESS }
  const ms = opts.timeoutMs ?? 4000
  if (isNameInput(raw)) {
    let name: string
    try {
      name = normalize(raw)
    } catch {
      return { error: NAME_NOT_FOUND }
    }
    const found = await withTimeout(cached(resolver, `a:${name}`, () => resolver.address(name)), ms)
    const address = found ? normalisePayout(found) : null
    return address ? { address, name } : { error: NAME_NOT_FOUND }
  }
  const address = normalisePayout(raw)
  if (!address) return { error: BAD_ADDRESS }
  const name = await withTimeout(cached(resolver, `n:${address}`, () => resolver.name(address)), ms)
  return { address, name: typeof name === 'string' && name ? name : null }
}

// Short in-process memo so the check and the save that follows cost one lookup, not two.
const MEMO_MS = 5 * 60_000
const memos = new WeakMap<NameResolver, Map<string, { at: number; v: Promise<unknown> }>>()
function cached<T>(resolver: NameResolver, key: string, f: () => Promise<T>): Promise<T> {
  let memo = memos.get(resolver)
  if (!memo) memos.set(resolver, (memo = new Map()))
  const hit = memo.get(key)
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.v as Promise<T>
  if (memo.size > 500) memo.clear()
  const v = f()
  memo.set(key, { at: Date.now(), v })
  // A failed lookup is not remembered.
  v.catch(() => memo.delete(key))
  return v
}

// Basenames live on Base: registry -> resolver -> addr/name, read directly, no gateway.
const BASE_REGISTRY = '0xB94704422c2a1E396835A571837Aa5AE53285a95'
const BASE_REVERSE = '80002105.reverse' // ENSIP-11 coin type for Base (8453)
const REGISTRY_ABI = parseAbi(['function resolver(bytes32) view returns (address)'])
const RESOLVER_ABI = parseAbi(['function addr(bytes32) view returns (address)', 'function name(bytes32) view returns (string)'])

/**
 * ENS on Ethereum mainnet, basenames on Base. CCIP-read (ERC-3668) is OFF on both clients: a name's
 * resolver could otherwise point our server at any URL (internal hosts, cloud metadata). Names that only
 * resolve through an offchain gateway are reported as not found. Transports are injectable for tests.
 */
export function viemResolver(opts: { ethTransport?: Transport; baseTransport?: Transport } = {}): NameResolver {
  const eth = createPublicClient({
    chain: mainnet,
    ccipRead: false,
    transport:
      opts.ethTransport ?? http(process.env.KIT_ETH_RPC_URL || 'https://ethereum-rpc.publicnode.com', { timeout: 4000, retryCount: 0 }),
  })
  const bas = createPublicClient({
    chain: base,
    ccipRead: false,
    transport: opts.baseTransport ?? http(process.env.KIT_BASE_RPC_URL || 'https://mainnet.base.org', { timeout: 4000, retryCount: 0 }),
  })
  const onBase = async (node: `0x${string}`) => {
    const res = await bas.readContract({ address: BASE_REGISTRY, abi: REGISTRY_ABI, functionName: 'resolver', args: [node] })
    return res === zeroAddress ? null : res
  }
  const forward = async (name: string) => {
    if (name.endsWith('.base.eth')) {
      const node = namehash(name)
      const res = await onBase(node)
      if (!res) return null
      const a = await bas.readContract({ address: res, abi: RESOLVER_ABI, functionName: 'addr', args: [node] })
      return a && a !== zeroAddress ? getAddress(a) : null
    }
    const a = await eth.getEnsAddress({ name })
    return a ? getAddress(a) : null
  }
  return {
    address: forward,
    async name(address) {
      const viaBase = (async () => {
        const node = namehash(`${address.toLowerCase().slice(2)}.${BASE_REVERSE}`)
        const res = await onBase(node)
        if (!res) return null
        const n = await bas.readContract({ address: res, abi: RESOLVER_ABI, functionName: 'name', args: [node] })
        // A reverse record is only a claim: the name must point back to this address.
        if (!n || n.length > MAX_INPUT) return null
        const back = await forward(normalize(n))
        return back === address ? n : null
      })().catch(() => null)
      const viaEns = eth.getEnsName({ address }).catch(() => null)
      const [b, e] = await Promise.all([viaBase, viaEns])
      return b ?? e ?? null
    },
  }
}

/** Name lookups cost RPC calls: 10 checks or saves per minute per account (fixture mode: 1000, for e2e). */
export function makePayoutLimiter(max = process.env.KIT_FIXTURE_X === '1' && process.env.NODE_ENV !== 'production' ? 1000 : 10) {
  return makeLimiter(max, 60_000)
}
export const payoutAllowed = makePayoutLimiter()
export const TOO_MANY = 'Too many tries. Wait a minute.'

/** Test fixture names (KIT_FIXTURE_X=1 outside production): no network. */
export const FIXTURE_NAMES: Record<string, `0x${string}`> = {
  'maya.base.eth': '0x5a5A5a5a5A5a5a5a5a5A5a5A5A5a5a5A5A5A5A5A',
  'vitalik.eth': '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
}

export const fixtureResolver: NameResolver = {
  async address(name) {
    return FIXTURE_NAMES[name] ?? null
  },
  async name(address) {
    const hit = Object.entries(FIXTURE_NAMES).find(([, a]) => a.toLowerCase() === address.toLowerCase())
    return hit ? hit[0] : null
  },
}

let real: NameResolver | undefined
export function getResolver(): NameResolver {
  if (process.env.KIT_FIXTURE_X === '1' && process.env.NODE_ENV !== 'production') return fixtureResolver
  return (real ??= viemResolver())
}

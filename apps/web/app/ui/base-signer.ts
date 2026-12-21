'use client';

/**
 * Who signs the USDC authorization: Base Account, or Playwright's stand-in (set only by e2e, with
 * KIT_FAKE_ESCROW=1, and dropped from production builds). The server never trusts either: the fake escrow
 * is chosen on the server alone, and the real escrow checks every signature.
 */
export type Signer = { address: string; sign: (json: string) => Promise<string>; balance?: string };
type TestSigner = { address: string; balance?: string; signTypedData: (json: string) => Promise<string> };
declare global {
  interface Window {
    __kitTestSigner?: TestSigner;
  }
}

export type Provider = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };

const EIP712_DOMAIN = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
];

async function baseSigner(chainId: number, cache: { current: Provider | null }): Promise<Signer | null> {
  if (!cache.current) {
    const { createBaseAccountSDK } = await import('@base-org/account');
    cache.current = createBaseAccountSDK({ appName: 'EarnKit', appChainIds: [chainId] }).getProvider() as Provider;
  }
  const p = cache.current;
  const accounts = (await p.request({ method: 'eth_requestAccounts' })) as string[];
  const address = accounts?.[0];
  if (!address) return null;
  try {
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${chainId.toString(16)}` }] });
  } catch {
    // Already on it, or the wallet picks the chain from the signature's domain.
  }
  return {
    address,
    sign: async (json) => (await p.request({ method: 'eth_signTypedData_v4', params: [address, json] })) as string,
  };
}

export async function getSigner(chainId: number, cache: { current: Provider | null }): Promise<Signer | null> {
  const test = process.env.NODE_ENV !== 'production' && typeof window !== 'undefined' ? window.__kitTestSigner : undefined;
  if (test) return { address: test.address, balance: test.balance, sign: (json) => test.signTypedData(json) };
  return baseSigner(chainId, cache);
}

type WireTyped = { domain: unknown; types: Record<string, unknown>; primaryType: string; message: Record<string, unknown> };

/** The eth_signTypedData_v4 JSON for the server's typed data, signed from `from`. */
export function typedDataJson(td: WireTyped, from: string): string {
  return JSON.stringify({ ...td, types: { EIP712Domain: EIP712_DOMAIN, ...td.types }, message: { ...td.message, from } });
}

/** USDC base units (6 decimals, a decimal string) to "$594" or "$594.5". */
export function usdc(units: string): string {
  const n = Number(BigInt(units)) / 1e6;
  return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, PencilSimple } from '@phosphor-icons/react';
import { BasePayButton } from './BasePayButton';
import { balanceAction, bookAction, payAction, previewAction } from '../book/actions';

const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const ADD_FUNDS = 'https://keys.coinbase.com';
const MAX_BRIEF = 1000;
/** Reuse a created booking for a retry while its 30-minute signing window has room. */
const REUSE_MS = 20 * 60_000;

type Created = Extract<Awaited<ReturnType<typeof bookAction>>, { code: string }>;
type Signer = { address: string; sign: (json: string) => Promise<string>; balance?: string };

/**
 * Playwright's stand-in for Base Account (set only by e2e, with KIT_FAKE_ESCROW=1). The server never
 * trusts it: the fake escrow is chosen on the server alone, and the real escrow checks every signature.
 */
type TestSigner = { address: string; balance?: string; signTypedData: (json: string) => Promise<string> };
declare global {
  interface Window {
    __kitTestSigner?: TestSigner;
  }
}

const EIP712_DOMAIN = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
];

type Provider = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };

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

/**
 * The book form inside the sheet: link, brief (prefilled from the link), optional email, the money
 * rows and Pay on Base. Pay: create the booking (pending), connect Base Account, check USDC, sign the
 * USDC authorization, submit it (the server authorizes into escrow), then open the Booked page.
 */
export function PayOnBase({
  handle,
  format,
  formatLabel,
  price,
  fee,
  email: savedEmail,
}: {
  handle: string;
  format: string;
  formatLabel: string;
  price: number;
  fee: number;
  email: string | null;
}) {
  const router = useRouter();
  const total = Math.round((price + fee) * 100) / 100;
  const [link, setLink] = useState('');
  const [brief, setBrief] = useState('');
  const [email, setEmail] = useState(savedEmail ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [short, setShort] = useState(false);
  const [filling, setFilling] = useState(false);
  const created = useRef<{ key: string; at: number; r: Created; sig?: { address: string; signature: string } } | null>(null);
  const provider = useRef<Provider | null>(null);
  const briefRef = useRef<HTMLTextAreaElement>(null);

  const prefill = async () => {
    const url = link.trim();
    if (!url.startsWith('https://') || brief.trim()) return;
    setFilling(true);
    try {
      const p = await previewAction(url);
      if (!p) return;
      const text = [p.title, p.description].filter(Boolean).map((s) => s!.replace(/[.\s]+$/, '')).join('. ');
      if (text) setBrief((b) => (b.trim() ? b : `${text}.`.slice(0, MAX_BRIEF)));
    } catch {
      // No preview: they write it.
    } finally {
      setFilling(false);
    }
  };

  const pay = async () => {
    if (busy) return;
    setError(null);
    setShort(false);
    if (!brief.trim()) {
      setError('Add a brief.');
      briefRef.current?.focus();
      return;
    }
    const key = JSON.stringify([handle, format, brief.trim(), link.trim(), email.trim()]);
    try {
      setBusy('Paying');
      let c = created.current;
      if (!c || c.key !== key || Date.now() - c.at > REUSE_MS) {
        const r = await bookAction({ handle, format, brief, link: link.trim() || undefined, email: email.trim() || undefined });
        if ('error' in r) {
          setError(r.error);
          return;
        }
        c = created.current = { key, at: Date.now(), r };
      }

      if (!c.sig) {
        setBusy('Confirm in Base');
        // Dropped from production builds entirely: only `next dev` under Playwright can use it.
        const test = process.env.NODE_ENV !== 'production' && typeof window !== 'undefined' ? window.__kitTestSigner : undefined;
        const signer: Signer | null = test
          ? { address: test.address, balance: test.balance, sign: (json) => test.signTypedData(json) }
          : await baseSigner(c.r.chainId, provider);
        if (!signer) {
          setError("Couldn't reach Base. Try again.");
          return;
        }
        const have = signer.balance ?? (await balanceAction(signer.address));
        if (have !== null && BigInt(have) < BigInt(c.r.paymentInfo.maxAmount)) {
          setShort(true);
          return;
        }
        const td = c.r.typedData;
        const json = JSON.stringify({
          ...td,
          types: { EIP712Domain: EIP712_DOMAIN, ...td.types },
          message: { ...td.message, from: signer.address },
        });
        const signature = await signer.sign(json);
        c.sig = { address: signer.address, signature };
      }

      setBusy('Paying');
      const r = await payAction(c.r.code, c.sig.address, c.sig.signature);
      if ('error' in r) {
        setError(r.error);
        // A booking that can't take this payment any more starts over on the next tap.
        if (/Book again|doesn't match/.test(r.error)) created.current = null;
        return;
      }
      router.push(`/b/${c.r.code}`);
    } catch (e) {
      const code = (e as { code?: number })?.code;
      if (code !== 4001) setError("Couldn't reach Base. Try again.");
    } finally {
      setBusy(null);
    }
  };

  if (short)
    return (
      <div className="bkshort">
        <p className="bkneed">You need {money(total)} USDC on Base.</p>
        <a className="btn ghost bkadd" href={ADD_FUNDS} target="_blank" rel="noopener noreferrer">
          Add funds <ArrowUpRight size={14} />
        </a>
        <BasePayButton label="Try again" onClick={pay} disabled={!!busy} />
      </div>
    );

  return (
    <form
      className="bkform"
      onSubmit={(e) => {
        e.preventDefault();
        pay();
      }}
    >
      <label className="bkfield">
        <span className="fnt bklab">Your link (optional)</span>
        <input
          type="url"
          inputMode="url"
          className="bkin"
          placeholder="https://"
          autoComplete="url"
          maxLength={500}
          value={link}
          onChange={(e) => setLink(e.target.value)}
          onBlur={prefill}
        />
      </label>
      <label className="brief bkbrief">
        <span className="fnt bklab bkbl">
          <span>Brief</span>
          <PencilSimple size={14} aria-hidden="true" />
        </span>
        <textarea
          ref={briefRef}
          className="bkta"
          rows={3}
          maxLength={MAX_BRIEF}
          placeholder={filling ? 'Reading your link' : 'What should they show?'}
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
        />
      </label>
      <label className="bkfield">
        <span className="fnt bklab">Email (optional)</span>
        <input
          type="email"
          className="bkin"
          placeholder="For updates on this booking"
          autoComplete="email"
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <div className="sum">
        <div>
          <span className="mut">{formatLabel}</span>
          <span>{money(price)}</span>
        </div>
        <div>
          <span className="mut">Fee</span>
          <span>{money(fee)}</span>
        </div>
        <div className="tot">
          <span>Total</span>
          <span>{money(total)}</span>
        </div>
      </div>
      {error && (
        <p className="bkerr" role="alert">
          {error}
        </p>
      )}
      <BasePayButton type="submit" label={busy ?? 'Pay on Base'} disabled={!!busy} aria-busy={!!busy} className="paybtn bkpay" />
    </form>
  );
}

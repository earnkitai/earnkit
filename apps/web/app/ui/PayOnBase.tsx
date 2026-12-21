'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, PencilSimple } from '@phosphor-icons/react';
import { BasePayButton } from './BasePayButton';
import { balanceAction, bookAction, payAction, previewAction } from '../book/actions';
import { getSigner, typedDataJson, usdc, type Provider } from './base-signer';

const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const ADD_FUNDS = 'https://keys.coinbase.com';
const MAX_BRIEF = 1000;
/** Reuse a created booking for a retry while its 30-minute signing window has room. */
const REUSE_MS = 20 * 60_000;

type Created = Extract<Awaited<ReturnType<typeof bookAction>>, { code: string }>;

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
  firstFree = false,
  email: savedEmail,
  prefill,
}: {
  handle: string;
  format: string;
  formatLabel: string;
  price: number;
  fee: number;
  /** The founder's first booking: no fee (the server decides again when it creates the booking). */
  firstFree?: boolean;
  email: string | null;
  /** Book again: the brief and link of an earlier booking of theirs. */
  prefill?: { brief: string; link: string | null } | null;
}) {
  const router = useRouter();
  const shownFee = firstFree ? 0 : fee;
  const shownTotal = Math.round((price + shownFee) * 100) / 100;
  const [link, setLink] = useState(prefill?.link ?? '');
  const [brief, setBrief] = useState(prefill?.brief ?? '');
  const [email, setEmail] = useState(savedEmail ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [short, setShort] = useState<string | null>(null);
  /** M4: one Pay at a time, even before React re-renders the disabled button. */
  const paying = useRef(false);
  /** M3: the total the server built the payment for (6 decimals), once a booking exists. */
  const [serverTotal, setServerTotal] = useState<{ format: string; total: string } | null>(null);
  const [filling, setFilling] = useState(false);
  const created = useRef<{ key: string; at: number; r: Created; sig?: { address: string; signature: string } } | null>(null);
  const provider = useRef<Provider | null>(null);
  const briefRef = useRef<HTMLTextAreaElement>(null);

  const fillFromLink = async () => {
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
    if (busy || paying.current) return;
    setError(null);
    setShort(null);
    if (!brief.trim()) {
      setError('Add a brief.');
      briefRef.current?.focus();
      return;
    }
    const key = JSON.stringify([handle, format, brief.trim(), link.trim(), email.trim()]);
    paying.current = true;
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
        setServerTotal({ format, total: usdc(r.paymentInfo.maxAmount) });
      }

      if (!c.sig) {
        setBusy('Confirm in Base');
        const signer = await getSigner(c.r.chainId, provider);
        if (!signer) {
          setError("Couldn't reach Base. Try again.");
          return;
        }
        const have = signer.balance ?? (await balanceAction(signer.address));
        // M3: what the server will authorize, not the sheet's own sum.
        if (have !== null && BigInt(have) < BigInt(c.r.paymentInfo.maxAmount)) {
          setShort(usdc(c.r.paymentInfo.maxAmount));
          return;
        }
        const signature = await signer.sign(typedDataJson(c.r.typedData, signer.address));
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
      paying.current = false;
      setBusy(null);
    }
  };

  if (short)
    return (
      <div className="bkshort">
        <p className="bkneed">You need {short} USDC on Base.</p>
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
          onBlur={fillFromLink}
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
          <span>{firstFree ? '$0 · first booking' : money(shownFee)}</span>
        </div>
        <div className="tot">
          <span>Total</span>
          <span>{serverTotal?.format === format ? serverTotal.total : money(shownTotal)}</span>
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

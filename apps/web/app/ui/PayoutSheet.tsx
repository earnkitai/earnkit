'use client';

import { useEffect, useRef, useState } from 'react';
import { BasePayButton } from './BasePayButton';

/**
 * "Where should founders pay you?" Bottom sheet on phones, centred card on desktop.
 * Get paid on Base (Base Account) or paste your own wallet. `onAddress` returns an error message or nothing.
 */
export function PayoutSheet({
  open,
  onClose,
  onAddress,
}: {
  open: boolean;
  onClose: () => void;
  onAddress: (address: string) => Promise<string | undefined>;
}) {
  const [own, setOwn] = useState(false);
  const [addr, setAddr] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (own) field.current?.focus();
  }, [own]);

  if (!open) return null;

  const submit = async (a: string) => {
    setBusy(true);
    setError(null);
    try {
      const err = await onAddress(a);
      if (err) setError(err);
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const base = async () => {
    setError(null);
    setBusy(true);
    let account: string | undefined;
    try {
      const { createBaseAccountSDK } = await import('@base-org/account');
      const provider = createBaseAccountSDK({ appName: 'EarnKit' }).getProvider();
      const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[];
      account = accounts?.[0];
    } catch (e) {
      const code = (e as { code?: number })?.code;
      if (code !== 4001) setError("Couldn't reach Base. Try again, or use your own wallet.");
    }
    setBusy(false);
    if (account) await submit(account);
  };

  return (
    <div className="psh" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="pshc" role="dialog" aria-modal="true" aria-labelledby="psh-title">
        <div className="pshgrab" aria-hidden="true" />
        <h2 id="psh-title" className="psht">Where should founders pay you?</h2>
        <p className="pshs mut">USDC on Base. Money is locked before you say yes.</p>
        <BasePayButton ref={first} label="Get paid on Base" onClick={base} disabled={busy} />
        {own ? (
          <form
            className="pshown"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) submit(addr);
            }}
          >
            <input
              ref={field}
              className="pshin"
              type="text"
              aria-label="Wallet address"
              placeholder="0x..."
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={addr}
              onChange={(e) => {
                setAddr(e.target.value);
                setError(null);
              }}
            />
            <button type="submit" className="btn" disabled={busy}>
              Save
            </button>
          </form>
        ) : (
          <button type="button" className="pshlink" onClick={() => setOwn(true)}>
            Use my own wallet
          </button>
        )}
        <p className="psherr" role="alert">
          {error}
        </p>
      </div>
    </div>
  );
}

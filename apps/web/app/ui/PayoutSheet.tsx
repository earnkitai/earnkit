'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle, ClipboardText } from '@phosphor-icons/react';
import { BasePayButton } from './BasePayButton';
import { checkPayout } from './payout-actions';

type Picked = { input: string; address: string; name: string | null; short: string; via: 'base' | 'wallet' };

/** "Paid to maya.base.eth" (with the short address under it), or "Paid to 0xA2a2…9f00". */
export function PaidTo({ name, short, children }: { name: string | null; short: string; children?: React.ReactNode }) {
  return (
    <div className="paid">
      <div className="paidic" aria-hidden="true">
        <CheckCircle size={22} weight="fill" />
      </div>
      <div className="paidt">
        <div className="paidl">
          Paid to <strong>{name ?? short}</strong>
        </div>
        {name && <div className="paids mut">{short}</div>}
      </div>
      {children}
    </div>
  );
}

/** Opens Base Account and gives the address picked there; null when they close it. Throws when Base can't be reached. */
export async function baseAddress(): Promise<string | null> {
  try {
    const { createBaseAccountSDK } = await import('@base-org/account');
    const provider = createBaseAccountSDK({ appName: 'EarnKit' }).getProvider();
    const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[];
    return accounts?.[0] ?? null;
  } catch (e) {
    if ((e as { code?: number })?.code === 4001) return null;
    throw e;
  }
}

/**
 * "Where should founders pay you?" Bottom sheet on phones, centred card on desktop.
 * Pick: get paid on Base (Base Account), or type a wallet, basename or ENS name.
 * Confirm: "Paid to ..." with Change, then `confirmLabel`. `onConfirm` gets what was picked
 * (address or name, checked again on the server) and returns an error message or nothing.
 * askEmail (Task 9): the confirm step also asks "Where should we tell you about bookings?" (optional);
 * `confirmLabel` sends what was typed, Skip sends nothing (email undefined).
 * from (v8.0): the first choice was made on the page behind it: an address from Base Account to check, or 'wallet' to type one.
 * typed (v8.0): keeps an address typed here while the sheet is closed, so Escape never loses it.
 */
export function PayoutSheet({
  open,
  onClose,
  onConfirm,
  confirmLabel,
  note,
  askEmail,
  from,
  typed,
}: {
  open: boolean;
  onClose: () => void;
  /** via: 'base' when picked through Base Account, 'wallet' when typed or pasted. */
  onConfirm: (input: string, via: 'base' | 'wallet', email?: string) => Promise<string | undefined>;
  confirmLabel: string;
  /** A short line under the title, e.g. "Applies to new bookings." */
  note?: string;
  /** Ask for an email for booking notifications beside the address (optional, Skip allowed). */
  askEmail?: boolean;
  from?: { base: string } | 'wallet';
  typed?: { current: string };
}) {
  const [email, setEmail] = useState('');
  const [own, setOwn] = useState(from === 'wallet');
  const [addr, setAddr] = useState(typed?.current ?? '');
  const [picked, setPicked] = useState<Picked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [canPaste, setCanPaste] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const go = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (typed) typed.current = addr;
  }, [typed, addr]);

  useEffect(() => {
    setCanPaste(typeof navigator !== 'undefined' && !!navigator.clipboard?.readText);
  }, []);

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
    if (own && !picked) field.current?.focus();
  }, [own, picked]);

  useEffect(() => {
    if (picked) go.current?.focus();
  }, [picked]);

  const check = async (input: string, via: 'base' | 'wallet') => {
    setBusy(true);
    setError(null);
    try {
      const r = await checkPayout(input);
      if ('error' in r) setError(r.error);
      // An address stays an address; a typed name is resolved again on save.
      else setPicked({ ...r, via, input: input.trim().toLowerCase().startsWith('0x') ? r.address : (r.name ?? r.address) });
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (typeof from === 'object') void check(from.base, 'base');
    // Once, as it opens.
  }, []);

  if (!open) return null;

  const confirm = async (skip = false) => {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      const typed = askEmail && !skip && email.trim() ? email.trim() : undefined;
      const err = await onConfirm(picked.input, picked.via, typed);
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
    let account: string | null = null;
    try {
      account = await baseAddress();
    } catch {
      setError("Couldn't reach Base. Try again, or use your own wallet.");
    }
    setBusy(false);
    if (account) await check(account, 'base');
  };

  const paste = async () => {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (t) {
        setAddr(t.slice(0, 120));
        setError(null);
      }
    } catch {
      // Clipboard blocked: typing still works.
    }
    field.current?.focus();
  };

  return (
    <div className="psh" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="pshc" role="dialog" aria-modal="true" aria-labelledby="psh-title">
        <div className="pshgrab" aria-hidden="true" />
        <h2 id="psh-title" className="psht">Where should founders pay you?</h2>
        <p className="pshs mut">{note ?? 'USDC on Base. The founder locks it after you say yes.'}</p>
        {picked ? (
          <>
            <PaidTo name={picked.name} short={picked.short}>
              <button
                type="button"
                className="paidch"
                disabled={busy}
                onClick={() => {
                  setPicked(null);
                  setError(null);
                }}
              >
                Change
              </button>
            </PaidTo>
            {askEmail && (
              <form
                className="pshemail"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!busy) confirm();
                }}
              >
                <label htmlFor="psh-email" className="pshel">
                  Where should we tell you about bookings?
                </label>
                <input
                  id="psh-email"
                  className="pshin"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  placeholder="you@example.com (optional)"
                  maxLength={254}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setError(null);
                  }}
                />
              </form>
            )}
            <button ref={go} type="button" className="btn pshgo" disabled={busy} onClick={() => confirm()}>
              {confirmLabel}
            </button>
            {askEmail && (
              <button type="button" className="pshlink" disabled={busy} onClick={() => confirm(true)}>
                Skip
              </button>
            )}
          </>
        ) : (
          <>
            <BasePayButton ref={first} label="Get paid on Base" onClick={base} disabled={busy} />
            {own ? (
              <form
                className="pshown"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!busy) check(addr, 'wallet');
                }}
              >
                <div className="pshfield">
                  <input
                    ref={field}
                    className="pshin"
                    type="text"
                    aria-label="Wallet address or name"
                    placeholder="0x... or name.base.eth"
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={120}
                    value={addr}
                    onChange={(e) => {
                      setAddr(e.target.value);
                      setError(null);
                    }}
                  />
                  {canPaste && !addr && (
                    <button type="button" className="pshpaste" onClick={paste}>
                      <ClipboardText size={15} />
                      Paste
                    </button>
                  )}
                </div>
                <button type="submit" className="btn" disabled={busy || !addr.trim()}>
                  {busy ? 'Checking' : 'Next'}
                </button>
              </form>
            ) : (
              <button type="button" className="pshlink" onClick={() => setOwn(true)}>
                Use my own wallet
              </button>
            )}
          </>
        )}
        <p className="psherr" role="alert">
          {error}
        </p>
      </div>
    </div>
  );
}

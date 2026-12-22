'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { counterAction } from '../../b/[code]/actions';
import { Sheet } from './Sheet';
import { WalletStep } from './WalletStep';
import { short } from './format';

/**
 * Counter: a new price, a new date, or both, once. The founder answers within 48 hours; if they take it, it is
 * a yes with no further step from the creator, so the wallet is asked here when none is saved.
 */
export function CounterSheet({
  code,
  founder,
  priceCents,
  preferredDay,
  minDay,
  maxDay,
  payoutSaved,
  onClose,
}: {
  code: string;
  founder: string;
  priceCents: number;
  /** The founder's preferred date, YYYY-MM-DD (UTC). */
  preferredDay: string;
  /** The earliest a counter's date may be (5 days out). */
  minDay: string;
  maxDay: string;
  payoutSaved: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [price, setPrice] = useState(String(priceCents / 100));
  const [date, setDate] = useState(preferredDay < minDay ? minDay : preferredDay);
  const [note, setNote] = useState('');
  const [wallet, setWallet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const newCents = Math.round(Number(price) * 100);
  const priceChanged = Number.isFinite(newCents) && newCents !== priceCents;
  const dateChanged = date !== preferredDay;

  const send = async (payout?: string, via?: 'base' | 'wallet'): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await counterAction(code, {
        priceCents: priceChanged ? newCents : null,
        dueAt: dateChanged ? date : null,
        note: note.trim() || undefined,
        payout,
        via,
      });
      if ('error' in r) setError(r.error);
      else {
        onClose();
        router.refresh();
      }
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const go = () => {
    if (busy) return;
    if (!priceChanged && !dateChanged) {
      setError('Change the price or the date.');
      return;
    }
    if (!payoutSaved) setWallet(true);
    else void send();
  };

  return (
    <>
      <Sheet title="Counter" onClose={onClose} busy={busy}>
        <p className="mut cbshs">{founder} has 48 hours to take it. You can counter once.</p>
        <label className="cbrow">
          <span className="fnt">Price</span>
          <span className="cbpr">
            $
            <input type="number" inputMode="decimal" aria-label="Price" min={1} step={1} value={price} onChange={(e) => setPrice(e.target.value)} />
          </span>
        </label>
        <label className="cbrow">
          <span className="fnt">Post by</span>
          <span className="cbdate">
            <b aria-hidden="true">{short(date)}</b>
            <input type="date" aria-label="Post by" min={minDay} max={maxDay} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </span>
        </label>
        <textarea className="cbnote" aria-label="Note" rows={3} maxLength={500} placeholder="A note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        {error && !wallet && (
          <p className="bkerr cberr" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="btn cbgo" onClick={go} disabled={busy} aria-busy={busy}>
          {busy ? 'Sending' : `Send to ${founder}`}
        </button>
      </Sheet>
      {wallet && (
        <WalletStep
          label="Send counter"
          onClose={() => setWallet(false)}
          onConfirm={async (input, via) => {
            await send(input, via);
            setWallet(false);
            return undefined;
          }}
        />
      )}
    </>
  );
}

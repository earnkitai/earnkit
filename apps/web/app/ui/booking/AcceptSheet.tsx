'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { acceptAction } from '../../b/[code]/actions';
import { Sheet } from './Sheet';
import { WalletStep } from './WalletStep';
import { short } from './format';

/**
 * Accept: the post date (prefilled with the founder's preferred date), then the wallet when none is saved.
 * The yes sends no money anywhere: the founder pays after it. The wallet is fixed at this yes.
 */
export function AcceptSheet({
  code,
  founder,
  price,
  dueDay,
  minDay,
  maxDay,
  payoutSaved,
  onClose,
}: {
  code: string;
  founder: string;
  /** The money line, like "$540". */
  price: string;
  /** YYYY-MM-DD (UTC) */
  dueDay: string;
  minDay: string;
  maxDay: string;
  payoutSaved: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [date, setDate] = useState(dueDay);
  const [wallet, setWallet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (payout?: string, via?: 'base' | 'wallet'): Promise<string | undefined> => {
    setBusy(true);
    setError(null);
    try {
      const r = await acceptAction(code, { dueAt: date, payout, via });
      if ('error' in r) {
        setError(r.error);
        return r.error;
      }
      onClose();
      router.refresh();
    } catch {
      setError('Something went wrong. Try again.');
      return 'Something went wrong. Try again.';
    } finally {
      setBusy(false);
    }
  };

  const go = () => {
    if (busy) return;
    if (!payoutSaved) setWallet(true);
    else void send();
  };

  return (
    <>
      <Sheet title="Accept" onClose={onClose} busy={busy}>
        <p className="mut cbshs">
          {founder} pays {price} after you say yes. You are paid 24 hours after it&apos;s live.
        </p>
        <label className="cbrow">
          <span className="fnt">Post by</span>
          <span className="cbdate">
            <b aria-hidden="true">{short(date)}</b>
            <input type="date" aria-label="Post by" min={minDay} max={maxDay} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </span>
        </label>
        {error && !wallet && (
          <p className="bkerr cberr" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="btn cbgo" onClick={go} disabled={busy} aria-busy={busy}>
          {busy ? 'Accepting' : 'Accept'}
        </button>
      </Sheet>
      {wallet && (
        <WalletStep
          label="Accept"
          onClose={() => setWallet(false)}
          onConfirm={async (input, via) => {
            const err = await send(input, via);
            if (err) setWallet(false);
            return undefined;
          }}
        />
      )}
    </>
  );
}

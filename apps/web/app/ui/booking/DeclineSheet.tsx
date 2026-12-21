'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { declineAction } from '../../b/[code]/actions';
import { Sheet } from './Sheet';

const REASONS = ['Busy', 'Not a fit', 'Price'] as const;

/** Mock 8c: decline, reason optional. The founder's money goes back at once. */
export function DeclineSheet({ code, founder, total, onClose }: { code: string; founder: string; total: string; onClose: () => void }) {
  const router = useRouter();
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decline = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await declineAction(code, reason ?? undefined);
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

  return (
    <Sheet title="Decline?" onClose={onClose} busy={busy}>
      <p className="mut cbshs">
        {founder} gets their {total} back right away.
      </p>
      <div className="cbchips" role="group" aria-label="Reason (optional)">
        {REASONS.map((r) => (
          <button key={r} type="button" className={`cbchip${reason === r ? ' on' : ''}`} aria-pressed={reason === r} onClick={() => setReason(reason === r ? null : r)}>
            {r}
          </button>
        ))}
      </div>
      {error && (
        <p className="bkerr cberr" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn cbgo" onClick={decline} disabled={busy} aria-busy={busy}>
        {busy ? 'Declining' : 'Decline'}
      </button>
      <button type="button" className="cbkeep" onClick={onClose} disabled={busy}>
        Keep it
      </button>
    </Sheet>
  );
}

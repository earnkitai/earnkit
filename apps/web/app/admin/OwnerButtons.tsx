'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { droppedAction, refundAction, releaseAction, voidOldAction } from './actions';

type Item = {
  code: string;
  why: 'flagged' | 'tx' | 'old_payment' | 'stuck' | 'stale_closed' | 'overdue';
  nonce?: number;
  canDrop?: boolean;
  /** act would take it now (lib/booking/admin.ts). */
  canRelease: boolean;
  canRefund: boolean;
};

/** One row's buttons. Each is one tap; the page refreshes after. */
export function OwnerButtons({ item }: { item: Item }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);

  const run = async (f: () => Promise<{ ok: true } | { error: string }>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      const r = await f();
      if ('error' in r) setError(r.error);
      else router.refresh();
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="adbtns">
      {(item.why === 'flagged' || item.why === 'stuck') && item.canRelease && (
        <button type="button" className="btn sm" disabled={busy} onClick={() => run(() => releaseAction(item.code))}>
          Release
        </button>
      )}
      {(item.why === 'flagged' || item.why === 'stuck') && item.canRefund && (
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(() => refundAction(item.code))}>
          Refund
        </button>
      )}
      {item.why === 'tx' && item.nonce !== undefined && item.canDrop && (
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(() => droppedAction(item.nonce!))}>
          Mark tx dropped
        </button>
      )}
      {(item.why === 'old_payment' || item.why === 'stale_closed') && (
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(() => voidOldAction(item.code))}>
          Void old payment
        </button>
      )}
      {error && (
        <p className="bkerr" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

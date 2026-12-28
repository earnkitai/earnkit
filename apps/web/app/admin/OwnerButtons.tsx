'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { droppedAction, forgetEmailAction, refundAction, releaseAction } from './actions';

type Item = {
  code: string;
  why: 'flagged' | 'tx' | 'stuck' | 'overdue';
  nonce?: number;
  canDrop?: boolean;
  /** act would take it now (lib/booking/admin.ts). */
  canRelease: boolean;
  canRefund: boolean;
  /** A call: who gets how much, on the button ("Pay @maya $200"). */
  words?: { release: string; refund: string };
};

type Out = { ok: true } | { error: string };

/** One tap at a time; the page refreshes after. */
function useOwnerTap() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = useRef(false);
  const run = async (f: () => Promise<Out>) => {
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
  return { busy, error, run };
}

/** Deletes an email from every saved search. */
export function ForgetEmail({ email }: { email: string }) {
  const { busy, error, run } = useOwnerTap();
  return (
    <span className="adbtns">
      {email}
      <button type="button" className="btn ghost sm" disabled={busy} aria-label={`Delete ${email}`} onClick={() => run(() => forgetEmailAction(email))}>
        Delete
      </button>
      {error && (
        <span className="bkerr" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

/** One row's buttons. Each is one tap; the page refreshes after. */
export function OwnerButtons({ item }: { item: Item }) {
  const { busy, error, run } = useOwnerTap();

  return (
    <div className="adbtns">
      {(item.why === 'flagged' || item.why === 'stuck' || item.why === 'overdue') && item.canRelease && (
        <button type="button" className="btn sm" disabled={busy} onClick={() => run(() => releaseAction(item.code))}>
          {item.words?.release ?? 'Release'}
        </button>
      )}
      {(item.why === 'flagged' || item.why === 'stuck' || item.why === 'overdue') && item.canRefund && (
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(() => refundAction(item.code))}>
          {item.words?.refund ?? 'Refund'}
        </button>
      )}
      {item.why === 'tx' && item.nonce !== undefined && item.canDrop && (
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(() => droppedAction(item.nonce!))}>
          Mark tx dropped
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

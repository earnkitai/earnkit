'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { refuseCounterAction, takeCounterAction, withdrawAction } from '../../b/[code]/actions';

type Run = () => Promise<{ ok: true } | { error: string }>;

function useRunner() {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, f: Run) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      const r = await f();
      if ('error' in r) setError(r.error);
      else router.refresh();
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

/** The founder answers the creator's counter (mock 8b): Take it, or No thanks. Taking it is the yes; pay comes next. */
export function FounderCounter({ code }: { code: string }) {
  const { busy, error, run } = useRunner();
  return (
    <div className="cbacts">
      {error && (
        <p className="bkerr cberr" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn cbgo" disabled={busy !== null} aria-busy={busy === 'take'} onClick={() => run('take', () => takeCounterAction(code))}>
        {busy === 'take' ? 'Taking it' : 'Take it'}
      </button>
      <button type="button" className="cbkeep" disabled={busy !== null} onClick={() => run('refuse', () => refuseCounterAction(code))}>
        {busy === 'refuse' ? 'Closing' : 'No thanks'}
      </button>
    </div>
  );
}

/** Take the request back before paying. */
export function WithdrawButton({ code, label = 'Withdraw' }: { code: string; label?: string }) {
  const { busy, error, run } = useRunner();
  return (
    <div className="cbacts">
      {error && (
        <p className="bkerr cberr" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="cbkeep" disabled={busy !== null} onClick={() => run('withdraw', () => withdrawAction(code))}>
        {busy ? 'Withdrawing' : label}
      </button>
    </div>
  );
}

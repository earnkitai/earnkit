'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { acceptAction } from '../../b/[code]/actions';
import { ChangeSheet } from './ChangeSheet';
import { DeclineSheet } from './DeclineSheet';

/** Mock 7b: Accept, then Change and Decline, each opening its sheet. */
export function CreatorActions({
  code,
  founder,
  total,
  canChange,
  dueDay,
  minDay,
  maxDay,
  price,
}: {
  code: string;
  founder: string;
  total: string;
  canChange: boolean;
  dueDay: string;
  minDay: string;
  maxDay: string;
  price: number;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<'change' | 'decline' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accept = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await acceptAction(code);
      if ('error' in r) setError(r.error);
      else router.refresh();
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cbacts">
      {error && (
        <p className="bkerr cberr" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn cbgo" onClick={accept} disabled={busy} aria-busy={busy}>
        {busy ? 'Accepting' : 'Accept'}
      </button>
      <div className="cbpair">
        {canChange && (
          <button type="button" className="btn ghost" onClick={() => setOpen('change')} disabled={busy}>
            Change
          </button>
        )}
        <button type="button" className="btn ghost" onClick={() => setOpen('decline')} disabled={busy}>
          Decline
        </button>
      </div>
      {open === 'change' && (
        <ChangeSheet code={code} founder={founder} dueDay={dueDay} minDay={minDay} maxDay={maxDay} price={price} onClose={() => setOpen(null)} />
      )}
      {open === 'decline' && <DeclineSheet code={code} founder={founder} total={total} onClose={() => setOpen(null)} />}
    </div>
  );
}

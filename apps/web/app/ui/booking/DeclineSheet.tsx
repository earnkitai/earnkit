'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { declineAction } from '../../b/[code]/actions';
import { Sheet } from './Sheet';

type Why = 'not_a_fit' | 'too_much' | 'note';
const REASONS: { key: Why; label: string }[] = [
  { key: 'not_a_fit', label: 'Not a fit' },
  { key: 'too_much', label: 'Ask is too much' },
  { key: 'note', label: 'Say why' },
];

/** Decline: one reason is needed, and the founder is told it. No money has moved, so nothing is returned. */
export function DeclineSheet({ code, founder, onClose }: { code: string; founder: string; onClose: () => void }) {
  const router = useRouter();
  const [why, setWhy] = useState<Why | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decline = async () => {
    if (busy) return;
    if (!why) {
      setError('Pick a reason.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await declineAction(code, { reason: why, note: why === 'note' ? note.trim() : undefined });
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
      <p className="mut cbshs">{founder} sees your reason. Nothing was charged.</p>
      <div className="cbchips" role="group" aria-label="Reason">
        {REASONS.map((r) => (
          <button key={r.key} type="button" className={`cbchip${why === r.key ? ' on' : ''}`} aria-pressed={why === r.key} onClick={() => setWhy(r.key)}>
            {r.label}
          </button>
        ))}
      </div>
      {why === 'note' && (
        <textarea className="cbnote" aria-label="Reason in your words" rows={3} maxLength={500} placeholder="Your reason" value={note} onChange={(e) => setNote(e.target.value)} />
      )}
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

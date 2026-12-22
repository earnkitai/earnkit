'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Flag } from '@phosphor-icons/react';
import { flagAction } from '../../b/[code]/actions';
import type { FlagReason } from '../../../lib/booking/machine';
import { Sheet } from './Sheet';

/**
 * "Flag a problem" before the payout time: one objective reason (lib/booking/flag.ts FLAG_LABELS, passed in
 * by the server), a note optional. The money then waits for EarnKit's decision.
 */
export function FlagButton({ code, creator, reasons }: { code: string; creator: string; reasons: readonly { key: FlagReason; label: string }[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState<FlagReason | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);

  const flag = async () => {
    if (sending.current) return;
    if (!why) {
      setError('Pick what is wrong.');
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const r = await flagAction(code, why, note.trim() || undefined);
      if ('error' in r) setError(r.error);
      else {
        setOpen(false);
        router.refresh();
      }
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className="btn ghost sm fvflag" onClick={() => setOpen(true)}>
        <Flag size={15} aria-hidden="true" />
        Flag a problem
      </button>
      {open && (
        <Sheet title="Flag a problem" onClose={() => setOpen(false)} busy={busy}>
          <p className="mut cbshs">{creator} isn&apos;t paid until EarnKit decides, within 2 days. Only for a clear miss.</p>
          <div className="cbchips" role="group" aria-label="What's wrong?">
            {reasons.map((r) => (
              <button key={r.key} type="button" className={`cbchip${why === r.key ? ' on' : ''}`} aria-pressed={why === r.key} onClick={() => {
                  setWhy(r.key);
                  setError(null);
                }}>
                {r.label}
              </button>
            ))}
          </div>
          <label className="fnt bklab fvlab" htmlFor="fv-note">
            Note (optional)
          </label>
          <textarea id="fv-note" className="cbnote" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="The tag is missing" />
          {error && (
            <p className="bkerr cberr" role="alert">
              {error}
            </p>
          )}
          <button type="button" className="btn cbgo" onClick={flag} disabled={busy} aria-busy={busy}>
            {busy ? 'Flagging' : 'Flag it'}
          </button>
          <button type="button" className="cbkeep" onClick={() => setOpen(false)} disabled={busy}>
            Keep it
          </button>
        </Sheet>
      )}
    </>
  );
}

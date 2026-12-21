'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Flag } from '@phosphor-icons/react';
import { flagAction } from '../../b/[code]/actions';
import { Sheet } from './Sheet';

/** Mock 11: "Flag a problem" opens a sheet with an optional note. The payment then waits for EarnKit. */
export function FlagButton({ code, creator }: { code: string; creator: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);

  const flag = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const r = await flagAction(code, note.trim() || undefined);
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
          <p className="mut cbshs">{creator} isn&apos;t paid until EarnKit looks at it, within 2 days.</p>
          <label className="fnt bklab fvlab" htmlFor="fv-note">
            What&apos;s wrong? (optional)
          </label>
          <textarea id="fv-note" className="cbnote" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="The link is missing" />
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

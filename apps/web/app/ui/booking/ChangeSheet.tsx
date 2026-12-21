'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { changeAction } from '../../b/[code]/actions';
import { Sheet } from './Sheet';

type Pick = 'date' | 'price' | 'angle';

/** "Mar 3" from YYYY-MM-DD, in UTC like the booking clocks. */
const short = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
};

/**
 * Mock 8a: suggest a change. Date, price or angle, plus a note, then "Send to <founder>". One change per
 * booking; the new date can be at most 14 days after the due date.
 */
export function ChangeSheet({
  code,
  founder,
  dueDay,
  minDay,
  maxDay,
  price,
  onClose,
}: {
  code: string;
  founder: string;
  /** YYYY-MM-DD (UTC) */
  dueDay: string;
  minDay: string;
  maxDay: string;
  /** whole dollars */
  price: number;
  onClose: () => void;
}) {
  const router = useRouter();
  const [picks, setPicks] = useState<Set<Pick>>(new Set(['date']));
  const [date, setDate] = useState(dueDay);
  const [newPrice, setNewPrice] = useState(String(price));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (p: Pick) =>
    setPicks((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  const send = async () => {
    if (busy) return;
    setError(null);
    const day = picks.has('date') ? date : dueDay;
    const p = picks.has('price') ? Number(newPrice) : null;
    if (day === dueDay && (p === null || p === price) && !note.trim()) {
      setError('Change the date or the price, or add a note.');
      return;
    }
    setBusy(true);
    try {
      const r = await changeAction(code, { date: day, price: p, note: note.trim() || undefined });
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
    <Sheet title="Suggest a change" onClose={onClose} busy={busy}>
      <div className="cbchips" role="group" aria-label="What to change">
        {(['date', 'price', 'angle'] as const).map((p) => (
          <button key={p} type="button" className={`cbchip${picks.has(p) ? ' on' : ''}`} aria-pressed={picks.has(p)} onClick={() => toggle(p)}>
            {p === 'date' ? 'Date' : p === 'price' ? 'Price' : 'Angle'}
          </button>
        ))}
      </div>
      {picks.has('date') && (
        <label className="cbrow">
          <span className="fnt">Post by</span>
          <span className="cbdate">
            <b aria-hidden="true">{short(date)}</b>
            <input type="date" aria-label="Post by" min={minDay} max={maxDay} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </span>
        </label>
      )}
      {picks.has('price') && (
        <label className="cbrow">
          <span className="fnt">Price</span>
          <span className="cbpr">
            $
            <input type="number" inputMode="numeric" aria-label="Price" min={1} step={1} value={newPrice} onChange={(e) => setNewPrice(e.target.value)} />
          </span>
        </label>
      )}
      <textarea
        className="cbnote"
        aria-label="Note"
        rows={3}
        maxLength={500}
        placeholder={picks.has('angle') ? 'The angle you would take' : 'A note (optional)'}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      {error && (
        <p className="bkerr cberr" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn cbgo" onClick={send} disabled={busy} aria-busy={busy}>
        {busy ? 'Sending' : `Send to ${founder}`}
      </button>
    </Sheet>
  );
}

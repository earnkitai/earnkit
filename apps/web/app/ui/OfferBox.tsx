'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { findOfferAction } from '../creators/actions';

/**
 * The founder's front door on /creators (v7.3): a handle, then Make an offer. A live creator or any public X
 * account goes to /@handle; a private, unknown or invalid handle gets its plain-words line under the field.
 * The HandleBox look (.hwrap .handle .hfield .hbtn).
 */
export function OfferBox() {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const q = value.trim();
    if (!q) {
      input.current?.focus();
      return;
    }
    const mine = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      const r = await findOfferAction(q);
      if (mine !== seq.current) return;
      if ('href' in r) {
        router.push(r.href);
        return;
      }
      setError(r.error);
      setBusy(false);
    } catch {
      if (mine !== seq.current) return;
      setError('Something went wrong. Try again.');
      setBusy(false);
    }
  }

  return (
    <section className="fblock fofr" aria-labelledby="ofr-title">
      <h2 id="ofr-title" className="ext ftitle">
        Who do you want posting about you?
      </h2>
      <div className="hwrap">
        <form className="handle" onSubmit={submit} aria-busy={busy} role="search" aria-labelledby="ofr-title">
          <label className="hfield">
            <span className="at" aria-hidden="true">@</span>
            <input
              ref={input}
              className="in"
              type="text"
              name="handle"
              aria-label="X handle"
              placeholder="theirhandle"
              value={value}
              onChange={(e) => {
                setValue(e.target.value.replace(/^@+/, ''));
                if (error) setError(null);
              }}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              maxLength={200}
            />
          </label>
          <button type="submit" className={`btn hbtn${busy ? ' busy' : ''}`} disabled={busy} aria-label="Make an offer">
            <span className="lbl">Make an offer</span>
            {busy && <span className="spin" aria-hidden="true" />}
          </button>
        </form>
        <p className="mut fofrnote" role={error ? 'alert' : undefined}>
          {error ?? 'You pay only if they say yes.'}
        </p>
      </div>
    </section>
  );
}

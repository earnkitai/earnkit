'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { LookupResult } from '../../lib/lookup';
import { WorthResult, WorthSkeleton } from './WorthResult';

type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'done'; result: LookupResult }
  | { status: 'error' };

/** Handle input with a fixed "@" and its own result card underneath. */
export function HandleBox({ id, site, label }: { id: string; site: string; label: string }) {
  const [value, setValue] = useState('');
  const [state, setState] = useState<State>({ status: 'idle' });
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const current = useRef('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    const q = value.trim();
    if (!q) {
      input.current?.focus();
      return;
    }
    const mine = ++seq.current;
    setState({ status: 'loading' });
    let result: LookupResult;
    try {
      const res = await fetch(`/api/worth?handle=${encodeURIComponent(q)}`, { cache: 'no-store' });
      if (res.status === 429) result = { kind: 'busy' };
      else if (!res.ok) throw new Error(`HTTP ${res.status}`);
      else result = (await res.json()) as LookupResult;
    } catch (err) {
      console.error('worth lookup failed:', err instanceof Error ? err.message : 'unknown');
      if (mine === seq.current) setState({ status: 'error' });
      return;
    }
    if (mine !== seq.current) return;
    // Show the clean handle only if they did not edit the box while we looked it up.
    if ('handle' in result && result.handle && current.current.trim() === q) setValue(result.handle);
    setState({ status: 'done', result });
  }

  const loading = state.status === 'loading';
  return (
    <div className="hwrap" id={id}>
      <form className="handle" onSubmit={submit} aria-busy={loading} role="search" aria-label={label}>
        <label className="hfield">
          <span className="at" aria-hidden="true">@</span>
          <input
            ref={input}
            className="in"
            type="text"
            name="handle"
            aria-label="X handle"
            placeholder="yourhandle"
            value={value}
            onChange={(e) => {
              const v = e.target.value.replace(/^@+/, '');
              current.current = v;
              setValue(v);
            }}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            maxLength={200}
          />
        </label>
        <button type="submit" className={`btn hbtn${loading ? ' busy' : ''}`} disabled={loading} aria-label="See my worth">
          <span className="lbl">See my worth</span>
          {loading && <span className="spin" aria-hidden="true" />}
        </button>
      </form>
      <div className="rslot" aria-live="polite">
        {loading && <WorthSkeleton />}
        {state.status === 'error' && (
          <div className="rin">
            <div className="result g msg">
              <p>Something went wrong. Try again.</p>
            </div>
          </div>
        )}
        {state.status === 'done' && (
          <div className="rin" key={seq.current}>
            <WorthResult result={state.result} site={site} />
          </div>
        )}
      </div>
    </div>
  );
}

'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { LookupResult } from '../../lib/lookup';
import { WorthResult, WorthSkeleton } from './WorthResult';

type State = { status: 'idle' } | { status: 'loading' } | { status: 'done'; result: LookupResult };

/** Handle input with a fixed "@" and its own result card underneath. */
export function HandleBox({ id, site }: { id: string; site: string }) {
  const [value, setValue] = useState('');
  const [state, setState] = useState<State>({ status: 'idle' });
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
    setState({ status: 'loading' });
    let result: LookupResult;
    try {
      const res = await fetch(`/api/worth?handle=${encodeURIComponent(q)}`, { cache: 'no-store' });
      result = res.ok ? ((await res.json()) as LookupResult) : { kind: 'busy' };
    } catch {
      result = { kind: 'busy' };
    }
    if (mine !== seq.current) return;
    if ('handle' in result && result.handle) setValue(result.handle);
    setState({ status: 'done', result });
  }

  const loading = state.status === 'loading';
  return (
    <div className="hwrap" id={id}>
      <form className="handle" onSubmit={submit} aria-busy={loading} role="search">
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
            onChange={(e) => setValue(e.target.value.replace(/^@+/, ''))}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            maxLength={200}
          />
        </label>
        <button type="submit" className={`btn hbtn${loading ? ' busy' : ''}`}>
          <span className="lbl">See my worth</span>
          {loading && <span className="spin" aria-hidden="true" />}
        </button>
      </form>
      <div className="rslot" aria-live="polite">
        {loading && <WorthSkeleton />}
        {state.status === 'done' && (
          <div className="rin" key={seq.current}>
            <WorthResult result={state.result} site={site} />
          </div>
        )}
      </div>
    </div>
  );
}

'use client';

import { useState, useTransition } from 'react';
import type { RequestRule } from '../../lib/request-rules';
import type { Format } from '../../lib/booking/machine';
import { saveFormats, saveRequestRule, saveWontDo } from './actions';

type Kind = RequestRule['kind'];
const KINDS: { kind: Kind; label: string }[] = [
  { kind: 'anyone', label: 'Anyone' },
  { kind: 'verified', label: 'Verified' },
  { kind: 'min_followers', label: 'Min followers' },
];

/** Who can request: Anyone, Verified X accounts, or a follower floor. Anyone and Verified save on tap; the floor has Save. */
export function RulePanel({ initial }: { initial: RequestRule }) {
  const [kind, setKind] = useState<Kind>(initial.kind);
  const [saved, setSaved] = useState<Kind>(initial.kind);
  const [min, setMin] = useState(initial.kind === 'min_followers' ? String(initial.min) : '1000');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const send = (rule: RequestRule, next: Kind) =>
    start(async () => {
      const r = await saveRequestRule(rule);
      if ('error' in r) return setMsg({ ok: false, text: r.error });
      setSaved(next);
      setMsg({ ok: true, text: 'Saved' });
    });

  const pick = (k: Kind) => {
    setKind(k);
    setMsg(null);
    if (k !== 'min_followers') send({ kind: k }, k);
  };

  return (
    <section aria-labelledby="h-rule">
      <h2 id="h-rule" className="hh">Who can request</h2>
      <div className="hseg" role="radiogroup" aria-label="Who can request">
        {KINDS.map((o) => (
          <button
            key={o.kind}
            type="button"
            role="radio"
            aria-checked={kind === o.kind}
            className={kind === o.kind ? 'on' : ''}
            disabled={pending}
            onClick={() => pick(o.kind)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {kind === 'min_followers' && (
        <form
          className="hemail hminrow"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            send({ kind: 'min_followers', min: Number(min.replace(/[,\s]/g, '')) }, 'min_followers');
          }}
        >
          <input
            className="pshin"
            inputMode="numeric"
            aria-label="Minimum followers"
            value={min}
            onChange={(e) => {
              setMin(e.target.value);
              setMsg(null);
            }}
          />
          <button type="submit" className="btn" aria-label="Save minimum followers" disabled={pending}>
            Save
          </button>
        </form>
      )}
      <p className="hnote mut">
        {saved === 'anyone' ? 'Any X account can send you a request.' : 'Others can still see your page, they just cannot request.'}
      </p>
      <p className={msg?.ok ? 'hok' : 'herr'} role={msg?.ok ? 'status' : 'alert'}>{msg?.text}</p>
    </section>
  );
}

/** One short field, up to 280 characters. Blank clears it. */
export function WontDoPanel({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <section aria-labelledby="h-wont">
      <h2 id="h-wont" className="hh">
        <label htmlFor="hwont">I don&apos;t do</label>
        <span className="hhint mut">Shown on your request form.</span>
      </h2>
      <form
        className="hemail"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await saveWontDo(value);
            if ('error' in r) return setMsg({ ok: false, text: r.error });
            setValue(value.trim());
            setMsg({ ok: true, text: 'Saved' });
          });
        }}
      >
        <input
          id="hwont"
          className="pshin"
          placeholder="Gambling, adult, anything I would not use myself"
          maxLength={280}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setMsg(null);
          }}
        />
        <button type="submit" className="btn" aria-label="Save I don't do" disabled={pending}>
          Save
        </button>
      </form>
      <p className={msg?.ok ? 'hok' : 'herr'} role={msg?.ok ? 'status' : 'alert'}>{msg?.text}</p>
    </section>
  );
}

const FORMAT_LABEL: Record<Format, string> = { post: 'Post', video: 'Video', podcast: 'Podcast', quote: 'Quote post', reply: 'Reply' };

/** Which formats people can request. Each tap saves; one always stays on. */
export function FormatsPanel({ initial }: { initial: Format[] }) {
  const [on, setOn] = useState<Format[]>(initial);
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();

  const toggle = (f: Format) => {
    const prev = on;
    const next = (['post', 'video', 'quote', 'reply', 'podcast'] as Format[]).filter((x) => (x === f ? !on.includes(f) : on.includes(x)));
    if (next.length === 0) return setError('Keep at least one format on.');
    setOn(next);
    setError(null);
    start(async () => {
      const r = await saveFormats(next);
      if ('error' in r) {
        setOn(prev);
        setError(r.error);
      }
    });
  };

  return (
    <section aria-labelledby="h-formats">
      <h2 id="h-formats" className="hh">Formats</h2>
      <div className="hchips">
        {(Object.keys(FORMAT_LABEL) as Format[]).map((f) => {
          const pressed = on.includes(f);
          return (
            <button key={f} type="button" className={`fchip hchipt ${pressed ? 'on' : ''}`} aria-pressed={pressed} onClick={() => toggle(f)}>
              {FORMAT_LABEL[f]}
            </button>
          );
        })}
      </div>
      <p className="herr" role="alert">{error}</p>
    </section>
  );
}

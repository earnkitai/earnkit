'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { XGlyph } from '../../../ui/XGlyph';
import { FAILED } from '../../../ui/calls/bits';
import { useReady, wait } from '../../../ui/use-ready';
import { TOPIC_LABEL, askPath } from '../../../../lib/calls/choices';
import { MAX_CALL_BRIEF, type CallTopic } from '../../../../lib/formats';
import { askCallAction } from '../../../b/[code]/actions';

/** What they typed waits this long in their browser, for the way through X. */
const KEPT_MS = 24 * 3600_000;

/**
 * What about, and one box. Signed out, the button goes through X sign-in and back here with everything still filled in;
 * the request is only ever sent by a tap on this page. The box keeps its own value, so text typed early is never lost.
 */
export function AskForm({ handle, first, topics, notFor, total, signedIn }: { handle: string; first: string; topics: CallTopic[]; notFor: string | null; total: string; signedIn: boolean }) {
  const router = useRouter();
  const ready = useReady();
  const note = useRef<HTMLTextAreaElement>(null);
  const [topic, setTopic] = useState<CallTopic>(topics[0]);
  const [error, setError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [pending, start] = useTransition();
  const key = `earnkit-ask:${handle.toLowerCase()}`;

  useEffect(() => {
    try {
      const k = JSON.parse(localStorage.getItem(key) ?? 'null') as { topic?: unknown; note?: unknown; at?: unknown } | null;
      if (!k || typeof k.at !== 'number' || Date.now() - k.at > KEPT_MS) return localStorage.removeItem(key);
      const t = topics.find((x) => x === k.topic);
      if (t) setTopic(t);
      if (note.current && !note.current.value && typeof k.note === 'string') note.current.value = k.note.slice(0, MAX_CALL_BRIEF);
    } catch {
      // Storage blocked: the text lasts as long as this page.
    }
    // Once, on the way in.
  }, []);

  const keep = (t: CallTopic) => {
    try {
      localStorage.setItem(key, JSON.stringify({ topic: t, note: note.current?.value ?? '', at: Date.now() }));
    } catch {
      // As above.
    }
  };
  const signIn = () => window.location.assign(`/x/start?next=${encodeURIComponent(askPath(handle))}`);

  const send = () => {
    const text = (note.current?.value ?? '').trim();
    if (!text) {
      setError("Add a line about what you'd like to talk about.");
      return note.current?.focus();
    }
    keep(topic);
    if (!signedIn) return signIn();
    start(async () => {
      setError(null);
      const r = await askCallAction({ handle, topic, note: text }).catch(() => ({ error: FAILED }));
      if ('error' in r) {
        if (r.error === 'Sign in again.') return signIn();
        setStopped(true);
        return setError(r.error);
      }
      try {
        localStorage.removeItem(key);
      } catch {
        // As above.
      }
      router.push(`/b/${r.code}`);
    });
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending) send();
      }}
    >
      <div className="kpills ksmall kleft" role="group" aria-label="What it's about">
        {topics.map((t) => (
          <button
            key={t}
            type="button"
            className="kpill"
            aria-pressed={topic === t}
            onClick={() => {
              setTopic(t);
              keep(t);
            }}
          >
            {TOPIC_LABEL[t]}
          </button>
        ))}
      </div>
      <label className="kfld">
        <span>What do you want to talk about?</span>
        <textarea
          ref={note}
          className="kin karea"
          maxLength={MAX_CALL_BRIEF}
          rows={5}
          aria-describedby={notFor ? 'knotfor' : undefined}
          onChange={() => {
            setError(null);
            keep(topic);
          }}
        />
      </label>
      {notFor && (
        <p id="knotfor" className="mut khint">
          {notFor}
        </p>
      )}
      <p className="kerr" role="alert">{error}</p>
      <button type="submit" className="btn kwide" {...wait(ready)} aria-busy={pending} aria-label={signedIn ? undefined : 'Continue with X to send'}>
        {signedIn ? (
          `Send to ${first}`
        ) : (
          <>
            Continue with <XGlyph /> to send
          </>
        )}
      </button>
      <p className="mut kfoot">
        Free to ask. {total} with our fee, only if {first} says yes.
      </p>
      {stopped && error && (
        <Link href="/people" className="klink kcenter">
          See who else takes calls
        </Link>
      )}
    </form>
  );
}

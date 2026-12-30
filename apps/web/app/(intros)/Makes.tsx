'use client';

import { useEffect, useRef, useState } from 'react';
import { MAX_MAKES } from '../../lib/intro-terms';
import { useEarlyText } from '../ui/use-ready';
import { saveMakes } from './actions';
import { Go, Quiet, Trouble, useAct } from './parts';

/** Nobody waits longer than this for a line they can type themselves. */
const PATIENCE_MS = 10_000;

/** The line we wrote from their website: undefined while we read, null when there is none. A route and not an action, as one action holds up every other one. */
export function useDraft(wanted: boolean): string | null | undefined {
  const [draft, setDraft] = useState<string | null>();
  const begun = useRef(false);
  useEffect(() => {
    if (!wanted || begun.current) return;
    begun.current = true;
    fetch('/intro/line', { method: 'POST', signal: AbortSignal.timeout(PATIENCE_MS) })
      .then((r) => r.json())
      .then((r) => setDraft(typeof r?.draft === 'string' ? r.draft : null), () => setDraft(null));
  }, [wanted]);
  return draft;
}

/** "[Name] makes", and one box that goes on from it. */
export function Makes({ name, was, yes, empty, done, skip }: { name: string; was: string; yes: string; /** What the button says over an empty box. Without it there is nothing to send. */ empty?: string; done: () => void; skip?: () => void }) {
  const [line, setLine] = useState(was);
  const box = useRef<HTMLTextAreaElement>(null);
  useEarlyText(box, was, setLine);
  const { run, pending, bad, setBad } = useAct();
  const send = () => run(() => saveMakes(line), done);
  return (
    <form noValidate onSubmit={(e) => { e.preventDefault(); if (line.trim() || empty) send(); }}>
      <p className="imakes" id="makes">{name} makes</p>
      <div className="ifields">
        <textarea ref={box} rows={2} aria-labelledby="makes" placeholder="security checks for small fintech teams" maxLength={MAX_MAKES} value={line} aria-invalid={bad ? true : undefined} aria-describedby="ierr"
          onChange={(e) => { setLine(e.target.value.replace(/\n/g, ' ')); setBad(null); }}
          // One line, so Enter sends it. Not the Enter that ends a word in a Japanese keyboard.
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form!.requestSubmit(); } }} />
      </div>
      <Trouble bad={bad} next="/intros" />
      <Go submit busy={pending} off={!line.trim() && !empty}>{line.trim() ? yes : (empty ?? yes)}</Go>
      {skip && <Quiet busy={pending} onClick={skip}>Skip</Quiet>}
      <p className="iterms">The people we ask read this before they answer.</p>
    </form>
  );
}

'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useSearchParams } from 'next/navigation';
import { NO_PICKS, lastStep, readPicks, shownNotFor, toProfile, type Picks } from '../../../lib/calls/choices';
import { NOT_FOR_OPTIONS, Pills, PricePills, ROLE_OPTIONS, TOPIC_OPTIONS } from '../../ui/calls/Pills';
import { goLiveCalls } from '../actions';

const STEPS = [
  { title: 'I am a…', hint: 'Pick up to two.' },
  { title: 'Book me for…', hint: 'Pick any that sound good.' },
  { title: 'Not for…', hint: 'People see this before they ask.' },
  { title: '15 minutes with me costs…', hint: 'You keep all of it. Change it any time.' },
];
const FAILED = 'Something went wrong. Try again.';
const stepIn = (search: URLSearchParams) => {
  const n = Number(search.get('step'));
  return Number.isInteger(n) && n >= 1 && n <= STEPS.length ? n : 1;
};
const url = (step: number) => (step === 1 ? '/calls/start' : `/calls/start?step=${step}`);
/**
 * Straight to the browser, past the router's own copy of pushState and replaceState: the router writes the address a
 * moment later, which on a quick back or forward lands on the wrong step. Its saved state is kept, so coming back to
 * this page from another still works. kstep: the entry before this one is the step before.
 */
const write = (how: 'pushState' | 'replaceState', step: number, kstep: boolean) => History.prototype[how].call(window.history, { ...window.history.state, kstep }, '', url(step));

/**
 * The four steps. The step is in the address, so the browser's own back and refresh work, and the picks stay in this
 * browser (per account) until they go live, so a second visit picks up where they left. adding: their page is already live.
 */
export function StartCalls({ who, adding }: { who: string; adding: boolean }) {
  // Only the first step shown comes from the router. After that the step is ours: on a quick back, forward, Next the
  // router's address can stay behind the real one, and the screen would be stuck on the old step.
  const opened = stepIn(useSearchParams());
  const [step, setStep] = useState(opened);
  const [picks, setPicks] = useState<Picks>(NO_PICKS);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(step);
  const key = `earnkit-calls:${who.toLowerCase()}`;

  useEffect(() => {
    try {
      setPicks(readPicks(localStorage.getItem(key)));
    } catch {
      // Storage blocked: the picks still last as long as this page.
    }
    setReady(true);
    // Back from "You're live" can bring this page out of the browser's cache: ask the server again.
    const back = (e: PageTransitionEvent) => e.persisted && window.location.reload();
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, [key]);

  useEffect(() => {
    // Back and forward between steps are ours alone. The router would fetch the page again for each, and now and then
    // reload it, losing a tap. Leaving this page still goes to the router.
    // Once it has gone to the router it stays there: back again before the other page is drawn, the router must hear of
    // it, or it finishes leaving and the other page stays under this address.
    let left = false;
    const moved = (e: PopStateEvent) => {
      if (window.location.pathname !== '/calls/start') return void (left = true);
      if (!left) e.stopImmediatePropagation();
      setStep(stepIn(new URLSearchParams(window.location.search)));
    };
    window.addEventListener('popstate', moved, true);
    return () => window.removeEventListener('popstate', moved, true);
  }, []);

  // A step whose earlier ones have no pick yet: go to the first one that needs it.
  useEffect(() => {
    const last = lastStep(picks);
    if (!ready || step <= last) return;
    write('replaceState', last, false);
    setStep(last);
  }, [ready, step, picks]);

  // A new step is read out from its title, and starts at the top.
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    title.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [step]);

  const pick = (p: Partial<Picks>) => {
    const next = { ...picks, ...p };
    setPicks(next);
    setError(null);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // As above.
    }
  };

  const go = () => {
    if (step < STEPS.length) {
      write('pushState', step + 1, true);
      return setStep(step + 1);
    }
    start(async () => {
      setError(null);
      const r = await goLiveCalls(toProfile(picks)).catch(() => ({ error: FAILED }));
      if ('signIn' in r) return window.location.assign(`/x/start?next=${encodeURIComponent(url(step))}`);
      if ('error' in r) return setError(r.error);
      setDone(true);
      try {
        localStorage.removeItem(key);
      } catch {
        // As above.
      }
      window.location.replace('/calls/live');
    });
  };

  // The browser's back when we came from the step before; opened at this step, just show the one before.
  const back = () => {
    if ((window.history.state as { kstep?: boolean } | null)?.kstep) return window.history.back();
    write('replaceState', step - 1, false);
    setStep(step - 1);
  };

  const can = [picks.roles.length > 0, picks.for.length > 0, true, picks.price !== ''][step - 1];
  const busy = pending || done;
  const { title: heading, hint } = STEPS[step - 1];

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (can && !busy) go();
      }}
    >
      <div className="kbars" aria-hidden="true">
        {STEPS.map((s, i) => (
          <i key={s.title} className={i < step ? 'on' : undefined} />
        ))}
      </div>
      <div key={step} className="kstep">
        <p id="kstepn" className="kvh">
          Step {step} of {STEPS.length}
        </p>
        <h1 id="kstept" className="ext" ref={title} tabIndex={-1} aria-describedby="kstepn kstepk">
          {heading}
        </h1>
        <p id="kstepk" className="kh mut">
          {hint}
        </p>
        {step === 1 && <Pills options={ROLE_OPTIONS} on={picks.roles} max={2} onChange={(roles) => pick({ roles })} labelledBy="kstept" />}
        {step === 2 && <Pills options={TOPIC_OPTIONS} on={picks.for} onChange={(v) => pick({ for: v })} labelledBy="kstept" />}
        {step === 3 && <Pills options={NOT_FOR_OPTIONS} on={shownNotFor(picks)} onChange={(notFor) => pick({ notFor })} labelledBy="kstept" />}
        {step === 4 && <PricePills price={picks.price} other={picks.other} onChange={pick} labelledBy="kstept" />}
      </div>
      <p className="kerr" role="alert">{error}</p>
      <div className="kact">
        {step > 1 && (
          <button type="button" className="btn ghost" disabled={busy} onClick={back}>
            Back
          </button>
        )}
        <button type="submit" className="btn" disabled={!can} aria-busy={busy}>
          {step < STEPS.length ? 'Next' : adding ? 'Add to my page' : 'Go live'}
        </button>
      </div>
    </form>
  );
}

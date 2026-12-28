'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useTransition } from 'react';
import { ArrowLeft } from '@phosphor-icons/react';
import { FAILED } from '../ui/calls/bits';
import { useReady, wait } from '../ui/use-ready';
import { Tiles } from '../ui/front/Tiles';
import { BUILD_TILES, FIELD_LABEL, INTRO_TERMS, MAX_PICKS, MAX_SITE, MEET_LABEL, MEET_TILES, needTiles, type Field, type Meet, type Other } from '../../lib/intro-terms';
import type { PersonInput } from '../../lib/intros/people';
import { askForIntroAction } from './actions';

const STEPS = 4;
const STEP_OF: Record<keyof PersonInput, number> = { meets: 1, kind: 1, builds: 2, needs: 3, other: 1, site: 4, email: 4, name: 4 };

/** Four questions, one at a time: three to tap, and one to type where to write. */
export function IntroSteps({ first }: { first: Meet | null }) {
  const ready = useReady();
  const title = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState(first && first !== 'other' ? 2 : 1);
  const [meets, setMeets] = useState<Meet[]>(first ? [first] : []);
  const [builds, setBuilds] = useState<Field | null>(null);
  const [needs, setNeeds] = useState<Field[]>([]);
  const [other, setOther] = useState<Other>({});
  const [site, setSite] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<{ text: string; field?: keyof PersonInput } | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();

  // Each new question is read out, and the keyboard goes on from it.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) title.current?.focus();
    opened.current = true;
  }, [step, done]);

  const go = (to: number) => {
    setError(null);
    setStep(to);
  };
  /** At the most picks, a new one takes the place of the oldest. */
  const toggle = <T,>(all: T[], v: T): T[] => (all.includes(v) ? all.filter((x) => x !== v) : [...all, v].slice(-MAX_PICKS));

  // v8.1 Task 4 adds "Which one are you?" and the name; until then nothing is saved from here.
  const send = () =>
    start(async () => {
      const r = await askForIntroAction({ kind: null, meets, builds: builds!, needs, other, site, email }).catch(() => ({ error: FAILED }) as { error: string; field?: keyof PersonInput });
      if ('ok' in r) return setDone(true);
      if (r.field) setStep(STEP_OF[r.field]);
      setError({ text: r.error, field: r.field });
    });

  if (done)
    return (
      <section className="wst icard" key="done">
        <h1 className="ext" ref={title} tabIndex={-1}>You&apos;re in.</h1>
        <p className="ilead">We&apos;ll write when we find someone. You&apos;ll see who it is before you decide.</p>
        <div className="ifoot"><p>Want creators to talk about your product?</p><Link href="/creators" className="btn wgo">Find creators</Link></div>
      </section>
    );

  const mark = (field: keyof PersonInput) => (error?.field === field ? { 'aria-invalid': true, 'aria-describedby': 'ierr' } : {});
  /** Their own words, for "Someone else". */
  const own = (k: keyof Other, label: string, ask: string, on: boolean, toggle: () => void) => ({ label, ask, on, toggle, value: other[k] ?? '', set: (v: string) => { setOther({ ...other, [k]: v }); setError(null); }, bad: mark(k) });
  const said = (k: keyof Other) => !!other[k]?.trim();
  const head = (text: string, hint?: string) => (
    <>
      <h1 className="ext" id="q" ref={title} tabIndex={-1}>{text}</h1>
      {hint && <p className="ihint">{hint}</p>}
    </>
  );

  return (
    <section className="wst icard">
      <div className="itop">
        {step > 1 && (
          <button type="button" className="iback" aria-label="Back" onClick={() => go(step - 1)}>
            <ArrowLeft size={20} />
          </button>
        )}
        <div className="ibar" role="progressbar" aria-label="Questions" aria-valuemin={1} aria-valuemax={STEPS} aria-valuenow={step}>
          {Array.from({ length: STEPS }, (_, i) => <i key={i} className={i < step ? 'on' : undefined} />)}
        </div>
      </div>
      <div className="istep" key={step}>
        {step === 1 && (
          <>
            {head('Who would you love to meet?', `Pick up to ${MAX_PICKS}`)}
            <Tiles of="q" tiles={MEET_TILES} label={MEET_LABEL} on={(m) => meets.includes(m)} pick={(m) => setMeets(toggle(meets, m))} own={own('meets', 'Someone else', 'Who is it?', meets.includes('other'), () => setMeets(toggle(meets, 'other')))} />
            <button type="button" className="btn wgo inext" disabled={!ready || !meets.length || (meets.includes('other') && !said('meets'))} onClick={() => go(2)}>Next</button>
          </>
        )}
        {step === 2 && (
          <>
            {head('What do you build?')}
            <Tiles of="q" tiles={BUILD_TILES} label={FIELD_LABEL} on={(f) => builds === f} pick={(f) => { setBuilds(f); go(3); }} own={own('builds', 'Something else', 'What is it?', builds === 'other', () => setBuilds('other'))} />
            {builds === 'other' && (
              <button type="button" className="btn wgo inext" disabled={!said('builds')} onClick={() => go(3)}>Next</button>
            )}
          </>
        )}
        {step === 3 && (
          <>
            {head('Anything you need right now?', "We can introduce you to someone good. It's free.")}
            <Tiles of="q" tiles={needTiles(builds)} label={FIELD_LABEL} on={(f) => needs.includes(f)} pick={(f) => setNeeds(toggle(needs, f))} own={own('needs', 'Something else', 'What is it?', needs.includes('other'), () => setNeeds(toggle(needs, 'other')))} />
            <button type="button" className="btn wgo inext" disabled={needs.includes('other') && !said('needs')} onClick={() => go(4)}>{needs.length ? 'Next' : 'Not right now'}</button>
          </>
        )}
        {step === 4 && (
          <form noValidate onSubmit={(e) => { e.preventDefault(); if (!pending) send(); }}>
            {head('Where can we reach you?')}
            <div className="ifields">
              <input aria-label="Your website" placeholder="yourcompany.com" inputMode="url" autoComplete="url" autoCapitalize="none" maxLength={MAX_SITE} value={site} onChange={(e) => { setSite(e.target.value); setError(null); }} {...mark('site')} />
              <input aria-label="Your email" placeholder="you@yourcompany.com" type="email" autoComplete="email" maxLength={254} value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} {...mark('email')} />
            </div>
            <button type="submit" className="btn wgo inext" {...wait(ready)} aria-busy={pending}>Get an intro</button>
            <p className="iterms">{INTRO_TERMS}</p>
          </form>
        )}
        <p className="ierr" id="ierr" role="alert">{error?.text}</p>
      </div>
    </section>
  );
}

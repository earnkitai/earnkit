'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { Tiles } from '../../ui/front/Tiles';
import { BUILD_TILES, FIELD_LABEL, INTRO_TERMS, KIND_LABEL, MAX_NAME, MAX_PICKS, MAX_SITE, MEET_LABEL, MEET_TILES, needTiles, type Other } from '../../../lib/intro-terms';
import { useEarlyText } from '../../ui/use-ready';
import type { PersonInput } from '../../../lib/intros/people';
import { newCode, saveAnswers, showMe, typeCode, type Me } from '../actions';
import { BackButton, ContinueWithX, curly, Go, Quiet, Screen, ShowMe, Title, Trouble, useAct } from '../parts';
import type { Filled } from '../../../lib/intro-link';
import { Makes, useDraft } from '../Makes';
import { needsList } from '../says';
import { readDraft, writeDraft, type Draft } from './draft';

const ASKED = ['who', 'you', 'build', 'need', 'reach'] as const;
const STEPS = [...ASKED, 'code', 'in'] as const;
type Step = (typeof STEPS)[number];
const STEP_OF: Record<keyof PersonInput, Step> = { meets: 'who', kind: 'you', builds: 'build', needs: 'need', other: 'who', site: 'reach', email: 'reach', name: 'reach' };
const REACH = '/intro?q=reach';

type Props = {
  /** What the link that led here has filled in: the pill of the home page, or an assistant. They see it before they send it. */
  link: Filled;
  /** With X. */
  signedIn: boolean;
  signinFailed: boolean;
  /** What we have of them already. */
  mine: Draft;
  /** A code was sent for this browser. */
  waiting: boolean;
  /** That code went to another address than the form has: of somebody whose link was opened here. */
  codeElsewhere: boolean;
  me: Me | null;
};

/** What the link says goes over what we had, and the rest stays. */
const fill = (had: Draft, link: Filled): Draft => ({ ...had, ...(link.builds && link.builds !== had.builds && { needs: [] }), ...link, other: { ...had.other, ...link.other } });

/** Five questions, one at a time, then the code. The step is in the address, so Back always goes one question back. */
export function IntroSteps({ link, signedIn, signinFailed, mine, waiting, codeElsewhere, me: known }: Props) {
  const asked = useSearchParams().get('q');
  const filled = Object.keys(link).some((k) => k !== 'other');
  const [a, setA] = useState<Draft>(() => ({ ...fill(mine, link), fromLink: filled }));
  const [loaded, setLoaded] = useState(false);
  const [byEmail, setByEmail] = useState(!!mine.email);
  // Kept from the start: typing the right code takes the waiting cookie away while this page is still here.
  const [sent, setSent] = useState(waiting);
  const [me, setMe] = useState<Me | null>(null);
  const { run, pending, bad, setBad } = useAct();

  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const kept = readDraft();
    // On a slow phone people type before the page is interactive: what the boxes say already is the newest.
    const typed = Object.fromEntries((['name', 'site', 'email'] as const).map((k) => [k, (form.current?.elements.namedItem(k) as HTMLInputElement | null)?.value]).filter(([k, v]) => v && v !== mine[k as keyof Draft]));
    const all = { ...fill({ ...a, ...Object.fromEntries(Object.entries(kept ?? {}).filter(([, v]) => v != null)) }, link), ...typed, fromLink: filled || kept?.fromLink };
    setA(all);
    if (kept) {
      if (kept.email || kept.site || kept.name) setByEmail(true);
    }
    setLoaded(true);
    // Once, when the page becomes interactive.
  }, []);

  // ---- where they are ----
  /** A link leads to the first question it leaves open. */
  const open: Step = !link.meets ? 'who' : !link.kind ? 'you' : !link.builds ? 'build' : !link.needs ? 'need' : 'reach';
  const missing: Step | null = !a.meets?.length ? 'who' : !a.kind ? 'you' : !a.builds ? 'build' : null;
  let step: Step = STEPS.find((s) => s === asked) ?? open;
  if (step === 'in' && !(me ?? known)) step = 'who';
  if (step === 'code' && !sent) step = 'reach';
  // An old address, or answers this browser no longer has. Not before they were read, or the page would jump.
  if (loaded && missing && step !== 'in' && step !== 'code' && STEPS.indexOf(step) > STEPS.indexOf(missing)) step = missing;
  useLayoutEffect(() => {
    if (loaded && asked && step !== asked) history.replaceState(null, '', `/intro?q=${step}`);
  }, [loaded, asked, step]);

  /**
   * What a link filled in stays in this page and its address until they press something here: opening one must not touch the answers
   * another tab is on. From then on it is what this browser keeps, also over the way to X, and the address says only where they are.
   */
  const unkept = useRef(filled);
  const pressed = (d: Draft) => {
    if (!unkept.current || !loaded) return;
    unkept.current = false;
    writeDraft(d);
    history.replaceState(null, '', `/intro?q=${step}`);
  };

  // How many questions deep this entry of the browser's history is, kept on the entry itself: a reload keeps it.
  const deep = () => Number(history.state?.kitDeep) || 0;
  useEffect(() => {
    const moved = () => setBad(null);
    addEventListener('popstate', moved);
    return () => removeEventListener('popstate', moved);
  }, [setBad]);
  const go = (to: Step) => {
    setBad(null);
    history.pushState({ kitDeep: deep() + 1 }, '', `/intro?q=${to}`);
  };
  const back = () => {
    if (deep() > 0) return history.back();
    setBad(null);
    history.replaceState(null, '', `/intro?q=${STEPS[STEPS.indexOf(step) - 1]}`);
  };

  // ---- what they say ----
  const change = (d: Draft) => {
    setBad(null);
    const next = { ...a, ...d };
    pressed(next);
    setA(next);
    writeDraft(next);
  };
  const { meets = [], needs = [], other = {}, kind = null, builds = null } = a;
  /** At the most picks, a new one takes the place of the oldest. */
  const toggle = <T,>(all: T[], v: T): T[] => (all.includes(v) ? all.filter((x) => x !== v) : [...all, v].slice(-MAX_PICKS));
  const field = (bad as { field?: keyof PersonInput } | null)?.field;
  const mark = (f: keyof PersonInput) => (field === f ? { 'aria-invalid': true, 'aria-describedby': 'ierr' } : {});
  /** A box of the last question, with what is wrong with it right under it. */
  const box = (k: 'name' | 'site' | 'email', of: InputHTMLAttributes<HTMLInputElement>) => (
    <>
      <input {...of} name={k} value={a[k] ?? ''} onChange={(e) => change({ [k]: e.target.value })} {...mark(k)} />
      {field === k && <Trouble bad={bad} next={REACH} />}
    </>
  );
  const own = (k: keyof Other, label: string, ask: string, on: boolean, tap: () => void) => ({ label, ask, on, toggle: tap, value: other[k] ?? '', set: (v: string) => change({ other: { ...other, [k]: v } }), bad: mark(k) });
  const said = (k: keyof Other) => !!other[k]?.trim();

  const arrive = (now: Me) => {
    writeDraft(null);
    setMe(now);
    history.replaceState(null, '', '/intro?q=in');
  };
  const send = () =>
    run(
      () => saveAnswers({ kind, meets, builds: builds!, needs, other, site: a.site ?? '', email: a.email ?? '', name: a.name }, signedIn).then((r) => {
        if ('field' in r && r.field && STEP_OF[r.field] !== 'reach') history.pushState(null, '', `/intro?q=${STEP_OF[r.field]}`);
        return r;
      }),
      (r) => {
        if (r.next === 'in') return arrive(r.me);
        setSent(true);
        go('code');
      },
    );

  if (step === 'in') return <In me={(me ?? known)!} />;

  const at = Math.min(ASKED.length, STEPS.indexOf(step) + 1);
  const top = (
    <div className="itop">
      {step !== 'who' && <BackButton onClick={back} />}
      <div className="ibar" role="progressbar" aria-label="Questions" aria-valuemin={1} aria-valuemax={ASKED.length} aria-valuenow={at}>
        {ASKED.map((s, i) => <i key={s} className={i < at ? 'on' : undefined} />)}
      </div>
    </div>
  );
  const withFields = signedIn || byEmail;
  const word = (k: keyof Other, label: string) => (label.endsWith(' else') ? (other[k] ?? label) : label);
  // Somebody else filled these in, so they see them before they send them.
  const told = a.fromLink && kind && builds && (
    <div className="itold">
      <dl>
        <div><dt>To meet</dt><dd>{meets.map((m) => word('meets', MEET_LABEL[m])).join(', ')}</dd></div>
        <div><dt>You</dt><dd>{word('kind', KIND_LABEL[kind])}</dd></div>
        <div><dt>You build</dt><dd>{word('builds', FIELD_LABEL[builds])}</dd></div>
        <div><dt>You need</dt><dd>{needsList(needs, other.needs ?? null)}</dd></div>
      </dl>
      <button type="button" className="ilink" onClick={() => go('who')}>Change</button>
    </div>
  );

  return (
    <Screen id={step === 'reach' && !withFields ? 'last' : step} top={top} onPress={() => pressed(a)}>
      {step === 'who' && (
        <>
          <Title hint={`Pick up to ${MAX_PICKS}`}>Who would you love to meet?</Title>
          <Tiles of="q" tiles={MEET_TILES} label={MEET_LABEL} on={(m) => meets.includes(m)} pick={(m) => change({ meets: toggle(meets, m) })} own={own('meets', 'Someone else', 'Who is it?', meets.includes('other'), () => change({ meets: toggle(meets, 'other') }))} />
          <Trouble bad={bad} />
          <Go off={!meets.length || (meets.includes('other') && !said('meets'))} onClick={() => go('you')}>Next</Go>
        </>
      )}
      {step === 'you' && (
        <>
          <Title>Which one are you?</Title>
          <Tiles of="q" tiles={MEET_TILES} label={KIND_LABEL} on={(k) => kind === k} pick={(k) => { change({ kind: k }); go('build'); }} own={own('kind', 'Someone else', 'What do you do?', kind === 'other', () => change({ kind: 'other' }))} />
          <Trouble bad={bad} />
          {kind && <Go off={kind === 'other' && !said('kind')} onClick={() => go('build')}>Next</Go>}
        </>
      )}
      {step === 'build' && (
        <>
          <Title>What do you build?</Title>
          <Tiles of="q" tiles={BUILD_TILES} label={FIELD_LABEL} on={(f) => builds === f} pick={(f) => { change({ builds: f, ...(f !== builds && { needs: [] }) }); go('need'); }} own={own('builds', 'Something else', 'What is it?', builds === 'other', () => change({ builds: 'other' }))} />
          <Trouble bad={bad} />
          {builds && <Go off={builds === 'other' && !said('builds')} onClick={() => go('need')}>Next</Go>}
        </>
      )}
      {step === 'need' && (
        <>
          <Title hint="We can introduce you to someone good. It’s free.">Anything you need right now?</Title>
          <Tiles of="q" tiles={needTiles(builds)} label={FIELD_LABEL} on={(f) => needs.includes(f)} pick={(f) => change({ needs: toggle(needs, f) })} own={own('needs', 'Something else', 'What is it?', needs.includes('other'), () => change({ needs: toggle(needs, 'other') }))} />
          <Trouble bad={bad} />
          <Go off={needs.includes('other') && !said('needs')} onClick={() => go('reach')}>{needs.length ? 'Next' : 'Not right now'}</Go>
        </>
      )}
      {step === 'reach' && !withFields && (
        <>
          <Title hint="So they know you’re real">Last step</Title>
          {told}
          <ContinueWithX next={REACH} />
          <Quiet onClick={() => { setBad(null); setByEmail(true); }}>Use email instead</Quiet>
          <Trouble bad={bad ?? (signinFailed ? { error: 'Sign-in didn’t work. Try again, or use your email.' } : null)} next={REACH} />
          <p className="iterms">{curly(INTRO_TERMS)}</p>
        </>
      )}
      {step === 'reach' && withFields && (
        <form noValidate ref={form} onSubmit={(e) => { e.preventDefault(); send(); }}>
          {signedIn ? <Title hint="So we can tell you when we find someone.">Where should we write?</Title> : <Title>Where can we reach you?</Title>}
          {told}
          <div className="ifields">
            {!signedIn && box('name', { 'aria-label': 'Your name', placeholder: 'Your name', autoComplete: 'name', maxLength: MAX_NAME })}
            {box('site', { 'aria-label': 'Your website', placeholder: 'yourcompany.com', inputMode: 'url', autoComplete: 'url', autoCapitalize: 'none', maxLength: MAX_SITE })}
            {box('email', { 'aria-label': 'Your email', placeholder: 'you@yourcompany.com', type: 'email', autoComplete: 'email', maxLength: 254 })}
          </div>
          {!signedIn && mine.email && a.email && a.email.trim().toLowerCase() !== mine.email.toLowerCase() && <p className="inote" role="status">Another address starts a new profile. Your intros stay with {mine.email}.</p>}
          {!field && <Trouble bad={bad} next={REACH} />}
          <Go submit busy={pending}>Get an intro</Go>
          {!signedIn && <Quiet onClick={() => { setBad(null); setByEmail(false); }}>Use X instead</Quiet>}
          <p className="iterms">{curly(INTRO_TERMS)}</p>
        </form>
      )}
      {step === 'code' && <Code email={codeElsewhere ? undefined : a.email} onDone={arrive} />}
    </Screen>
  );
}

/** They're in. One thing to look at first, which they can leave: the line about what they make. */
function In({ me }: { me: Me }) {
  const [asks, setAsks] = useState(!me.makes && me.own);
  const draft = useDraft(asks);
  return (
    <Screen id="in">
      <Title hint="We’ll email you when we find someone who’d like to meet you. You only pay if you want to meet them.">You’re in.</Title>
      {asks && draft === undefined && (
        <>
          <p className="imakes" role="status">We’re reading your website.</p>
          <span className="ispin" aria-hidden="true" />
        </>
      )}
      {asks && draft !== undefined && <Makes name={me.name} was={draft ?? ''} yes="Looks right" done={() => setAsks(false)} skip={() => setAsks(false)} />}
      <Link href="/intros" className={asks ? 'ilink' : 'btn wgo inext'}>See your intros</Link>
      {!asks && me.photo && <ShowMe on={me.shown} act={showMe} />}
    </Screen>
  );
}

/** Six digits, typed, pasted, or offered by the phone. They send themselves; the button is for whoever looks for one. */
function Code({ email, onDone }: { email?: string; onDone: (me: Me) => void }) {
  const [code, setCode] = useState('');
  const [again, setAgain] = useState(false);
  const { run, pending, bad, setBad } = useAct();
  const send = (typed: string) => run(() => typeCode(typed), (r) => onDone(r.me));
  const box = useRef<HTMLInputElement>(null);
  useEarlyText(box, '', (typed) => setCode(typed.replace(/\D/g, '').slice(0, 6)));
  return (
    <form noValidate onSubmit={(e) => { e.preventDefault(); if (code.length === 6) send(code); }}>
      <Title hint={`We sent six digits to ${email || 'your email'}.`}>Check your email</Title>
      <div className="ifields">
        <input
          ref={box} data-first="" className="icode" aria-label="Your six digits" aria-describedby="q ierr" aria-invalid={bad ? true : undefined} placeholder="000000" inputMode="numeric" autoComplete="one-time-code" value={code} readOnly={pending}
          onChange={(e) => {
            const typed = e.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(typed);
            setBad(null);
            setAgain(false);
            if (typed.length === 6 && typed !== code) send(typed);
          }}
        />
      </div>
      <Trouble bad={bad} next="/intros" />
      <Go submit busy={pending} off={code.length < 6}>That’s it</Go>
      <Quiet busy={pending} onClick={() => run(newCode, () => { setCode(''); setAgain(true); })}>Send a new code</Quiet>
      <p className="iterms" role="status">{again ? 'A new one is on its way.' : 'It can take a minute. Look in spam too.'}</p>
    </form>
  );
}

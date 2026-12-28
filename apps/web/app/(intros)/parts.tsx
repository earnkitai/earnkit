'use client';

import { useEffect, useLayoutEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowLeft, User } from '@phosphor-icons/react';
import { Avatar } from '../ui/Avatar';
import { XGlyph } from '../ui/XGlyph';
import { useReady } from '../ui/use-ready';
import type { Face } from '../../lib/intros/view';
import type { Answer, Failed } from './actions';
import { hostOf } from '../../lib/intro-terms';

/** What the pages of an intro share. */
export const FAILED = 'Something went wrong. Try again.';
/** Our sentences are written with a straight apostrophe in lib. */
export const curly = (s: string) => s.replace(/'/g, '’');

/** A second tap that was meant for the screen before, on what now stands in its place, does nothing (.icard[data-hold]). The keyboard still works. */
const HOLD_MS = 400;
/** The first screen of a page load replaces nothing. */
let begun = false;

/**
 * One screen on the glass. The glass stays when id changes; what is on it comes in, and its title is read out, so the keyboard goes on
 * from there.
 */
export function Screen({ id, top, wide, onPress, children }: { id: string; top?: ReactNode; wide?: boolean; /** Any button or link in it, before that does its work. */ onPress?: () => void; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  const shown = useRef(id);
  const [first] = useState(!begun);
  const held = useRef(first ? id : null);
  useLayoutEffect(() => {
    begun = true;
    if (held.current === id) return;
    held.current = null;
    const el = box.current!;
    el.dataset.hold = '';
    const t = setTimeout(() => delete el.dataset.hold, HOLD_MS);
    return () => {
      clearTimeout(t);
      delete el.dataset.hold;
    };
  }, [id]);
  useEffect(() => {
    if (shown.current === id) return;
    shown.current = id;
    (box.current?.querySelector<HTMLElement>('[aria-invalid=true]') ?? box.current?.querySelector<HTMLElement>('[data-first]') ?? box.current?.querySelector('h1'))?.focus({ preventScroll: true });
    scrollTo(0, 0);
  }, [id]);
  return (
    <section className={wide ? 'wst icard iwide' : 'wst icard'} ref={box} onClickCapture={onPress && ((e) => { if ((e.target as Element).closest('button, a')) onPress(); })}>
      {top}
      <div className="istep" key={id}>{children}</div>
    </section>
  );
}
export function Title({ hint, children }: { hint?: ReactNode; children: ReactNode }) {
  return (
    <>
      <h1 className="ext" id="q" tabIndex={-1}>{children}</h1>
      {hint && <p className="ihint">{hint}</p>}
    </>
  );
}
export const BackButton = ({ onClick }: { onClick: () => void }) => (
  <button type="button" className="iback" aria-label="Back" onClick={onClick}><ArrowLeft size={20} /></button>
);

/** Runs one thing at a time, and keeps what it said when it was refused. */
export function useAct() {
  const [pending, start] = useTransition();
  const [bad, setBad] = useState<Failed | null>(null);
  const run = <T extends object>(act: () => Promise<T>, then?: (r: Exclude<T, { error: string }>) => void) => {
    if (pending) return;
    start(async () => {
      setBad(null);
      const r: T | Failed = await act().catch(() => ({ error: FAILED }));
      // After an await React needs telling again that this belongs to the same change: the page and the answer then show at once.
      start(() => {
        if ('error' in r) setBad(r as Failed);
        else then?.(r as Exclude<T, { error: string }>);
      });
    });
  };
  return { run, pending, bad, setBad };
}

/** Beside what it is about. fix: where they can do something about it. */
export function Trouble({ id = 'ierr', bad, next }: { id?: string; bad: Failed | null; /** After signing in, when not this page. */ next?: string }) {
  const path = usePathname();
  const line = useRef<HTMLParagraphElement>(null);
  // The box it is about, when there is one: that is where they go on.
  useEffect(() => {
    if (bad) line.current?.closest('.istep')?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
  }, [bad]);
  return (
    <p className="ierr" id={id} role="alert" ref={line}>
      {bad && curly(bad.error)}
      {bad?.fix === 'settings' && <> <Link href="/intros">Your settings</Link></>}
      {bad?.fix === 'sign_in' && <> <a href={`/x/start?next=${encodeURIComponent(next ?? path)}`}>Continue with X</a></>}
    </p>
  );
}

/** The white button that does something. Off until the page is interactive, without looking off. */
export function Go({ busy, off, onClick, submit, children }: { busy?: boolean; off?: boolean; onClick?: () => void; submit?: boolean; children: ReactNode }) {
  const ready = useReady();
  return (
    <button type={submit ? 'submit' : 'button'} className="btn wgo inext" disabled={!ready || off} data-wait={ready || off ? undefined : ''} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={busy ? undefined : onClick}>
      {children}
    </button>
  );
}
/** The quiet way next to it. */
export function Quiet({ busy, onClick, children }: { busy?: boolean; onClick: () => void; children: ReactNode }) {
  const ready = useReady();
  return <button type="button" className="ilink" disabled={!ready} data-wait={ready ? undefined : ''} aria-disabled={busy || undefined} onClick={busy ? undefined : onClick}>{children}</button>;
}
export const ContinueWithX = ({ next }: { next: string }) => (
  <a href={`/x/start?next=${encodeURIComponent(next)}`} className="btn wgo inext" aria-label="Continue with X">Continue with <XGlyph /></a>
);

/** Their photo, or the first letter of their name. No name: someone who isn't named yet. */
export function Photo({ name = '', url = null, size = 72 }: { name?: string; url?: string | null; size?: number }) {
  return name ? <Avatar url={url} label={name} size={size} className="iface" fallbackClassName="iface idot" style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }} /> : <span className="iface idot" style={{ width: size, height: size }} aria-hidden="true"><User size={Math.round(size * 0.5)} weight="light" /></span>;
}

/** Someone, or the kind of someone: a photo, a line under the name, and what else is known. */
export function PersonCard({ name, role, photo, logo, face = true, children }: { name: string; role?: string; photo?: string | null; logo?: string; face?: boolean; children?: ReactNode }) {
  return (
    <div className="wgc iperson">
      <div className="iwho">
        <Photo name={face ? name : ''} url={photo} size={face ? 72 : 64} />
        <span><b>{name}</b>{role && <i>{role}</i>}</span>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {logo && <img className="wlogo" src={logo} alt="" width={52} height={52} />}
      </div>
      {children}
    </div>
  );
}

/** Where to read about them. */
export const Links = ({ of }: { of: Pick<Face, 'handle' | 'site'> }) => (
  <div className="ilinks">
    {of.handle && <a href={`https://x.com/${of.handle}`} target="_blank" rel="noopener noreferrer"><XGlyph /> @{of.handle}</a>}
    <a href={of.site} target="_blank" rel="noopener noreferrer">{hostOf(of.site)}</a>
  </div>
);

/** On or off. */
export function Switch({ on, busy, label, note, onChange }: { on: boolean; busy: boolean; label: string; note?: ReactNode; onChange: (on: boolean) => void }) {
  const ready = useReady();
  return (
    <label className="iswitch">
      <span>{label}{note && <i>{note}</i>}</span>
      <input type="checkbox" role="switch" checked={on} disabled={!ready} aria-busy={busy || undefined} onChange={(e) => !busy && onChange(e.target.checked)} />
    </label>
  );
}

/** "Show me on EarnKit", with its answer. */
export function ShowMe({ on, act }: { on: boolean; act: (on: boolean) => Promise<Answer> }) {
  const { run, pending, bad } = useAct();
  const [is, setIs] = useState(on);
  return (
    <>
      <Switch on={is} busy={pending} label="Show me on EarnKit" note="Your photo, name, company and what you do, once we’ve had a look. Never what you’re looking for." onChange={(to) => { setIs(to); run(async () => { const r = await act(to); if ('error' in r) setIs(!to); return r; }); }} />
      <Trouble bad={bad} />
    </>
  );
}

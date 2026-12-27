'use client';

import Link from 'next/link';
import { useRef, useState, useTransition } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { CreatorAvatar } from '../ui/CreatorAvatar';
import { FAILED } from '../ui/calls/bits';
import { useReady, wait } from '../ui/use-ready';
import { ROLE_LABEL } from '../../lib/calls/choices';
import type { CallPerson } from '../../lib/calls/list';
import { CALL_ROLES, type CallRole } from '../../lib/formats';
import { findPeopleAction, leaveEmailAction } from './actions';

/** What is on screen: who, for which words and role. others: nobody with that role fits the words, these people do. */
type Shown = { people: CallPerson[]; q: string; role: CallRole | null; others?: boolean };

/** The search, the roles and the cards. Words are sent on Enter or Search, not on every key: what nobody fits is saved. */
export function FindPeople({ everyone }: { everyone: CallPerson[] }) {
  const ready = useReady();
  const box = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState<Shown>({ people: everyone, q: '', role: null });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // A newer search makes an older answer moot.
  const seq = useRef(0);
  // The role last tapped, even before its answer is here: a search sent right after keeps it.
  const role = useRef<CallRole | null>(null);
  const roles = CALL_ROLES.filter((r) => everyone.some((p) => p.roles.includes(r)));

  const look = (picked: CallRole | null) => {
    role.current = picked;
    const q = (box.current?.value ?? '').trim();
    const mine = ++seq.current;
    setError(null);
    if (!q && !picked) return setShown({ people: everyone, q, role: null });
    start(async () => {
      const r = await findPeopleAction({ q, role: picked }).catch(() => ({ error: FAILED }));
      if (mine !== seq.current) return;
      if ('error' in r) return setError(r.error);
      setShown(r.instead?.length ? { people: r.instead, q, role: picked, others: true } : { people: r.people, q, role: picked });
    });
  };

  return (
    <>
      <h1 className="ext ftitle">Who would you love to meet?</h1>
      <form
        role="search"
        className="ksearch kglass"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          look(role.current);
        }}
      >
        <MagnifyingGlass size={19} aria-hidden="true" />
        <input
          ref={box}
          type="search"
          className="fin"
          placeholder="Search by name, role or company"
          aria-label="Search by name, role or company"
          maxLength={140}
          autoComplete="off"
          enterKeyHint="search"
          onChange={(e) => {
            // Cleared: everyone is back at once.
            if (!e.target.value) look(role.current);
          }}
        />
        <button type="submit" className="btn sm" {...wait(ready)} aria-busy={pending}>
          Search
        </button>
      </form>
      {roles.length > 1 && (
        <div className="kpills ksmall" role="group" aria-label="What they do">
          {[null, ...roles].map((r) => (
            <button key={r ?? 'all'} type="button" className="kpill" aria-pressed={shown.role === r} onClick={() => look(r)}>
              {r ? ROLE_LABEL[r] : 'Everyone'}
            </button>
          ))}
        </div>
      )}
      <p className="kerr kmidt" role="alert">{error}</p>
      <p className="kvh" role="status">
        {shown.q || shown.role ? `${shown.people.length} ${shown.people.length === 1 ? 'person' : 'people'}` : ''}
      </p>
      {shown.others && shown.role && <p className="mut kothers">Nobody who picked {ROLE_LABEL[shown.role]} fits that yet. {shown.people.length === 1 ? 'This person does' : 'These people do'}.</p>}
      {shown.people.length > 0 ? (
        <ul className="kcards" aria-label="People" aria-busy={pending}>
          {shown.people.map((p) => (
            <li key={p.handle}>
              <Link href={`/@${p.handle}`} className="kglass kperson">
                <span className="kpw">
                  <CreatorAvatar name={p.name} handle={p.handle} url={p.avatarUrl} size={48} />
                  <span>
                    <b>{p.name}</b>
                    <span className="mut kbio">{p.bio || `@${p.handle}`}</span>
                  </span>
                </span>
                <span className="kpb">
                  <span className="mut">{p.roles.map((r) => ROLE_LABEL[r]).join(', ')}</span>
                  <span className="ext">${p.price.toLocaleString('en-US')}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Nobody key={shown.q} q={shown.q} />
      )}
    </>
  );
}

/** Nobody fits: their email, saved with what they looked for. */
function Nobody({ q }: { q: string }) {
  const ready = useReady();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();
  if (!q)
    return (
      <div className="kglass knobody">
        <h2>The first people are joining now</h2>
        <p className="mut">Come back soon to see who is here.</p>
      </div>
    );
  return (
    <form
      className="kglass knobody"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        start(async () => {
          const r = await leaveEmailAction({ text: q, email: input.current?.value ?? '' }).catch(() => ({ error: FAILED }));
          if ('error' in r) return setError(r.error);
          setError(null);
          setDone(true);
        });
      }}
    >
      <h2>Nobody like that yet</h2>
      {done ? (
        <p className="mut" role="status">
          Thank you. We&apos;ll write if someone fits.
        </p>
      ) : (
        <>
          <p className="mut" id="knobodyh">
            Leave your email and we&apos;ll write if someone fits.
          </p>
          <div className="kline">
            <input
              ref={input}
              className="kin"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@company.com"
              aria-label="Your email"
              aria-describedby="knobodyh"
              maxLength={254}
              onChange={() => setError(null)}
            />
            <button type="submit" className="btn" {...wait(ready)} aria-busy={pending}>
              Send
            </button>
          </div>
          <p className="kerr" role="alert">{error}</p>
        </>
      )}
    </form>
  );
}

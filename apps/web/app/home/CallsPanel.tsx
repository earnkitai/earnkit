'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { MyCallProfile } from '../../lib/calls/profile';
import { NOT_FOR_LABEL, PRICE_PICKS, ROLE_LABEL, TOPIC_LABEL, toProfile, type Picks } from '../../lib/calls/choices';
import { NOT_FOR_OPTIONS, Pills, PricePills, ROLE_OPTIONS, TOPIC_OPTIONS } from '../ui/calls/Pills';
import { saveCallLink, saveCalls, saveCallsOn } from './actions';

const FAILED = { error: 'Something went wrong. Try again.' };
const picksOf = (c: MyCallProfile): Picks => ({
  roles: c.roles,
  for: c.for,
  notFor: c.notFor,
  price: String(c.price),
  other: !(PRICE_PICKS as readonly number[]).includes(c.price),
});

/** Their calls: on or off, what the page says, and the booking link. Owner only: call has the link. */
export function CallsPanel({ call }: { call: MyCallProfile }) {
  const router = useRouter();
  const [on, setOn] = useState(call.on);
  const [open, setOpen] = useState<'edit' | 'link' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const edit = useRef<HTMLButtonElement>(null);
  const link = useRef<HTMLButtonElement>(null);
  const last = useRef<'edit' | 'link' | null>(null);

  // Closing a form puts the focus back on the button that opened it.
  useEffect(() => {
    if (open === null && last.current) (last.current === 'edit' ? edit : link).current?.focus();
    last.current = open;
  }, [open]);

  const flip = () => {
    if (pending) return;
    const next = !on;
    setOn(next);
    setError(null);
    start(async () => {
      const r = await saveCallsOn(next).catch(() => FAILED);
      if ('error' in r) {
        setOn(!next);
        return setError(r.error);
      }
      router.refresh();
    });
  };

  return (
    <section id="calls" className="kc" aria-labelledby="h-calls">
      <h2 id="h-calls" className="hh">Your calls</h2>
      <div className="kglass">
        <div className="ktop">
          <div>
            <div className={`ext ${on ? '' : 'off'}`}>${call.price.toLocaleString('en-US')}</div>
            <div className="mut">15 minute video call</div>
          </div>
          <button type="button" role="switch" aria-checked={on} className="ksw" onClick={flip}>
            Taking calls
            <i aria-hidden="true" />
          </button>
        </div>
        <p className="mut khint" role="status">{on ? '' : "Your page says you're not taking calls right now."}</p>
        <p className="kerr" role="alert">{error}</p>
        {open === 'edit' ? (
          <EditCalls call={call} onClose={() => setOpen(null)} />
        ) : (
          <>
            <dl className="krows">
              <Row label="I am a">{call.roles.map((r) => ROLE_LABEL[r]).join(', ')}</Row>
              <Row label="Book me for">{call.for.map((t) => TOPIC_LABEL[t]).join(', ')}</Row>
              <Row label="Not for">{call.notFor.map((n) => NOT_FOR_LABEL[n]).join(', ') || 'Nothing ruled out'}</Row>
              {open !== 'link' && (
                <Row
                  label="Booking link"
                  action={
                    <button type="button" ref={link} className="klink" aria-label={call.link ? 'Change booking link' : 'Add booking link'} onClick={() => setOpen('link')}>
                      {call.link ? 'Change' : 'Add'}
                    </button>
                  }
                >
                  {call.link ? call.link.replace(/^https:\/\//, '') : <span className="mut">Not added yet</span>}
                </Row>
              )}
            </dl>
            {open === 'link' ? (
              <LinkForm saved={call.link} onClose={() => setOpen(null)} />
            ) : (
              <button type="button" ref={edit} className="btn ghost sm kedit" aria-label="Edit calls" onClick={() => setOpen('edit')}>
                Edit
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function Row({ label, action, children }: { label: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="krow">
      <dt>{label}</dt>
      <dd>{children}</dd>
      {action}
    </div>
  );
}

function EditCalls({ call, onClose }: { call: MyCallProfile; onClose: () => void }) {
  const router = useRouter();
  const [picks, setPicks] = useState(() => picksOf(call));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const first = useRef<HTMLHeadingElement>(null);
  useEffect(() => first.current?.focus(), []);
  const pick = (p: Partial<Picks>) => {
    setPicks({ ...picks, ...p });
    setError(null);
  };
  return (
    <form
      noValidate
      className="krowf krows"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        start(async () => {
          const r = await saveCalls(toProfile(picks)).catch(() => FAILED);
          if ('error' in r) return setError(r.error);
          router.refresh();
          onClose();
        });
      }}
    >
      <div className="kq">
        <h3 id="kq-roles" ref={first} tabIndex={-1} style={{ outline: 0 }}>I am a</h3>
        <Pills options={ROLE_OPTIONS} on={picks.roles} max={2} onChange={(roles) => pick({ roles })} labelledBy="kq-roles" />
      </div>
      <div className="kq">
        <h3 id="kq-for">Book me for</h3>
        <Pills options={TOPIC_OPTIONS} on={picks.for} onChange={(v) => pick({ for: v })} labelledBy="kq-for" />
      </div>
      <div className="kq">
        <h3 id="kq-not">Not for</h3>
        <Pills options={NOT_FOR_OPTIONS} on={picks.notFor ?? []} onChange={(notFor) => pick({ notFor })} labelledBy="kq-not" />
      </div>
      <div className="kq">
        <h3 id="kq-price">15 minutes with me costs</h3>
        <PricePills price={picks.price} other={picks.other} onChange={pick} labelledBy="kq-price" />
      </div>
      <p className="kerr" role="alert">{error}</p>
      <div className="ksave">
        <button type="submit" className="btn" aria-label="Save calls" aria-busy={pending}>
          Save
        </button>
        <button type="button" className="btn ghost" disabled={pending} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function LinkForm({ saved, onClose }: { saved: string | null; onClose: () => void }) {
  const router = useRouter();
  const [value, setValue] = useState(saved ?? '');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <form
      noValidate
      className="krowf"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        start(async () => {
          const r = await saveCallLink(value).catch(() => FAILED);
          if ('error' in r) return setError(r.error);
          router.refresh();
          onClose();
        });
      }}
    >
      <label className="kfld">
        <span>Your booking link</span>
        <input
          ref={field}
          className="kin"
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="calendly.com/you/15min"
          maxLength={500}
          value={value}
          aria-describedby="klinkh"
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
        />
      </label>
      <p id="klinkh" className="mut khint">Calendly, Cal.com or Google, set to 15 minutes. Only someone who has paid sees it.</p>
      <p className="kerr" role="alert">{error}</p>
      <div className="ksave">
        <button type="submit" className="btn" aria-label="Save booking link" aria-busy={pending}>
          Save
        </button>
        <button type="button" className="btn ghost" disabled={pending} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

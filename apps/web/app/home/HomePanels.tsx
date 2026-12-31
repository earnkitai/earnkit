'use client';

import { useCallback, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowsClockwise,
  Check,
  LinkSimple,
  PencilSimple,
} from '@phosphor-icons/react';
import { PriceRows } from '../ui/PriceStepper';
import { FORMAT } from '../ui/booking/format';
import { FORMATS_ON_SALE } from '../../lib/formats';
import { CopyButton } from '../ui/CopyButton';
import { PaidTo, PayoutSheet } from '../ui/PayoutSheet';
import { useEarlyText, useReady, wait } from '../ui/use-ready';
import type { PriceSet } from '../../lib/prices';
import { refreshNumbers, saveEmail, saveEmailBookings, savePayout, savePrices, saveTopics } from './actions';

const usd = (n: number) => `$${n.toLocaleString('en-US')}`;

/** Copies the creator's page link; shows "Copied" for a moment. */
export function PageLink({ url, label, className }: { url: string; label: string; className?: string }) {
  const [done, setDone] = useState(false);
  const ready = useReady();
  return (
    <button
      type="button"
      {...wait(ready)}
      className={`btn ghost sm hlink ${className ?? ''}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        } catch {
          // Clipboard blocked: nothing else to do.
        }
      }}
    >
      {done ? <Check size={15} weight="bold" /> : <LinkSimple size={15} />}
      <span aria-live="polite">{done ? 'Copied' : label}</span>
    </button>
  );
}

/** v7.3: the creator's page link for their X bio, shown as people read it, with Copy. */
export function BioPanel({ url, shown }: { url: string; shown: string }) {
  return (
    <section aria-labelledby="h-bio">
      <h2 id="h-bio" className="hh">Add this to your X bio</h2>
      <div className="g hcard hbio">
        <span className="hbiou">{shown}</span>
        <CopyButton text={url} />
      </div>
    </section>
  );
}

/** Chips with icons plus Edit; Edit opens the steppers in place. A price cleared in Edit keeps the saved one. */
export function PricesPanel({ initial, title = 'Your prices' }: { initial: PriceSet; title?: string }) {
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const save = () =>
    start(async () => {
      setError(null);
      const r = await savePrices(draft);
      if ('error' in r) return setError(r.error);
      const now = { ...saved };
      for (const f of FORMATS_ON_SALE) now[f] = draft[f] ?? saved[f];
      setSaved(now);
      setDraft(now);
      setEditing(false);
      router.refresh();
    });

  return (
    <section aria-labelledby="h-prices">
      <h2 id="h-prices" className="hh">{title}</h2>
      {editing ? (
        <>
          <div className="g offers hcard">
            <PriceRows prices={draft} onChange={setDraft} />
          </div>
          <div className="hrow">
            <button type="button" className="btn sm" aria-label="Save prices" disabled={pending} onClick={save}>
              Save
            </button>
            <button
              type="button"
              className="btn ghost sm"
              disabled={pending}
              onClick={() => {
                setDraft(saved);
                setEditing(false);
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <div className="hchips">
          {FORMATS_ON_SALE.map((f) => {
            const { Icon, label } = FORMAT[f];
            const price = saved[f];
            return (
              <span key={f} className="hchip">
                <Icon size={16} /> {label} {price === undefined ? 'not set' : usd(price)}
              </span>
            );
          })}
          <button type="button" className="hchip hedit" aria-label="Edit prices" onClick={() => setEditing(true)}>
            <PencilSimple size={16} /> Edit
          </button>
        </div>
      )}
      <p className="herr" role="alert">{error}</p>
    </section>
  );
}

/** Up to 3 topics; each tap saves. */
export function TopicsPanel({ all, initial }: { all: string[]; initial: string[] }) {
  const [on, setOn] = useState<string[]>(initial);
  const [error, setError] = useState<string | null>(null);
  const [, start] = useTransition();

  const toggle = (t: string) => {
    const prev = on;
    const next = on.includes(t) ? on.filter((x) => x !== t) : [...on, t];
    if (next.length > 3) return;
    setOn(next);
    setError(null);
    start(async () => {
      const r = await saveTopics(next);
      if ('error' in r) {
        setOn(prev);
        setError(r.error);
      }
    });
  };

  return (
    <section aria-labelledby="h-topics">
      <h2 id="h-topics" className="hh">
        Topics <span className="hhint mut">Up to 3. Founders find you by these.</span>
      </h2>
      <div className="hchips">
        {all.map((t) => {
          const pressed = on.includes(t);
          return (
            <button
              key={t}
              type="button"
              className={`fchip hchipt ${pressed ? 'on' : ''}`}
              aria-pressed={pressed}
              disabled={!pressed && on.length >= 3}
              onClick={() => toggle(t)}
            >
              {t}
            </button>
          );
        })}
      </div>
      <p className="herr" role="alert">{error}</p>
    </section>
  );
}

/** "Paid to ..." with Change, which opens the payout sheet. */
export function PayoutPanel({ current, askEmail }: { current: { name: string | null; short: string } | null; askEmail?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <section aria-labelledby="h-payout">
      <h2 id="h-payout" className="hh">Payout</h2>
      <div className="g hcard hpay">
        {current ? (
          <PaidTo name={current.name} short={current.short}>
            <button type="button" className="paidch" aria-label="Change payout wallet" onClick={() => setOpen(true)}>
              Change
            </button>
          </PaidTo>
        ) : (
          <div className="paid">
            <div className="paidt mut">No payout wallet yet.</div>
            <button type="button" className="paidch" aria-label="Change payout wallet" onClick={() => setOpen(true)}>
              Add
            </button>
          </div>
        )}
      </div>
      <p className="hnote mut">USDC on Base. Applies to new bookings.</p>
      <PayoutSheet
        open={open}
        onClose={close}
        confirmLabel="Save"
        note="USDC on Base. Applies to new bookings."
        askEmail={askEmail}
        onConfirm={async (input, via, email) => {
          const r = await savePayout(input, via, email);
          if ('error' in r) {
            router.refresh();
            return r.error;
          }
          setOpen(false);
          router.refresh();
          return undefined;
        }}
      />
    </section>
  );
}

/**
 * The email for booking notifications (Task 9). Saved: the address with Edit, and whether booking emails are
 * on (Turn off / Turn on). Not saved or editing: the field with Save; blank clears it.
 */
export function EmailPanel({ initial, emailBookings }: { initial: string; emailBookings: boolean }) {
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [value, setValue] = useState(initial);
  const [editing, setEditing] = useState(!initial);
  const [on, setOn] = useState(emailBookings);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const box = useRef<HTMLInputElement>(null);
  useEarlyText(box, initial, setValue);
  const ready = useReady();
  return (
    <section aria-labelledby="h-email">
      <h2 id="h-email" className="hh">
        <label htmlFor="hemail">{initial ? 'Email for bookings' : 'Add your email to hear when a founder books you'}</label>
      </h2>
      {editing ? (
        /* Format is checked on the server, with one message for every case. */
        <form
          className="hemail"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await saveEmail(value);
              if ('error' in r) return setMsg({ ok: false, text: r.error });
              const v = value.trim();
              // Only the first address turns emails on; an edit keeps the state.
              if (v && !saved) setOn(true);
              setSaved(v);
              setValue(v);
              if (v) setEditing(false);
              setMsg({ ok: true, text: 'Saved' });
              router.refresh();
            });
          }}
        >
          <input
            ref={box}
            id="hemail"
            className="pshin"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@example.com"
            maxLength={254}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setMsg(null);
            }}
          />
          <button type="submit" className="btn" aria-label="Save email" disabled={pending || !ready}>
            Save
          </button>
        </form>
      ) : (
        <div className="hchips">
          <span className="hchip hemailv">{saved}</span>
          <button
            type="button"
            className="hchip hedit"
            aria-label="Edit email"
            onClick={() => {
              setEditing(true);
              setMsg(null);
            }}
          >
            <PencilSimple size={16} /> Edit
          </button>
        </div>
      )}
      {saved && !editing && (
        <p className="hnote mut">
          {on ? 'Booking emails are on.' : 'Booking emails are off. The bell still shows every booking.'}{' '}
          <button
            type="button"
            className="hinl"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await saveEmailBookings(!on);
                if ('error' in r) return setMsg({ ok: false, text: r.error });
                setOn(!on);
              })
            }
          >
            {on ? 'Turn off' : 'Turn on'}
          </button>
        </p>
      )}
      <p className="hnote mut">Only for bookings. Never shown on your page.</p>
      <p className={msg?.ok ? 'hok' : 'herr'} role={msg?.ok ? 'status' : 'alert'}>
        {msg?.text}
      </p>
    </section>
  );
}

export function RefreshButton() {
  const router = useRouter();
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="hrefresh">
      <button
        type="button"
        className="btn ghost sm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await refreshNumbers();
            setMsg('error' in r ? r.error : 'Numbers updated');
            if ('ok' in r) router.refresh();
          })
        }
      >
        <ArrowsClockwise size={15} />
        Refresh my numbers
      </button>
      <span className="hnote mut" role="status">
        {msg}
      </span>
    </div>
  );
}

'use client';

import Link from 'next/link';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, CaretRight, Check } from '@phosphor-icons/react';
import {
  acceptCallAction, addCallNoteAction, agreeCallTimeAction, answerCallReportAction, callOffAction, callWentFineAction, counterCallAction, declineCallAction, hadCallAction,
  refuseCallPriceAction, reportCallAction, setCallTimeAction, takeCallPriceAction, withdrawCallAction,
} from '../../b/[code]/actions';
import { saveEmailBookings, saveEmailOn } from '../../home/actions';
import { ALSO_TAKE, askPath, priceDigits, TOPIC_LABEL } from '../../../lib/calls/choices';
import type { CallPerson } from '../../../lib/calls/list';
import { afterLine, answerLine, closeTime, decidedLine, noTime, notAgreed, offLine, payPromise, reviewLine, waitingLine } from '../../../lib/calls/says';
import type { CallView } from '../../../lib/calls/view';
import type { EmailState } from '../../../lib/home';
import { boxTime, boxValue, calendarFile } from '../../../lib/calls/when';
import { money } from '../../../lib/money';
import { baseAddress, PayoutSheet } from '../PayoutSheet';
import { PayOnBase } from '../PayOnBase';
import { AutoRefresh } from '../booking/AutoRefresh';
import { CreatorAvatar } from '../CreatorAvatar';
import { useReady, wait } from '../use-ready';
import { Day, RefreshAt, Says, useAct, useMoment, When } from './bits';
import './calls.css';

type Sent = { ok: true } | { error: string };
type Answer = { link?: string; payout?: string; via?: string };

/**
 * /b/<code> for a call, for one of the two people on it. `v` is all this side may see (lib/calls/view.ts); the server
 * checks every tap again. One screen for each place a call can be, with one main button.
 */
export type CallBookingProps = {
  v: CallView;
  /** The person's booking page: only for the founder of a paid call (page.tsx). */
  calendar: string | null;
  /** The founder, once they may pay. */
  pay: { chainId: number; quote: { priceCents: number; feeCents: number; totalCents: number; feeWaived: boolean } } | null;
  /** Whether our emails reach this person. */
  emails: EmailState;
  /** The person's first yes asks for what is missing. */
  needs: { link: boolean; payout: boolean };
  /** Other people who take calls, for the founder when this one ended. */
  others: CallPerson[];
  /** Whether calls can still be asked for. */
  newCalls: boolean;
    /** The person, once paid: the wallet this booking paid (short). */
  paid: { via: 'base' | 'wallet'; to: string | null; tx: string | null } | null;
  /** The money is safe and EarnKit is finishing something. */
  finishing: string | null;
};

/** For a press that was refused because things changed meanwhile: the screen it was on may be gone with the refresh. */
const Refused = createContext<(error: string) => void>(() => {});

export function CallBooking(p: CallBookingProps) {
  const { v } = p;
  const s = v.screen;
  const place = `${s.is}:${v.at}:${v.agreed}`;
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(place);
  // After a tap the page says something new: a screen reader hears its title, and it starts at the top.
  // What a refused press said, and where. Shown on the screen that took its place, until that one goes too.
  const [refused, setRefused] = useState<{ place: string; at: string | null; error: string } | null>(null);
  const gone = refused && refused.place !== place && ['pick', 'booked', 'after', 'pay', 'said_yes', 'suggested'].includes(s.is) ? refused : null;
  useEffect(() => {
    if (was.current === place) return;
    if (refused && refused.place !== was.current) setRefused(null);
    was.current = place;
    box.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [place]);
  return (
    <div ref={box} className="kbk">
      <RefreshAt iso={v.changes} />
      <div role="alert">{gone && <p className="kglass kstill">{s.is === 'booked' && gone.at !== v.at ? 'Your call is still on. The time changed before you called it off.' : gone.error}</p>}</div>
      <Refused.Provider value={(error) => setRefused({ place, at: v.at, error })}>
        <Screen key={place} {...p} />
      </Refused.Provider>
      {p.finishing && <p className="mut kfoot">{p.finishing}</p>}
    </div>
  );
}

function Screen(p: CallBookingProps) {
  switch (p.v.screen.is) {
    case 'asked': return <Asked {...p} />;
    case 'request': return <Request {...p} />;
    case 'suggested': return <Suggested {...p} />;
    case 'pay': return <Pay {...p} />;
    case 'said_yes': return <SaidYes {...p} />;
    case 'confirming':
      return (
        <>
          <Head v={p.v} title="Still confirming your payment" line="This usually takes a few seconds. This page updates on its own." />
          <AutoRefresh />
        </>
      );
    case 'pick': return p.v.side === 'founder' ? <PickTime {...p} /> : <WaitForTime {...p} />;
    case 'booked': return <Booked {...p} />;
    case 'after': return <After {...p} />;
    case 'off': return <Off {...p} />;
    case 'waiting': return <Waiting {...p} />;
    case 'answer': return <AnswerIt {...p} />;
    case 'review': return <Review {...p} />;
    case 'moving': return <Moving {...p} />;
    case 'ended': return <Ended {...p} />;
  }
}

/** The screen, narrowed to the one its component is for. */
const on = <K extends CallView['screen']['is']>(v: CallView, _k: K) => v.screen as Extract<CallView['screen'], { is: K }>;

// ---- pieces ----

function Head({ v, title, line }: { v: CallView; title: string; line?: ReactNode }) {
  return (
    <div className="kwho">
      <CreatorAvatar name={v.them.name} handle={v.them.handle} url={v.them.avatarUrl} size={48} />
      <div>
        <h1 tabIndex={-1}>{title}</h1>
        {line && <p className="mut">{line}</p>}
      </div>
    </div>
  );
}

function Big({ title, children, tick }: { title: string; children?: ReactNode; tick?: boolean }) {
  return (
    <>
      {tick && (
        <div className="kok" aria-hidden="true">
          <Check size={28} weight="bold" />
        </div>
      )}
      <h1 className="ext kbig" tabIndex={-1}>
        {title}
      </h1>
      {children && <p className="mut klead">{children}</p>}
    </>
  );
}

const Err = ({ children }: { children: string | null }) => (
  <p className="kerr" role="alert">
    {children}
  </p>
);

function Quote({ who, children }: { who: string; children: string }) {
  return (
    <div className="kglass ksaid">
      <b>{who}</b>
      <p>{children}</p>
    </div>
  );
}

/** A second screen on the same page (a reason, a new time, "are you sure"). Back returns to the first, and so does Escape while nothing is typed. */
function Panel({ title, lead, back = 'Back', onBack, children }: { title: string; lead?: ReactNode; back?: string; onBack: () => void; children: ReactNode }) {
  const h = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    h.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    // Closed: the screen behind is read out from its title, instead of the focus being lost.
    return () => {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) document.querySelector<HTMLElement>('.kbk h1')?.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <div
      className="kstep"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        // A sheet on top closes itself, and typed text is never thrown away by a key.
        const box = e.currentTarget;
        if (box.querySelector('[role=dialog]') || [...box.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].some((i) => i.value.trim())) return;
        onBack();
      }}
    >
      <h1 className="ext kbig" ref={h} tabIndex={-1}>
        {title}
      </h1>
      {lead && <p className="mut klead">{lead}</p>}
      {children}
      <button type="button" className="klink kcenter" onClick={onBack}>
        {back}
      </button>
    </div>
  );
}

/** One question with one yes. */
function Sure({ title, lead, yes, back, onBack, act }: { title: string; lead: ReactNode; yes: string; back: string; onBack: () => void; act: () => Promise<Sent> }) {
  // Refused (the refund time changed): the page is read again, so the lead above says what is true now.
  const { run, pending, error } = useAct({ refused: useContext(Refused) });
  return (
    <Panel title={title} lead={lead} back={back} onBack={onBack}>
      <Err>{error}</Err>
      <button type="button" className="btn kwide" aria-busy={pending} onClick={() => run(act)}>
        {yes}
      </button>
    </Panel>
  );
}

/** A question with room for a few words, which the other person reads too. The box keeps its own value. */
function Tell({ title, first, lead, label, yes, required, onBack, act }: { title: string; first: string; lead?: ReactNode; label: string; yes: string; required?: boolean; onBack: () => void; act: (note: string) => Promise<Sent> }) {
  const { run, pending, error, setError } = useAct();
  const note = useRef<HTMLTextAreaElement>(null);
  return (
    <Panel title={title} lead={lead} onBack={onBack}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const text = (note.current?.value ?? '').trim();
          if (required && !text) {
            setError('Add a line first.');
            return note.current?.focus();
          }
          run(() => act(text));
        }}
      >
        <label className="kfld">
          <span>{label}</span>
          <textarea ref={note} className="kin karea" rows={4} maxLength={500} aria-describedby="kseen" onChange={() => setError(null)} />
        </label>
        <p id="kseen" className="mut khint">
          {first} sees this too.
        </p>
        <Err>{error}</Err>
        <button type="submit" className="btn kwide" aria-busy={pending}>
          {yes}
        </button>
      </form>
    </Panel>
  );
}

/** For someone we can't email. what: "when Maya answers". Turned off: one tap turns them on. */
function EmailAsk({ what, state }: { what: string; state: EmailState }) {
  const ready = useReady();
  const { run, pending, error, setError } = useAct();
  const input = useRef<HTMLInputElement>(null);
  if (state === 'on') return null;
  if (state === 'off')
    return (
      <div className="kglass kemail">
        <p>Your booking emails are off, so we can&apos;t write {what}.</p>
        <Err>{error}</Err>
        <button type="button" className="btn ghost kwide" {...wait(ready)} aria-busy={pending} onClick={() => run(() => saveEmailBookings(true))}>
          Turn them on
        </button>
      </div>
    );
  return (
    <form
      noValidate
      className="kglass kemail"
      onSubmit={(e) => {
        e.preventDefault();
        const v = (input.current?.value ?? '').trim();
        if (!v) return setError('Add your email, so we can write.');
        run(() => saveEmailOn(v));
      }}
    >
      <label className="kfld">
        <span>Where should we write {what}?</span>
        <input ref={input} className="kin" type="email" inputMode="email" autoComplete="email" placeholder="you@company.com" maxLength={254} aria-describedby="kmailh" onChange={() => setError(null)} />
      </label>
      <p id="kmailh" className="mut khint">
        This turns on emails about your bookings.
      </p>
      <Err>{error}</Err>
      <button type="submit" className="btn ghost kwide" {...wait(ready)} aria-busy={pending}>
        Save
      </button>
    </form>
  );
}

/** On a paid call, while things can still happen: only for someone with no address at all. */
const Reach = ({ p }: { p: CallBookingProps }) => (p.emails === 'none' ? <EmailAsk state="none" what="about this call" /> : null);

/** Name, what they do and their price, each a link to their page. */
function People({ list }: { list: CallPerson[] }) {
  return (
    <ul className="kglass kpeople" aria-label="People who take calls">
      {list.map((o) => (
        <li key={o.handle}>
          <Link href={`/@${o.handle}`}>
            <CreatorAvatar name={o.name} handle={o.handle} url={o.avatarUrl} size={48} />
            <span className="kpt">
              <b>{o.name}</b>
              <span className="mut kbio">{o.bio || `@${o.handle}`}</span>
            </span>
            <span className="ext">${o.price.toLocaleString('en-US')}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const NewCalls = createContext(true);
const SomeoneElse = ({ ghost }: { ghost?: boolean }) => {
  const open = useContext(NewCalls);
  return (
    <Link href={open ? '/people' : '/bookings'} className={`btn kwide ${ghost ? 'ghost' : ''}`}>
      {open ? 'Find someone else' : 'See your bookings'}
    </Link>
  );
};

// ---- before paying ----

function Asked({ v, emails, newCalls }: CallBookingProps) {
  const s = on(v, 'asked');
  const [back, setBack] = useState(false);
  const { first } = v.them;
  if (back)
    return <Sure title="Take your request back?" lead={`We'll tell ${first} it's no longer open. You haven't paid anything.`} yes="Take it back" back="Keep it" onBack={() => setBack(false)} act={() => withdrawCallAction(v.code)} />;
  return (
    <>
      <Head v={v} title={`Sent to ${first}`} line="You haven't paid anything" />
      {emails === 'on' ? (
        <div className="kglass">
          <p>We&apos;ll email you when {first} answers.</p>
        </div>
      ) : (
        <EmailAsk state={emails} what={`when ${first} answers`} />
      )}
      {newCalls && (
        <Link href="/people" className="btn ghost kwide">
          Ask someone else too
        </Link>
      )}
      <p className="mut kfoot">{s.until && <>Your request is open until <When iso={s.until} />.</>}</p>
      <button type="button" className="klink kcenter" onClick={() => setBack(true)}>
        Take it back
      </button>
    </>
  );
}

function Request({ v, needs }: CallBookingProps) {
  const s = on(v, 'request');
  const { first } = v.them;
  const [at, setAt] = useState<'card' | 'setup' | 'no' | 'price'>('card');
  const { run, pending, error } = useAct();
  const card = () => setAt('card');
  if (at === 'setup')
    return (
      <Panel title="Almost done" lead="You only do this once." onBack={card}>
        <SetUp needs={needs} yes="Say yes" send={(a) => acceptCallAction(v.code, a)} />
      </Panel>
    );
  if (at === 'no') return <SayNo v={v} onBack={card} onPrice={() => setAt('price')} />;
  if (at === 'price') return <OtherPrice v={v} needs={needs} onBack={() => setAt('no')} />;
  return (
    <>
      <div className="kglass kreq">
        <CreatorAvatar name={v.them.name} handle={v.them.handle} url={v.them.avatarUrl} size={72} />
        <h1 tabIndex={-1}>{v.them.name}</h1>
        <p className="mut">
          <a href={`https://x.com/${v.them.handle}`} target="_blank" rel="noopener noreferrer">
            @{v.them.handle}
          </a>
          {v.them.bio && ` · ${v.them.bio}`}
        </p>
        <div className="kreqn">
          {v.topic && <span className="ktag">{TOPIC_LABEL[v.topic]}</span>}
          <p>{v.note}</p>
        </div>
        <div className="kreqp">
          <span>15 minutes</span>
          <span className="ext">{money(v.price)}</span>
        </div>
      </div>
      <Err>{error}</Err>
      <button type="button" className="btn kwide" aria-busy={pending} onClick={() => (needs.link || needs.payout ? setAt('setup') : run(() => acceptCallAction(v.code, {})))}>
        Say yes
      </button>
      <button type="button" className="klink kcenter" onClick={() => setAt('no')}>
        Not for me
      </button>
      <p className="mut kfoot">{s.until && <>Open until <When iso={s.until} />.</>}</p>
    </>
  );
}

/** What the first yes needs: the booking link and where the money goes. The server says what is wrong with either. */
function SetUp({ needs, yes, send }: { needs: { link: boolean; payout: boolean }; yes: string; send: (a: Answer) => Promise<Sent> }) {
  const { run, pending, error, setError } = useAct();
  const link = useRef<HTMLInputElement>(null);
  const [sheet, setSheet] = useState<{ base: string } | 'wallet' | null>(null);
  // The address typed in the sheet outlives it, and closing it returns to the button that opened it.
  const typed = useRef('');
  const paste = useRef<HTMLButtonElement>(null);
  const [opening, setOpening] = useState(false);
  const read = () => (needs.link ? { link: (link.current?.value ?? '').trim() } : {});
  const ready = () => {
    if (!needs.link || read().link) return true;
    setError('Add your booking link first.');
    link.current?.focus();
    return false;
  };
  const base = async () => {
    if (!ready() || opening) return;
    setError(null);
    setOpening(true);
    try {
      const a = await baseAddress();
      if (a) setSheet({ base: a });
    } catch {
      setError("Couldn't reach Base. Try again, or paste a wallet address.");
    } finally {
      setOpening(false);
    }
  };
  return (
    <>
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (ready() && !needs.payout) run(() => send(read()));
      }}
    >
      {needs.link && (
        <>
          <label className="kfld">
            <span>Your booking link</span>
            <input ref={link} className="kin" type="url" inputMode="url" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={500} placeholder="calendly.com/you/15min" aria-describedby="klinkh" onChange={() => setError(null)} />
          </label>
          <p id="klinkh" className="mut khint">
            Calendly, Cal.com or Google, set to 15 minutes. Only someone who paid sees it.
          </p>
        </>
      )}
      <Err>{error}</Err>
      {needs.payout ? (
        <div role="group" aria-labelledby="kmoney" className="kwhere">
          <p id="kmoney">Where your money goes</p>
          <button type="button" className="btn kwide kbase" aria-busy={opening || pending} onClick={() => void base()}>
            <i aria-hidden="true" /> Use Base Account
          </button>
          <button ref={paste} type="button" className="btn ghost kwide" onClick={() => ready() && setSheet('wallet')}>
            Paste a wallet address
          </button>
        </div>
      ) : (
        <button type="submit" className="btn kwide" aria-busy={pending}>
          {yes}
        </button>
      )}
    </form>
    {/* Beside the form, never in it: the sheet has a form of its own. */}
      {sheet && (
        <PayoutSheet
          open
          from={sheet}
          typed={typed}
          confirmLabel={yes}
          note="USDC on Base, sent after the call."
          onClose={() => {
            setSheet(null);
            paste.current?.focus();
          }}
          onConfirm={async (payout, via) => {
            // One place for what went wrong: the form behind.
            setSheet(null);
            run(() => send({ ...read(), payout, via }));
            return undefined;
          }}
        />
      )}
    </>
  );
}

function SayNo({ v, onBack, onPrice }: { v: CallView; onBack: () => void; onPrice: () => void }) {
  const { run, pending, error } = useAct();
  const no = [
    ['Not what I take calls for', { reason: 'note', note: 'Not what I take calls for' }],
    ['Not a fit', { reason: 'not_a_fit' }],
    ['No time right now', { reason: 'no_time' }],
  ] as const;
  return (
    <Panel title={`What should we tell ${v.them.first}?`} onBack={onBack}>
      <div className="kglass kpick" aria-busy={pending}>
        {no.map(([label, input]) => (
          <button key={label} type="button" onClick={() => run(() => declineCallAction(v.code, input))}>
            {label}
            <CaretRight size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
      <Err>{error}</Err>
      <button type="button" className="klink kcenter" onClick={onPrice}>
        I&apos;d do it for a different price
      </button>
    </Panel>
  );
}

function OtherPrice({ v, needs, onBack }: { v: CallView; needs: CallBookingProps['needs']; onBack: () => void }) {
  const [price, setPrice] = useState('');
  const [setup, setSetup] = useState(false);
  const [note, setNote] = useState('');
  const { run, pending, error, setError } = useAct();
  const send = (a: Answer = {}) => counterCallAction(v.code, { ...a, price: Number(price), note });
  if (setup)
    return (
      <Panel title="Almost done" lead="You only do this once." onBack={() => setSetup(false)}>
        <SetUp needs={needs} yes={`Suggest ${money(Number(price) * 100)}`} send={send} />
      </Panel>
    );
  return (
    <Panel title="What would work for you?" lead={`${v.them.first} asked at ${money(v.price)}. You can suggest one other price, and you keep all of it.`} onBack={onBack}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!price) return setError('Add a price.');
          if (needs.link || needs.payout) return setSetup(true);
          run(() => send());
        }}
      >
        <label className="kown">
          <span aria-hidden="true">$</span>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            aria-label="Your price in dollars"
            value={price}
            onChange={(e) => {
              setPrice(priceDigits(e.target.value));
              setError(null);
            }}
          />
        </label>
        <label className="kfld kgap">
          <span>Add a line (optional)</span>
          <textarea className="kin karea" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <Err>{error}</Err>
        <button type="submit" className="btn kwide" aria-busy={pending}>
          Suggest it
        </button>
      </form>
    </Panel>
  );
}

function Suggested({ v, emails }: CallBookingProps) {
  const s = on(v, 'suggested');
  const { first } = v.them;
  const { run, pending, error } = useAct();
  const open = s.until && <>Open until <When iso={s.until} />.</>;
  if (v.side === 'creator')
    return (
      <>
        <Head v={v} title={`You suggested ${money(s.price)}`} line={`${first} asked at ${money(v.price)}`} />
        {emails === 'on' ? (
          <div className="kglass">
            <p>We&apos;ll email you when {first} answers.</p>
          </div>
        ) : (
          <EmailAsk state={emails} what={`when ${first} answers`} />
        )}
        <p className="mut kfoot">{open}</p>
      </>
    );
  return (
    <>
      <Head v={v} title={`${first} suggests ${money(s.price)}`} line={`You asked at ${money(v.price)}`} />
      {s.note && <Quote who={first}>{s.note}</Quote>}
      <div className="kglass klines">
        <div className="cbrowi">
          <span>15 minutes with {first}</span>
          <span>{money(s.price)}</span>
        </div>
        <div className="cbrowi">
          <span>EarnKit fee</span>
          <span>{money(s.fee!)}</span>
        </div>
        <div className="cbrowi fptot">
          <span>You would pay</span>
          <span>{money(s.total!)}</span>
        </div>
      </div>
      <Err>{error}</Err>
      <button type="button" className="btn kwide" aria-busy={pending} onClick={() => run(() => takeCallPriceAction(v.code))}>
        Accept and pay
      </button>
      <button type="button" className="btn ghost kwide" onClick={() => run(() => refuseCallPriceAction(v.code))}>
        No thanks
      </button>
      <p className="mut kfoot">One suggestion each time, so there&apos;s no haggling. {open}</p>
    </>
  );
}

function Pay({ v, pay }: CallBookingProps) {
  const s = on(v, 'pay');
  const { first } = v.them;
  const [back, setBack] = useState(false);
  const promise = payPromise(first, pay?.quote.totalCents ?? v.total!);
  if (back) return <Sure title="Take your request back?" lead={`We'll tell ${first} it's no longer open. You haven't paid anything.`} yes="Take it back" back="Keep it" onBack={() => setBack(false)} act={() => withdrawCallAction(v.code)} />;
  return (
    <>
      <Head v={v} title={s.taken ? `Your call with ${first}` : `${first} said yes`} line="Pay, then pick a time" />
      {pay && <PayOnBase code={v.code} chainId={pay.chainId} quote={pay.quote} call={first} />}
      <p className="mut kfoot">{promise.main}</p>
      <p className="mut kfoot ksm">{promise.small}</p>
      <p className="mut kfoot">{s.until && <>Open until <When iso={s.until} />.</>}</p>
      <button type="button" className="klink kcenter" onClick={() => setBack(true)}>
        Take my request back
      </button>
    </>
  );
}

function SaidYes({ v, emails }: CallBookingProps) {
  const s = on(v, 'said_yes');
  const { first } = v.them;
  return (
    <>
      <Big tick title={s.taken ? `${first} said yes to ${money(v.price)}` : 'You said yes'}>
        {first} pays, then picks a time from your calendar.
      </Big>
      <EmailAsk state={emails} what={`when ${first} pays`} />
      <Link href="/bookings" className="btn ghost kwide">
        Done
      </Link>
      <p className="mut kfoot">{s.until && <>{first} can pay until <When iso={s.until} />.</>}</p>
    </>
  );
}

// ---- the time ----

/** The day and time in the reader's own zone, with the zone named. */
function WhenCard({ iso, children }: { iso: string; children?: ReactNode }) {
  const m = useMoment(iso);
  return (
    <div className="kglass kwhen">
      <time dateTime={iso}>
        <span className="kday">{m.day}</span>
        <span className="mut">
          {m.time}, 15 minutes
          <br />
          {m.zone}
        </span>
      </time>
      {children}
    </div>
  );
}

function AddToCalendar({ v }: { v: CallView }) {
  const save = () => {
    const file = calendarFile({ code: v.code, at: v.at!, title: `Call with ${v.them.name}`, url: `${window.location.origin}/b/${v.code}` });
    const url = URL.createObjectURL(new Blob([file], { type: 'text/calendar' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'call.ics';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <button type="button" className="btn ghost kwide" onClick={save}>
      Add to calendar
    </button>
  );
}

const Calendar = ({ url, first, handle, ghost, ask = 'for a time' }: { url: string | null; first: string; handle: string; ghost?: boolean; ask?: string }) =>
  url ? (
    <a className={`btn kwide ${ghost ? 'ghost' : ''}`} href={url} target="_blank" rel="noopener noreferrer">
      Open {first}&apos;s calendar <ArrowUpRight size={16} aria-hidden="true" />
    </a>
  ) : (
    <a className={`btn kwide ${ghost ? 'ghost' : ''}`} href={`https://x.com/${handle}`} target="_blank" rel="noopener noreferrer">
      Message {first} on X {ask} <ArrowUpRight size={16} aria-hidden="true" />
    </a>
  );

/** One box for the day and time, in the reader's zone, which is named under it. */
function TimeForm({ v, label, yes, main }: { v: CallView; label: string; yes: string; main?: boolean }) {
  const ready = useReady();
  const { run, pending, error, setError } = useAct();
  const box = useRef<HTMLInputElement>(null);
  const t = v.can.time!;
  // The name of the zone changes with the clocks, so it is the one of the day they chose.
  const [chosen, setChosen] = useState<string | null>(null);
  const zone = useMoment(chosen ?? v.at ?? t.min).zone;
  const [close, setClose] = useState(false);
  const isClose = (at: string | null) => t.close !== null && at !== null && new Date(at).getTime() > Date.now() && new Date(at).getTime() - Date.now() < t.close;
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const at = boxTime(box.current?.value ?? '');
        if (!at) {
          setError('Pick a day and a time.');
          return box.current?.focus();
        }
        // Never saved before they have seen what a time this near means (a page left open, or typed early).
        if (isClose(at) && !close) return setClose(true);
        run(() => setCallTimeAction(v.code, at));
      }}
    >
      <label className="kfld">
        <span>{label}</span>
        <input
          ref={box}
          className="kin"
          type="datetime-local"
          aria-describedby="kzone"
          // The picker's limits are in this device's zone, so only once it is known. The server checks either way.
          min={ready ? boxValue(new Date(t.min), true) : undefined}
          max={ready ? boxValue(new Date(t.max)) : undefined}
          onChange={(e) => {
            const at = boxTime(e.target.value);
            setChosen(at);
            setClose(isClose(at));
            setError(null);
          }}
        />
      </label>
      <p id="kzone" className="mut khint">
        {ready ? zone : 'Your own time'}
        {t.notice && '. At least 24 hours from now'}
      </p>
      <p className="kclose" role="status">
        {close && closeTime(v.them.first)}
      </p>
      <Err>{error}</Err>
      <button type="submit" className={`btn kwide ${main ? '' : 'ghost'}`} {...wait(ready)} aria-busy={pending}>
        {yes}
      </button>
    </form>
  );
}

/** "Call it off?" with what happens to the money, before the tap that does it. */
function CallItOff({ v, onBack }: { v: CallView; onBack: () => void }) {
  const { first } = v.them;
  const o = v.can.off;
  if (!o) return <Panel title="This call can't be called off now" onBack={onBack}>{null}</Panel>;
  if ('refused' in o)
    return (
      <Panel title="This call is close" lead={o.refused} onBack={onBack}>
        <a className="btn ghost kwide" href={`https://x.com/${v.them.handle}`} target="_blank" rel="noopener noreferrer">
          Message {first} on X <ArrowUpRight size={16} aria-hidden="true" />
        </a>
      </Panel>
    );
  const lead =
    v.side === 'creator' ? (
      <>{first} gets all the money back right away, and you aren&apos;t paid for this one.</>
    ) : (
      <>
        All {money(v.total!)} comes back to you {o.refunds === 'day' ? 'in 24 hours' : <>after <When iso={o.refunds} /></>}, unless {first} tells us you already had the call.
        {v.at && ` Please cancel it on ${first}'s calendar too.`}
      </>
    );
  return <Sure title="Call it off?" lead={lead} yes="Call it off" back="Keep the call" onBack={onBack} act={() => callOffAction(v.code, o.refunds)} />;
}

const AlreadyHad = ({ v, onBack }: { v: CallView; onBack: () => void }) => (
  <Tell
    first={v.them.first}
    title="You already had the call?"
    lead={`We'll ask ${v.them.first}. With a yes, your ${money(v.price)} is on its way. If not, EarnKit looks at it and decides.`}
    label="Anything we should know? (optional)"
    yes="Yes, we had it"
    onBack={onBack}
    act={(note) => hadCallAction(v.code, note)}
  />
);

function PickTime(p: CallBookingProps) {
  const { v, calendar } = p;
  const s = on(v, 'pick');
  const { first } = v.them;
  const [off, setOff] = useState(false);
  if (off) return <CallItOff v={v} onBack={() => setOff(false)} />;
  return (
    <>
      <Big title="Pick a time">
        {calendar ? `Book a time on ${first}'s calendar, then tell us when it is.` : `Agree a time with ${first}, then tell us when it is.`}
      </Big>
      <Calendar url={calendar} first={first} handle={v.them.handle} />
      <div className="kglass ktimef">
        <TimeForm v={v} label="When is your call?" yes="Save the time" />
      </div>
      <p className="mut kfoot">
        {s.until && (
          <>
            <Says line={noTime('founder', first, v.total, s.until)} />
          </>
        )}
      </p>
      {v.can.off && (
        <button type="button" className="klink kcenter" onClick={() => setOff(true)}>
          Call it off
        </button>
      )}
      <Reach p={p} />
    </>
  );
}

function WaitForTime(p: CallBookingProps) {
  const { v } = p;
  const s = on(v, 'pick');
  const { first } = v.them;
  const [at, setAt] = useState<'card' | 'time' | 'off' | 'had'>('card');
  const card = () => setAt('card');
  if (at === 'off') return <CallItOff v={v} onBack={card} />;
  if (at === 'had') return <AlreadyHad v={v} onBack={card} />;
  if (at === 'time')
    return (
      <Panel title="Enter the time" lead={`We'll ask ${first} if it works.`} onBack={card}>
        <TimeForm v={v} label="When is your call?" yes="Save the time" main />
      </Panel>
    );
  return (
    <>
      <Head v={v} title={`${first} paid`} line={`Your ${money(v.price)} is locked until after the call.`} />
      <div className="kglass">
        <p>{first} picks a time from your calendar. We&apos;ll tell you when it&apos;s set.</p>
      </div>
      {v.can.time && !v.can.time.refused && (
        <button type="button" className="btn ghost kwide" onClick={() => setAt('time')}>
          Enter the time myself
        </button>
      )}
      <p className="mut kfoot">{s.until && <Says line={noTime('creator', first, null, s.until)} />}</p>
      <Quiet v={v} go={setAt} />
      <Reach p={p} />
    </>
  );
}

/** The person's two quiet ways out of a paid call. */
const Quiet = ({ v, go }: { v: CallView; go: (to: 'off' | 'had') => void }) => (
  <div className="kquiet">
    {v.can.had && (
      <button type="button" className="klink" onClick={() => go('had')}>
        We already had the call
      </button>
    )}
    {v.can.off && (
      <button type="button" className="klink" onClick={() => go('off')}>
        Call it off
      </button>
    )}
  </div>
);

function MoveIt({ v, calendar, onBack }: { v: CallView; calendar: string | null; onBack: () => void }) {
  const t = v.can.time!;
  const { first } = v.them;
  const founder = v.side === 'founder';
  const title = t.fix ? 'Fix the time' : 'Move the call';
  if (t.refused)
    return (
      <Panel title={title} lead={t.refused} onBack={onBack}>
        <a className="btn ghost kwide" href={`https://x.com/${v.them.handle}`} target="_blank" rel="noopener noreferrer">
          Message {first} on X <ArrowUpRight size={16} aria-hidden="true" />
        </a>
      </Panel>
    );
  const lead = t.fix ? 'You can correct it once, soon after you enter it.' : founder ? `Move it on ${first}'s calendar first, then enter the new time.` : `Change it on your calendar too. We'll ask ${first} if the new time works.`;
  return (
    <Panel title={title} lead={lead} onBack={onBack}>
      {founder && !t.fix && calendar && (
        <div className="kgapb">
          <Calendar url={calendar} first={first} handle={v.them.handle} ghost />
        </div>
      )}
      <TimeForm v={v} label="The new time" yes="Save the time" main />
      {!t.fix && t.left <= 2 && <p className="mut kfoot">{t.left === 1 ? 'You can move it once more.' : `You can move it ${t.left} more times.`}</p>}
    </Panel>
  );
}

function Booked(p: CallBookingProps) {
  const { v, calendar } = p;
  const { first, name } = v.them;
  const founder = v.side === 'founder';
  const [at, setAt] = useState<'card' | 'move' | 'off' | 'had'>('card');
  const { run, pending, error } = useAct();
  const card = () => setAt('card');
  if (at === 'move') return <MoveIt v={v} calendar={calendar} onBack={card} />;
  if (at === 'off') return <CallItOff v={v} onBack={card} />;
  if (at === 'had') return <AlreadyHad v={v} onBack={card} />;
  const move = (
    <button type="button" className={v.can.agree ? 'btn ghost kwide' : 'klink'} onClick={() => setAt('move')}>
      {v.can.agree ? 'Pick another time' : v.can.time?.fix ? 'Fix the time' : 'I need to move it'}
    </button>
  );
  if (v.can.agree)
    return (
      <>
        <Head v={v} title={`${first} suggests a time`} line="Does it work for you?" />
        <WhenCard iso={v.at!} />
        <p className="mut kfoot">{notAgreed('founder', first)}</p>
        <Err>{error}</Err>
        <button type="button" className="btn kwide" aria-busy={pending} onClick={() => run(() => agreeCallTimeAction(v.code, v.at!))}>
          That works
        </button>
        {move}
        <div className="kquiet">
          <button type="button" className="klink" onClick={() => setAt('off')}>
            Call it off
          </button>
        </div>
        <Reach p={p} />
      </>
    );
  // Only a time the founder picked can be on the person's calendar already.
  const join = !calendar
    ? `Ask ${first} for the link to join.`
    : v.picked === 'founder'
      ? `If you booked it on ${first}'s calendar, the link to join is in your invite.`
      : `Book this time on ${first}'s calendar too, so you get the link to join.`;
  return (
    <>
      <Head
        v={v}
        title={founder ? `You're booked with ${first}` : `Booked with ${name}`}
        line={founder ? join : `${first} paid. Your ${money(v.price)} is locked until after the call.`}
      />
      <WhenCard iso={v.at!}>
        <AddToCalendar v={v} />
      </WhenCard>
      {founder && <Calendar url={calendar} first={first} handle={v.them.handle} ghost ask="for the link" />}
      {!founder && !v.agreed && <p className="mut kfoot">{notAgreed('creator', first)}</p>}
      <div className="kquiet">
        {move}
        {founder ? (
          <button type="button" className="klink" onClick={() => setAt('off')}>
            Call it off
          </button>
        ) : null}
      </div>
      {!founder && <Quiet v={v} go={setAt} />}
      <Reach p={p} />
    </>
  );
}

// ---- how it went ----

function After(p: CallBookingProps) {
  const { v } = p;
  const s = on(v, 'after');
  const { first } = v.them;
  const founder = v.side === 'founder';
  const [at, setAt] = useState<'card' | 'no_show' | 'other'>('card');
  const { run, pending, error } = useAct();
  const card = () => setAt('card');
  if (at === 'no_show')
    return (
      <Tell first={first} title={`${first} didn't show up?`} lead={`We'll ask ${first} what happened.`} label="Anything we should know? (optional)" yes="Tell EarnKit" onBack={card} act={(note) => reportCallAction(v.code, { what: 'no_show', note })} />
    );
  if (at === 'other')
    return (
      <Tell first={first} title="What went wrong?" lead="EarnKit reads it and decides what happens to the money." label="In your own words" yes="Tell EarnKit" required onBack={card} act={(note) => reportCallAction(v.code, { what: 'other', note })} />
    );
  return (
    <>
      <Head v={v} title={s.over ? `How was the call with ${first}?` : `It's time for your call with ${first}`} line={v.at && <When iso={v.at} />} />
      {s.saidFine ? (
        <div className="kglass">
          <p role="status">Thank you. Good to hear it went fine.</p>
        </div>
      ) : (
        v.can.fine && (
          <button type="button" className="btn kwide kfirst" aria-busy={pending} onClick={() => run(() => callWentFineAction(v.code))}>
            It went fine
          </button>
        )
      )}
      {v.can.report && (
        <>
          <button type="button" className="btn ghost kwide" onClick={() => setAt('no_show')}>
            {first} didn&apos;t show up
          </button>
          <button type="button" className="btn ghost kwide" onClick={() => setAt('other')}>
            Something went wrong
          </button>
        </>
      )}
      <Err>{error}</Err>
      {s.pays && (
        <p className="mut kfoot">
          <Says line={afterLine(v.side, first, v.agreed, s.pays)} />
        </p>
      )}
      <Reach p={p} />
    </>
  );
}

function Off(p: CallBookingProps) {
  const { v } = p;
  const s = on(v, 'off');
  const { first } = v.them;
  const [at, setAt] = useState<'card' | 'had' | 'back'>('card');
  if (at === 'had') return <AlreadyHad v={v} onBack={() => setAt('card')} />;
  if (at === 'back') return <Sure title="Send it back now?" lead={`${first} gets all the money back right away, and you aren't paid for this one.`} yes="Send it back" back="Not now" onBack={() => setAt('card')} act={() => callOffAction(v.code, 'now')} />;
  if (v.side === 'founder')
    return (
      <>
        <Big title="Your call is off">
          Please don&apos;t join. <Says line={offLine('founder', first, v.total, s.refunds)} />
        </Big>
        <SomeoneElse ghost />
        <Reach p={p} />
      </>
    );
  return (
    <>
      <Big title={`${first} called it off`}>
        Please don&apos;t join. <Says line={offLine('creator', first, null, s.refunds)} />
      </Big>
      {v.can.had && (
        <button type="button" className="btn ghost kwide" onClick={() => setAt('had')}>
          We already had the call
        </button>
      )}
      {v.can.off && 'refunds' in v.can.off && (
        <button type="button" className="klink kcenter" onClick={() => setAt('back')}>
          Send the money back now
        </button>
      )}
      <Reach p={p} />
    </>
  );
}

/** "It went fine" stays open to the founder until something is decided: people do sort things out. */
function FineAfterAll({ v }: { v: CallView }) {
  const [sure, setSure] = useState(false);
  const { run, pending, error } = useAct();
  if (v.side !== 'founder' || !v.can.fine) return null;
  if (!sure)
    return (
      <button type="button" className="klink kcenter" onClick={() => setSure(true)}>
        It went fine after all
      </button>
    );
  return (
    <div className="kglass kgap">
      <p>This pays {v.them.first} now.</p>
      <Err>{error}</Err>
      <button type="button" className="btn kwide" aria-busy={pending} onClick={() => run(() => callWentFineAction(v.code))}>
        Yes, it went fine
      </button>
    </div>
  );
}

/** They told us something; the other side has time to answer. */
function Waiting(p: CallBookingProps) {
  const { v } = p;
  const s = on(v, 'waiting');
  const { first } = v.them;
  return (
    <>
      <Big title={s.about === 'had_call' ? `We asked ${first}` : 'Sorry about that'}>
        <Says line={waitingLine(s, v.side, first, v)} />
      </Big>
      <FineAfterAll v={v} />
      <Reach p={p} />
    </>
  );
}

function AnswerIt(p: CallBookingProps) {
  const { v } = p;
  const s = on(v, 'answer');
  const { first } = v.them;
  const [tell, setTell] = useState(false);
  const { run, pending, error } = useAct();
  const had = s.about === 'had_call';
  if (tell)
    return (
      <Tell
        first={first}
        title={had ? "You didn't have the call?" : 'What happened?'}
        lead="EarnKit looks at what both of you say and decides."
        label="In your own words (optional)"
        yes="Send"
        onBack={() => setTell(false)}
        act={(note) => answerCallReportAction(v.code, { answer: 'disagree', note })}
      />
    );
  return (
    <>
      <Head v={v} title={had ? `${first} says you already had the call` : `${first} says the call didn't happen`} line={had ? 'Is that right?' : "They told us you weren't there. What happened?"} />
      {s.note && <Quote who={first}>{s.note}</Quote>}
      <Err>{error}</Err>
      <button type="button" className="btn kwide" onClick={() => setTell(true)}>
        {had ? "No, we didn't" : "That's not what happened"}
      </button>
      <button type="button" className="btn ghost kwide" aria-busy={pending} onClick={() => run(() => answerCallReportAction(v.code, { answer: 'agree' }))}>
        {had ? 'Yes, we had it' : "That's right"}
      </button>
      <p className="mut kfoot">
        <Says line={answerLine(s, v.side, first)} />
      </p>
      {!had && <FineAfterAll v={v} />}
      <Reach p={p} />
    </>
  );
}

function Review(p: CallBookingProps) {
  const { v } = p;
  const s = on(v, 'review');
  const { first } = v.them;
  const { run, pending, error, setError } = useAct();
  const ready = useReady();
  const note = useRef<HTMLTextAreaElement>(null);
  return (
    <>
      <Big title="EarnKit is looking at this">
        {s.why}
        {s.until && (
          <>
            {' '}
            <Says line={reviewLine(v.side, first, v.total, s.until)} />
          </>
        )}
      </Big>
      {s.said && <Quote who={first}>{s.said}</Quote>}
      {s.mine && <Quote who="You added">{s.mine}</Quote>}
      {v.can.note && (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            run(() => addCallNoteAction(v.code, note.current?.value ?? ''));
          }}
        >
          <label className="kfld">
            <span>Anything to add?</span>
            <textarea ref={note} className="kin karea" rows={4} maxLength={500} aria-describedby="konly" onChange={() => setError(null)} />
          </label>
          <p id="konly" className="mut khint">
            One note, only EarnKit reads it.
          </p>
          <Err>{error}</Err>
          <button type="submit" className="btn kwide" {...wait(ready)} aria-busy={pending}>
            Send
          </button>
        </form>
      )}
      <FineAfterAll v={v} />
      <Reach p={p} />
    </>
  );
}

// ---- the end ----

function Moving({ v }: CallBookingProps) {
  const s = on(v, 'moving');
  const { first } = v.them;
  const founder = v.side === 'founder';
  const title =
    s.to === 'back' ? (founder ? `Your ${money(v.total!)} is on its way back` : `The money is on its way back to ${first}`) : founder ? `${first}'s money is on its way` : `Your ${money(v.price)} is on its way`;
  return (
    <>
      <Big title={title}>{s.why}</Big>
      <AutoRefresh />
    </>
  );
}

function Ended({ v, others, paid, newCalls }: CallBookingProps) {
  const s = on(v, 'ended');
  const { first, handle } = v.them;
  const founder = v.side === 'founder';
  const again = newCalls && (
    <Link href={askPath(handle)} className="btn ghost kwide">
      Ask {first} again
    </Link>
  );
  const nothing = (title: string, line: ReactNode, text = "You haven't paid anything.") => (
    <>
      <Head v={v} title={title} line={line} />
      <div className="kglass">
        <p>{text}</p>
      </div>
      <SomeoneElse />
    </>
  );
  const toBookings = (title: string, line?: ReactNode) => (
    <>
      <Head v={v} title={title} line={line} />
      <Link href="/bookings" className="btn ghost kwide">
        See your bookings
      </Link>
    </>
  );
  const sent = <>Sent <Day iso={v.sent} /></>;

  const decided = decidedLine(s, v.side, first, v);
  if (s.how === 'paid')
    return founder ? (
      <>
        {decided ? <Big title={`${first} has been paid`}>{decided}</Big> : <Big title="That's it">Talk again any time. You don&apos;t need us for that.</Big>}
        {others.length > 0 && <People list={others} />}
        <SomeoneElse ghost />
      </>
    ) : (
      <>
        <Big tick title={`${money(v.price)} is yours`}>
          {decided && `${decided} `}
          {paid?.via === 'base' ? "It's in your Base Account" : "It's in your wallet"}
          {paid?.to && ` (${paid.to})`}, as USDC on Base.
        </Big>
        <Link href="/home" className="btn ghost kwide">
          See my page
        </Link>
        {paid?.tx && (
          <a className="klink kcenter" href={paid.tx} target="_blank" rel="noopener noreferrer">
            See the payment on Basescan
          </a>
        )}
      </>
    );
  if (s.how === 'back')
    return founder ? (
      <>
        <Big title={`All ${money(v.total!)} is back with you`}>{s.why}</Big>
        <SomeoneElse />
      </>
    ) : (
      toBookings(`${first} got the money back`, s.why)
    );
  if (founder) {
    switch (s.how) {
      case 'declined':
        return (
          <>
            <Head v={v} title={`${first} can't take this one`} line={s.why} />
            {others.length > 0 ? (
              <>
                <p className="kinline">You haven&apos;t paid anything. {v.topic ? ALSO_TAKE[v.topic] : 'These people take calls:'}</p>
                <People list={others} />
                <SomeoneElse ghost />
              </>
            ) : (
              <>
                <div className="kglass">
                  <p>You haven&apos;t paid anything.</p>
                </div>
                <SomeoneElse />
              </>
            )}
          </>
        );
      case 'expired':
        return nothing(`${first} didn't answer in time`, sent, "Your request has ended and you haven't paid anything.");
      case 'unpaid':
      case 'price_unanswered':
        return (
          <>
            {nothing(s.how === 'unpaid' ? 'The time to pay ran out' : `The time to answer ${first} ran out`, sent, `You haven't paid anything.${newCalls ? " You're welcome to ask again." : ''}`)}
            {again}
          </>
        );
      case 'price_refused':
        return nothing(`You passed on ${first}'s price`, sent);
      case 'withdrawn':
        return nothing('You took your request back', sent);
    }
  }
  const none = `${first} hasn't paid anything.`;
  switch (s.how) {
    case 'declined':
      return toBookings('You passed on this one', `We told ${first}: ${s.why}`);
    case 'expired':
      return toBookings('This request has ended', `It was open for 3 days. ${none}`);
    case 'unpaid':
      return toBookings("This call isn't going ahead", "It wasn't paid for in time.");
    case 'price_unanswered':
      return toBookings("This call isn't going ahead", `${first} didn't answer your price in time.`);
    case 'price_refused':
      return toBookings(`${first} passed on your price`, none);
    case 'withdrawn':
      return toBookings(`${first} took the request back`, none);
  }
}

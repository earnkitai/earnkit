'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PencilSimple } from '@phosphor-icons/react';
import { lockAction, prepareLockAction, requestAction } from '../b/[code]/actions';
import type { Prefill } from '../../lib/booking/request';
import { TARGET, type Format } from '../../lib/formats';
import { NEED_EMAIL } from '../../lib/need-email';
import { useReady } from './use-ready';
import { getSigner, typedDataJson, type Provider } from './base-signer';

const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const MAX_BRIEF = 1000;

/**
 * The request form inside the sheet: the post to quote (a quote post only), brief, offer, date, must-haves, and the money line. Nothing is charged:
 * "You pay ... only if they say yes". Send request posts to requestAction (which checks it all again) and then
 * opens /b/<code>.
 *
 * Lock it on yes (v7.3, `lockable`: a live creator with a saved wallet): with the tick, the request is sent, then
 * the lock is prepared and signed in Base Account (the same signer as Pay on Base) and kept by lockAction. Nothing
 * moves until the yes. A cancelled or refused sign still opens the request, with "Not locked. You pay after the yes."
 */
export function RequestForm({
  handle,
  format,
  price,
  firstFree,
  lockable = false,
  email: savedEmail,
  founderHandle,
  defaultDate,
  minDate,
  maxDate,
  prefill = null,
}: {
  handle: string;
  format: Format;
  /** The creator's price for this format, in dollars: the offer starts here. null: the founder writes their own offer (v7.3). */
  price: number | null;
  /** Their first booking: no fee (the server decides again at pay time). */
  firstFree: boolean;
  /** Lock it on yes: show the tick (the server decides again). */
  lockable?: boolean;
  email: string | null;
  founderHandle: string;
  defaultDate: string;
  minDate: string;
  maxDate: string;
  /** Request again: the old brief, must-haves and target post. */
  prefill?: Prefill | null;
}) {
  const router = useRouter();
  const [brief, setBrief] = useState(prefill?.brief ?? '');
  const [targetUrl, setTargetUrl] = useState(prefill?.targetUrl ?? '');
  const [offer, setOffer] = useState(price === null ? '' : String(price));
  const [date, setDate] = useState(defaultDate);
  const [withLink, setWithLink] = useState(!!prefill?.link);
  const [link, setLink] = useState(prefill?.link ?? '');
  const [withTag, setWithTag] = useState(!!prefill?.tag);
  const [tag, setTag] = useState(prefill?.tag ?? founderHandle);
  const [email, setEmail] = useState(savedEmail ?? '');
  const [lock, setLock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const sending = useRef(false);
  const provider = useRef<Provider | null>(null);
  const briefRef = useRef<HTMLTextAreaElement>(null);
  const targetRef = useRef<HTMLInputElement>(null);
  const ready = useReady();
  const form = useRef<HTMLFormElement>(null);
  // What was typed or ticked before the page was interactive is still in the boxes: take it, once. A box that says what
  // the page put there changes nothing.
  useLayoutEffect(() => {
    const box = (f: string) => form.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-f="${f}"]`);
    const text: [string, string, (v: string) => void][] = [
      ['target', targetUrl, setTargetUrl], ['brief', brief, setBrief], ['offer', offer, setOffer], ['date', date, setDate],
      ['link', link, setLink], ['tag', tag.replace(/^@/, ''), setTag], ['email', email, setEmail],
    ];
    for (const [f, was, take] of text) {
      const el = box(f);
      const typed = f === 'tag' ? el?.value.replace(/^@/, '') : el?.value;
      if (typed !== undefined && typed !== was) take(typed);
    }
    for (const [f, was, take] of [['withLink', withLink, setWithLink], ['withTag', withTag, setWithTag], ['lock', lock, setLock]] as const) {
      const el = box(f) as HTMLInputElement | null | undefined;
      if (el && el.checked !== was) take(el.checked);
    }
  }, []);
  /** A quote post is for one of the founder's posts: the field above the brief (null for other formats). */
  const target = TARGET[format] ?? null;

  const dollars = Number(offer);
  const okOffer = offer.trim() !== '' && Number.isFinite(dollars) && dollars > 0;
  const fee = firstFree || !okOffer ? 0 : Math.round(dollars * 10) / 100;
  const total = okOffer ? Math.round((dollars + fee) * 100) / 100 : 0;

  const send = async () => {
    if (busy || sending.current) return;
    setError(null);
    if (target && !targetUrl.trim()) {
      setError(target.missing);
      targetRef.current?.focus();
      return;
    }
    if (!brief.trim()) {
      setError('Add a brief.');
      briefRef.current?.focus();
      return;
    }
    if (!email.trim()) {
      setError(NEED_EMAIL);
      form.current?.querySelector<HTMLInputElement>('[data-f="email"]')?.focus();
      return;
    }
    sending.current = true;
    setBusy('Sending');
    try {
      const r = await requestAction({
        handle,
        format,
        targetUrl: target ? targetUrl.trim() : undefined,
        brief,
        offerCents: Math.round(dollars * 100),
        preferredAt: date,
        mustLink: withLink ? link.trim() : undefined,
        mustTag: withTag ? tag.trim() : undefined,
        email: email.trim() || undefined,
      });
      if ('error' in r) {
        setError(r.error);
        return;
      }
      // The request is sent whatever the lock does: the page says when it is not locked.
      const locked = lock && lockable ? await signLock(r.code) : true;
      router.push(locked ? `/b/${r.code}` : `/b/${r.code}?lock=no`);
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      sending.current = false;
      setBusy(null);
    }
  };

  /** Prepare, sign in Base Account, keep. False on anything that leaves it unlocked (cancel, refusal, a new total). */
  const signLock = async (code: string): Promise<boolean> => {
    try {
      setBusy('Confirm in Base');
      const p = await prepareLockAction(code);
      // Money first: never open the wallet for a total other than the one on the sheet.
      if ('error' in p || p.totalCents !== Math.round(total * 100)) return false;
      const signer = await getSigner(p.chainId, provider);
      if (!signer) return false;
      const signature = await signer.sign(typedDataJson(p.typedData, signer.address));
      setBusy('Locking');
      const k = await lockAction(code, signer.address, signature);
      return !('error' in k);
    } catch {
      return false;
    }
  };

  return (
    <form
      ref={form}
      className="bkform"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {target && (
        <label className="bkfield">
          <span className="fnt bklab">{target.label}</span>
          <input
            ref={targetRef}
            data-f="target"
            type="url"
            inputMode="url"
            className="bkin"
            placeholder="https://x.com/you/status/..."
            maxLength={500}
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
          />
        </label>
      )}
      <label className="brief bkbrief">
        <span className="fnt bklab bkbl">
          <span>Brief</span>
          <PencilSimple size={14} aria-hidden="true" />
        </span>
        <textarea
          ref={briefRef}
          data-f="brief"
          className="bkta"
          rows={3}
          maxLength={MAX_BRIEF}
          placeholder="What should they show?"
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
        />
      </label>
      <div className="bkrow">
        <label className="bkfield">
          <span className="fnt bklab">{price === null ? 'Your offer' : 'Offer ($)'}</span>
          <input
            data-f="offer"
            type="number"
            inputMode="decimal"
            className="bkin"
            min={1}
            step="0.01"
            aria-label={price === null ? 'Your offer' : 'Offer'}
            placeholder={price === null ? '$' : undefined}
            value={offer}
            onChange={(e) => setOffer(e.target.value)}
          />
        </label>
        <label className="bkfield">
          <span className="fnt bklab">Date</span>
          <input data-f="date" type="date" className="bkin" aria-label="Date" min={minDate} max={maxDate} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      <fieldset className="bkmust">
        <legend className="fnt bklab">Must-haves</legend>
        <label className="bktick">
          <input data-f="withLink" type="checkbox" checked={withLink} onChange={(e) => setWithLink(e.target.checked)} />
          <span>Includes my link</span>
        </label>
        {withLink && (
          <input
            data-f="link"
            type="url"
            inputMode="url"
            className="bkin"
            placeholder="https://"
            aria-label="Your link"
            maxLength={500}
            value={link}
            onChange={(e) => setLink(e.target.value)}
          />
        )}
        <label className="bktick">
          <input data-f="withTag" type="checkbox" checked={withTag} onChange={(e) => setWithTag(e.target.checked)} />
          <span>Tags @handle</span>
        </label>
        {withTag && (
          <input
            data-f="tag"
            type="text"
            className="bkin"
            placeholder="@handle"
            aria-label="Handle to tag"
            maxLength={16}
            autoCapitalize="none"
            value={tag.startsWith('@') || !tag ? tag : `@${tag}`}
            onChange={(e) => setTag(e.target.value.replace(/^@/, ''))}
          />
        )}
        <label className="bktick">
          <input type="checkbox" checked disabled readOnly />
          <span>Stays up</span>
        </label>
      </fieldset>
      <label className="bkfield">
        <span className="fnt bklab">Your email</span>
        <input
          data-f="email"
          type="email"
          className="bkin"
          placeholder="For their answer"
          autoComplete="email"
          maxLength={254}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <p className="bkmoney">
        {okOffer ? (
          firstFree ? (
            <>
              You pay <b>{money(total)}</b> only if @{handle} says yes. <span className="mut">First booking, no fee.</span>
            </>
          ) : (
            <>
              You pay <b>{money(total)}</b> only if @{handle} says yes. <span className="mut">{money(dollars)} + {money(fee)} fee.</span>
            </>
          )
        ) : (
          <span className="mut">You pay only if @{handle} says yes.</span>
        )}
      </p>
      {lockable && (
        <label className="bktick bklock">
          <input data-f="lock" type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} />
          <span>Lock it the moment they say yes. No money moves until then.</span>
        </label>
      )}
      {error && (
        <p className="bkerr" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn bkpay" disabled={!!busy || !ready} aria-busy={!!busy}>
        {busy ?? 'Send request'}
      </button>
    </form>
  );
}

'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PencilSimple } from '@phosphor-icons/react';
import { requestAction } from '../b/[code]/actions';

const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const MAX_BRIEF = 1000;

/**
 * The request form inside the sheet: brief, offer, date, must-haves, and the money line. Nothing is charged:
 * "You pay ... only if they say yes". Send request posts to requestAction (which checks it all again) and then
 * opens /b/<code>.
 */
export function RequestForm({
  handle,
  format,
  price,
  firstFree,
  email: savedEmail,
  founderHandle,
  defaultDate,
  minDate,
  maxDate,
  prefill = null,
}: {
  handle: string;
  format: string;
  /** The creator's price for this format, in dollars: the offer starts here. null: the founder writes their own offer (v7.3). */
  price: number | null;
  /** Their first booking: no fee (the server decides again at pay time). */
  firstFree: boolean;
  email: string | null;
  founderHandle: string;
  defaultDate: string;
  minDate: string;
  maxDate: string;
  /** Request again: the old brief and must-haves. */
  prefill?: { brief: string; link: string | null; tag: string | null } | null;
}) {
  const router = useRouter();
  const [brief, setBrief] = useState(prefill?.brief ?? '');
  const [offer, setOffer] = useState(price === null ? '' : String(price));
  const [date, setDate] = useState(defaultDate);
  const [withLink, setWithLink] = useState(!!prefill?.link);
  const [link, setLink] = useState(prefill?.link ?? '');
  const [withTag, setWithTag] = useState(!!prefill?.tag);
  const [tag, setTag] = useState(prefill?.tag ?? founderHandle);
  const [email, setEmail] = useState(savedEmail ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const briefRef = useRef<HTMLTextAreaElement>(null);

  const dollars = Number(offer);
  const okOffer = offer.trim() !== '' && Number.isFinite(dollars) && dollars > 0;
  const fee = firstFree || !okOffer ? 0 : Math.round(dollars * 10) / 100;
  const total = okOffer ? Math.round((dollars + fee) * 100) / 100 : 0;

  const send = async () => {
    if (busy || sending.current) return;
    setError(null);
    if (!brief.trim()) {
      setError('Add a brief.');
      briefRef.current?.focus();
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      const r = await requestAction({
        handle,
        format,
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
      router.push(`/b/${r.code}`);
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <form
      className="bkform"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <label className="brief bkbrief">
        <span className="fnt bklab bkbl">
          <span>Brief</span>
          <PencilSimple size={14} aria-hidden="true" />
        </span>
        <textarea
          ref={briefRef}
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
          <input type="date" className="bkin" aria-label="Date" min={minDate} max={maxDate} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      <fieldset className="bkmust">
        <legend className="fnt bklab">Must-haves</legend>
        <label className="bktick">
          <input type="checkbox" checked={withLink} onChange={(e) => setWithLink(e.target.checked)} />
          <span>Includes my link</span>
        </label>
        {withLink && (
          <input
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
          <input type="checkbox" checked={withTag} onChange={(e) => setWithTag(e.target.checked)} />
          <span>Tags @handle</span>
        </label>
        {withTag && (
          <input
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
        <span className="fnt bklab">Email (optional)</span>
        <input
          type="email"
          className="bkin"
          placeholder="For the answer"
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
      {error && (
        <p className="bkerr" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn bkpay" disabled={busy} aria-busy={busy}>
        {busy ? 'Sending' : 'Send request'}
      </button>
    </form>
  );
}

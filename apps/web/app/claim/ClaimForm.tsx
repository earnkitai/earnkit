'use client';

import { useRef, useState, useTransition } from 'react';
import { PriceRows } from '../ui/PriceStepper';
import { useEarlyText } from '../ui/use-ready';
import { NEED_EMAIL } from '../../lib/need-email';
import { NEED_POST_PRICE, type PriceSet } from '../../lib/prices';
import { goLive } from './actions';

/**
 * The price rows, empty until the creator fills them, and Go live. The post price is required; a format left blank
 * goes live off. Signup is X, prices and an email: without one nobody hears that they were booked. No wallet step (Accept asks for it).
 * askEmail: none is saved yet. adding: they are already live, for calls.
 */
export function ClaimForm({ adding = false, askEmail }: { adding?: boolean; askEmail: boolean }) {
  const [prices, setPrices] = useState<PriceSet>({});
  const [email, setEmail] = useState('');
  const box = useRef<HTMLInputElement>(null);
  useEarlyText(box, '', setEmail);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <>
      <div className="offers g">
        <PriceRows
          prices={prices}
          onChange={(p) => {
            setPrices(p);
            setError(null);
          }}
        />
      </div>
      <p className="mut cblank">Leave a format blank to keep it off.</p>
      {askEmail && (
        <label className="cmail">
          <span>Where should we tell you about bookings?</span>
          <input
            ref={box}
            className="pshin"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@example.com"
            maxLength={254}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setError(null);
            }}
          />
        </label>
      )}
      <div className="cgrow" />
      <button
        type="button"
        className="btn cgo"
        disabled={pending}
        onClick={() => {
          if (prices.post === undefined) return setError(NEED_POST_PRICE);
          if (askEmail && !email.trim()) {
            box.current?.focus();
            return setError(NEED_EMAIL);
          }
          start(async () => {
            setError(null);
            // On success the action redirects to /live (or /home); only a message comes back.
            const r = await goLive(prices, undefined, undefined, email);
            if (r?.error) setError(r.error);
          });
        }}
      >
        {adding ? 'Add to my page' : 'Go live'}
      </button>
      <p className="psherr" role="alert">{error}</p>
    </>
  );
}

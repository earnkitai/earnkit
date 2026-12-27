'use client';

import { useState, useTransition } from 'react';
import { PriceRows } from '../ui/PriceStepper';
import { NEED_POST_PRICE, type PriceSet } from '../../lib/prices';
import { goLive } from './actions';

/**
 * The price rows, empty until the creator fills them, and Go live. The post price is required; a format left blank
 * goes live off. Signup is X plus prices: no wallet step (Accept asks for it). adding: they are already live, for calls.
 */
export function ClaimForm({ adding = false }: { adding?: boolean }) {
  const [prices, setPrices] = useState<PriceSet>({});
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
      <div className="cgrow" />
      <button
        type="button"
        className="btn cgo"
        disabled={pending}
        onClick={() => {
          if (prices.post === undefined) return setError(NEED_POST_PRICE);
          start(async () => {
            setError(null);
            // On success the action redirects to /live (or /home); only a message comes back.
            const r = await goLive(prices);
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

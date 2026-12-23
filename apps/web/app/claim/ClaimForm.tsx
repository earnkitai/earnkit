'use client';

import { useState, useTransition } from 'react';
import { PriceRows } from '../ui/PriceStepper';
import type { PriceSet } from '../../lib/prices';
import { goLive } from './actions';

/** The price rows and Go live. Signup is X plus prices: no wallet step (Accept asks for it). */
export function ClaimForm({ initial }: { initial: PriceSet }) {
  const [prices, setPrices] = useState<PriceSet>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <>
      <div className="offers g">
        <PriceRows prices={prices} onChange={setPrices} />
      </div>
      <div className="cgrow" />
      <button
        type="button"
        className="btn cgo"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            // On success the action redirects to /live; only a message comes back.
            const r = await goLive(prices);
            if (r?.error) setError(r.error);
          })
        }
      >
        Go live
      </button>
      <p className="psherr" role="alert">{error}</p>
    </>
  );
}

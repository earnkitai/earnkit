'use client';

import { useState, useTransition } from 'react';
import { ChatCenteredText, Microphone, VideoCamera } from '@phosphor-icons/react';
import { PriceStepper } from '../ui/PriceStepper';
import type { PriceSet } from '../../lib/prices';
import { goLive } from './actions';

/** The three price rows and Go live. Signup is X plus prices: no wallet step (Accept asks for it). */
export function ClaimForm({ initial }: { initial: PriceSet }) {
  const [prices, setPrices] = useState<PriceSet>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (k: keyof PriceSet) => (n: number) => setPrices((p) => ({ ...p, [k]: n }));

  return (
    <>
      <div className="offers g">
        <PriceStepper format="post" label="Post" icon={<ChatCenteredText size={20} />} value={prices.post} onChange={set('post')} />
        <PriceStepper format="video" label="Video" icon={<VideoCamera size={20} />} value={prices.video} onChange={set('video')} />
        <PriceStepper format="podcast" label="Podcast or Space" icon={<Microphone size={20} />} value={prices.podcast} onChange={set('podcast')} />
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

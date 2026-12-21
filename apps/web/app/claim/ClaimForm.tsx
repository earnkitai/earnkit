'use client';

import { useCallback, useState } from 'react';
import { ChatCenteredText, Microphone, VideoCamera } from '@phosphor-icons/react';
import { PriceStepper } from '../ui/PriceStepper';
import { PayoutSheet } from '../ui/PayoutSheet';
import type { PriceSet } from '../../lib/prices';
import { goLive } from './actions';

/** The three price rows, Go live, and the payout sheet. */
export function ClaimForm({ initial }: { initial: PriceSet }) {
  const [prices, setPrices] = useState<PriceSet>(initial);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const set = (k: keyof PriceSet) => (n: number) => setPrices((p) => ({ ...p, [k]: n }));

  return (
    <>
      <div className="offers g">
        <PriceStepper label="Post" icon={<ChatCenteredText size={20} />} value={prices.post} onChange={set('post')} />
        <PriceStepper label="Video" icon={<VideoCamera size={20} />} value={prices.video} onChange={set('video')} />
        <PriceStepper label="Podcast or Space" icon={<Microphone size={20} />} value={prices.podcast} onChange={set('podcast')} />
      </div>
      <div className="cgrow" />
      <button type="button" className="btn cgo" onClick={() => setOpen(true)}>
        Go live
      </button>
      <PayoutSheet
        open={open}
        onClose={close}
        confirmLabel="Go live"
        askEmail
        onConfirm={async (payout, via, email) => (await goLive(prices, payout, via, email))?.error}
      />
    </>
  );
}

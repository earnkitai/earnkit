'use client';

import { useState } from 'react';
import { AcceptSheet } from './AcceptSheet';
import { CounterSheet } from './CounterSheet';
import { DeclineSheet } from './DeclineSheet';

/** The creator's three answers to a request: Accept, Counter, Decline, each opening its sheet. */
export function CreatorActions({
  code,
  founder,
  price,
  priceCents,
  preferredDay,
  acceptMinDay,
  counterMinDay,
  maxDay,
  payoutSaved,
}: {
  code: string;
  founder: string;
  price: string;
  priceCents: number;
  preferredDay: string;
  acceptMinDay: string;
  counterMinDay: string;
  maxDay: string;
  payoutSaved: boolean;
}) {
  const [open, setOpen] = useState<'accept' | 'counter' | 'decline' | null>(null);
  const close = () => setOpen(null);
  const acceptDay = preferredDay < acceptMinDay ? acceptMinDay : preferredDay > maxDay ? maxDay : preferredDay;

  return (
    <div className="cbacts">
      <button type="button" className="btn cbgo" onClick={() => setOpen('accept')}>
        Accept
      </button>
      <div className="cbpair">
        <button type="button" className="btn ghost" onClick={() => setOpen('counter')}>
          Counter
        </button>
        <button type="button" className="btn ghost" onClick={() => setOpen('decline')}>
          Decline
        </button>
      </div>
      {open === 'accept' && (
        <AcceptSheet code={code} founder={founder} price={price} dueDay={acceptDay} minDay={acceptMinDay} maxDay={maxDay} payoutSaved={payoutSaved} onClose={close} />
      )}
      {open === 'counter' && (
        <CounterSheet
          code={code}
          founder={founder}
          priceCents={priceCents}
          preferredDay={preferredDay}
          minDay={counterMinDay}
          maxDay={maxDay}
          payoutSaved={payoutSaved}
          onClose={close}
        />
      )}
      {open === 'decline' && <DeclineSheet code={code} founder={founder} onClose={close} />}
    </div>
  );
}

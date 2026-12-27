'use client';

import { useEffect, useRef } from 'react';
import { NOT_FOR_LABEL, PRICE_PICKS, ROLE_LABEL, TOPIC_LABEL, priceDigits, toggle } from '../../../lib/calls/choices';
import { CALL_NOT_FOR, CALL_ROLES, CALL_TOPICS } from '../../../lib/formats';

type Option<T> = { value: T; label: string };

export const ROLE_OPTIONS = CALL_ROLES.map((value) => ({ value, label: ROLE_LABEL[value] }));
export const TOPIC_OPTIONS = CALL_TOPICS.map((value) => ({ value, label: TOPIC_LABEL[value] }));
export const NOT_FOR_OPTIONS = CALL_NOT_FOR.map((value) => ({ value, label: NOT_FOR_LABEL[value] }));

/** Pills to tap on and off. labelledBy names the group. Over max, the one picked first makes room. */
export function Pills<T extends string>({
  options,
  on,
  onChange,
  max,
  labelledBy,
}: {
  options: Option<T>[];
  on: readonly T[];
  onChange: (next: T[]) => void;
  max?: number;
  labelledBy: string;
}) {
  return (
    <div className="kpills" role="group" aria-labelledby={labelledBy}>
      {options.map((o) => (
        <button key={o.value} type="button" className="kpill" aria-pressed={on.includes(o.value)} onClick={() => onChange(toggle(on, o.value, max))}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** One price: a pill, or Other, which opens an empty field. price is digits as typed, '' when none is picked. */
export function PricePills({ price, other, onChange, labelledBy }: { price: string; other: boolean; onChange: (p: { price: string; other: boolean }) => void; labelledBy: string }) {
  const field = useRef<HTMLInputElement>(null);
  const opened = useRef(false);
  // Only a tap on Other moves the cursor into the field, never a page that loads with it open.
  useEffect(() => {
    if (other && opened.current) field.current?.focus();
    opened.current = false;
  }, [other]);

  return (
    <div className="kpills" role="group" aria-labelledby={labelledBy}>
      {PRICE_PICKS.map((n) => (
        <button key={n} type="button" className="kpill" aria-pressed={!other && price === String(n)} onClick={() => onChange({ price: String(n), other: false })}>
          ${n}
        </button>
      ))}
      {other ? (
        <label className="kown">
          <span aria-hidden="true">$</span>
          <input ref={field} type="text" inputMode="numeric" autoComplete="off" aria-label="Your price in dollars" value={price} onChange={(e) => onChange({ price: priceDigits(e.target.value), other: true })} />
        </label>
      ) : (
        <button
          type="button"
          className="kpill"
          aria-pressed={false}
          onClick={() => {
            opened.current = true;
            onChange({ price: '', other: true });
          }}
        >
          Other
        </button>
      )}
    </div>
  );
}

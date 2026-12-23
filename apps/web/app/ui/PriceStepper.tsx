'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { MinusCircle, PlusCircle } from '@phosphor-icons/react';
import type { Format } from '../../lib/booking/machine';
import { clampPrice, FORMAT_FLOOR, MAX_PRICE, stepDown, stepUp } from '../../lib/prices';

/** One price row: icon, label, minus, the number (tap to type), plus. */
export function PriceStepper({
  format,
  label,
  icon,
  value,
  onChange,
}: {
  format: Format;
  label: string;
  icon: ReactNode;
  value: number;
  onChange: (n: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);

  const commit = () => {
    const n = clampPrice(format, Number(text.replace(/[^0-9.]/g, '')));
    setText(String(n));
    if (n !== value) onChange(n);
  };

  return (
    <div className="of">
      <div className="ofl">
        <div className="ic" aria-hidden="true">{icon}</div>
        <div className="ofn">{label}</div>
      </div>
      <div className="stp">
        <button type="button" className="stpb" aria-label={`Lower ${label} price`} disabled={value <= FORMAT_FLOOR[format]} onClick={() => onChange(stepDown(format, value))}>
          <MinusCircle size={26} />
        </button>
        <label className="stpv ext">
          <span aria-hidden="true">$</span>
          <input
            type="text"
            inputMode="numeric"
            aria-label={`${label} price`}
            value={text}
            size={Math.max(text.length, 2)}
            onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            onBlur={commit}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        </label>
        <button type="button" className="stpb" aria-label={`Raise ${label} price`} disabled={value >= MAX_PRICE} onClick={() => onChange(stepUp(format, value))}>
          <PlusCircle size={26} />
        </button>
      </div>
    </div>
  );
}

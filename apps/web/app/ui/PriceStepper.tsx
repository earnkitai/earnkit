'use client';

import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { MinusCircle, PlusCircle } from '@phosphor-icons/react';
import { FORMATS } from '../../lib/creator-page';
import type { Format } from '../../lib/formats';
import { clampPrice, FORMAT_FLOOR, MAX_PRICE, stepDown, stepUp, type PriceSet } from '../../lib/prices';
import { FORMAT } from './booking/format';

/** A price row for every format on sale (the claim page and creator home). One with no price is blank. */
export function PriceRows({ prices, onChange }: { prices: PriceSet; onChange: Dispatch<SetStateAction<PriceSet>> }) {
  return FORMATS.map(({ key, label }) => {
    const { Icon } = FORMAT[key];
    return <PriceStepper key={key} format={key} label={label} icon={<Icon size={20} />} value={prices[key]} onChange={(n) => onChange((p) => ({ ...p, [key]: n ?? undefined }))} />;
  });
}

/** One price row: icon, label, minus, the number (tap to type), plus. */
function PriceStepper({
  format,
  label,
  icon,
  value,
  onChange,
}: {
  format: Format;
  label: string;
  icon: ReactNode;
  value: number | undefined;
  onChange: (n: number | null) => void;
}) {
  const shown = value === undefined ? '' : String(value);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);

  const commit = () => {
    if (text === '') {
      if (value !== undefined) onChange(null);
      return;
    }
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
        <button type="button" className="stpb" aria-label={`Lower ${label} price`} disabled={value === undefined || value <= FORMAT_FLOOR[format]} onClick={() => value !== undefined && onChange(stepDown(format, value))}>
          <MinusCircle size={26} />
        </button>
        <label className="stpv ext">
          <span aria-hidden="true">$</span>
          <input
            type="text"
            inputMode="numeric"
            aria-label={`${label} price`}
            value={text}
            placeholder="0"
            size={Math.max(text.length, 2)}
            onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            onBlur={commit}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        </label>
        <button type="button" className="stpb" aria-label={`Raise ${label} price`} disabled={value !== undefined && value >= MAX_PRICE} onClick={() => onChange(value === undefined ? FORMAT_FLOOR[format] : stepUp(format, value))}>
          <PlusCircle size={26} />
        </button>
      </div>
    </div>
  );
}

'use client';

import { useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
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

const digits = (s: string) => s.replace(/[^0-9]/g, '').slice(0, 6);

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
  // A new price from outside (a step, a save) replaces what is typed.
  const [was, setWas] = useState(shown);
  if (shown !== was) {
    setWas(shown);
    setText(shown);
  }

  const take = (typed: string) => {
    if (typed === '') {
      if (value !== undefined) onChange(null);
      return;
    }
    const n = clampPrice(format, Number(typed.replace(/[^0-9.]/g, '')));
    setText(String(n));
    if (n !== value) onChange(n);
  };

  // On a slow phone people type before React is here: keep what the box already says instead of clearing it. A box they
  // have left is taken as entered; one they are still in waits for its blur.
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const el = input.current;
    const early = el ? digits(el.value) : '';
    if (!early || early === shown) return;
    if (el === document.activeElement) setText(early);
    else take(early);
    // Once, when the page becomes interactive.
  }, []);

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
            ref={input}
            type="text"
            inputMode="numeric"
            aria-label={`${label} price`}
            value={text}
            placeholder="0"
            size={Math.max(text.length, 2)}
            onChange={(e) => setText(digits(e.target.value))}
            onBlur={() => take(text)}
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

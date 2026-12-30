'use client';

import { Code, CurrencyBtc, Lightning, MegaphoneSimple, PaintBrush, Rocket, ShieldCheck, Sparkle, Storefront, UsersThree, Wallet, type Icon } from '@phosphor-icons/react';
import { MAX_OTHER } from '../../../lib/intro-terms';

const ICON: Record<string, Icon> = {
  founders: Rocket, crypto: CurrencyBtc, developers: Code, ai: Sparkle, marketing: MegaphoneSimple, shops: Storefront,
  devtools: Lightning, security: ShieldCheck, finance: Wallet, growth: MegaphoneSimple, hiring: UsersThree, design: PaintBrush,
};

type Props<T extends string> = {
  /** The id of the question. */
  of: string;
  tiles: readonly T[];
  label: Record<T, string>;
  on: (v: T) => boolean;
  pick: (v: T) => void;
  /** Anything that isn't a tile, in their own words. */
  own: { label: string; ask: string; on: boolean; toggle: () => void; value: string; set: (v: string) => void; bad?: object };
};

/** Six even tiles of glass, and a quiet line for their own words. */
export function Tiles<T extends string>({ of, tiles, label, on, pick, own }: Props<T>) {
  return (
    <>
      <div className="itiles" role="group" aria-labelledby={of}>
        {tiles.map((t) => {
          const I = ICON[t];
          return (
            <button key={t} type="button" className="itile" aria-pressed={on(t)} onClick={() => pick(t)}>
              {I && <I size={26} aria-hidden="true" />}
              {label[t]}
            </button>
          );
        })}
      </div>
      {own.on ? (
        <input className="iother" aria-label={own.ask} placeholder={own.ask} maxLength={MAX_OTHER} autoFocus value={own.value} onChange={(e) => own.set(e.target.value)} {...own.bad} />
      ) : (
        <button type="button" className="iown" onClick={own.toggle}>{own.label}</button>
      )}
    </>
  );
}

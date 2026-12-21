import Link from 'next/link';
import { X } from '@phosphor-icons/react/dist/ssr';
import { FORMATS, type FormatKey } from '../../lib/creator-page';
import type { PriceSet } from '../../lib/prices';
import { CreatorAvatar } from './CreatorAvatar';

const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/**
 * v7.0 placeholder for booking: the format and its price, and a disabled button. v7.1 replaces it.
 * Server-rendered from ?book=<format>; closing is a link back to the page.
 */
export function BookSheet({
  creator,
  format,
}: {
  creator: { handle: string; name: string; avatarUrl: string | null; prices: PriceSet };
  format: FormatKey;
}) {
  const page = `/@${creator.handle}`;
  const price = creator.prices[format];
  const fee = Math.round(price * 10) / 100;
  const label = FORMATS.find((f) => f.key === format)!.label;
  return (
    <div className="bkwrap">
      <Link href={page} scroll={false} className="bkdim" aria-hidden="true" tabIndex={-1} />
      <div className="sheet bk" role="dialog" aria-modal="true" aria-labelledby="bk-title">
        <div className="bkgrab" aria-hidden="true" />
        <div className="bkhead">
          <CreatorAvatar name={creator.name} handle={creator.handle} url={creator.avatarUrl} size={40} />
          <div>
            <div id="bk-title" className="bkname">{creator.name}</div>
            <div className="mut bkh">@{creator.handle}</div>
          </div>
          <Link href={page} scroll={false} className="bkx" aria-label="Close">
            <X size={18} />
          </Link>
        </div>
        <div className="seg" role="tablist" aria-label="Format">
          {FORMATS.map((f) => (
            <Link
              key={f.key}
              href={`${page}?book=${f.key}`}
              scroll={false}
              replace
              role="tab"
              aria-selected={f.key === format}
              className={f.key === format ? 'on' : undefined}
            >
              {f.key === 'podcast' ? 'Podcast' : f.label}
            </Link>
          ))}
        </div>
        <div className="sum">
          <div>
            <span className="mut">{label}</span>
            <span>{money(price)}</span>
          </div>
          <div>
            <span className="mut">Fee</span>
            <span>{money(fee)}</span>
          </div>
          <div className="tot">
            <span>Total</span>
            <span>{money(price + fee)}</span>
          </div>
        </div>
        <button type="button" className="paybtn bksoon" disabled>
          Booking opens soon
        </button>
      </div>
    </div>
  );
}

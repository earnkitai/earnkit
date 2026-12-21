import Link from 'next/link';
import { X } from '@phosphor-icons/react/dist/ssr';
import { FORMATS, type FormatKey } from '../../lib/creator-page';
import type { PriceSet } from '../../lib/prices';
import { CreatorAvatar } from './CreatorAvatar';
import { PayOnBase } from './PayOnBase';
import { XGlyph } from './XGlyph';

const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/**
 * Book a creator (mock 6a). Server-rendered from ?book=<format>: the format seg and closing are links.
 * Signed out: Continue with X comes first, then the money rows. Signed in: the book form and Pay on Base.
 * Centred card on desktop; on a phone it rises from the bottom.
 */
export function BookSheet({
  creator,
  format,
  viewer,
  briefCode,
}: {
  creator: { handle: string; name: string; avatarUrl: string | null; prices: PriceSet };
  format: FormatKey;
  /** Book again: the earlier booking's code, kept on the format links. */
  briefCode?: string | null;
  /** null: signed out. firstFree: their first booking has no fee. prefill: Book again from an earlier booking. */
  viewer: { self: boolean; email: string | null; firstFree?: boolean; prefill?: { brief: string; link: string | null } | null } | null;
}) {
  const page = `/@${creator.handle}`;
  const price = creator.prices[format];
  const fee = Math.round(price * 10) / 100;
  const label = FORMATS.find((f) => f.key === format)!.label;
  const next = `${page}?book=${format}`;
  const brief = viewer?.prefill ? (briefCode ?? '') : '';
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
              href={`${page}?book=${f.key}${viewer?.prefill ? `&brief=${brief}` : ''}`}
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
        {viewer && !viewer.self ? (
          <PayOnBase
            handle={creator.handle}
            format={format}
            formatLabel={label}
            price={price}
            fee={fee}
            firstFree={viewer.firstFree}
            email={viewer.email}
            prefill={viewer.prefill}
          />
        ) : (
          <>
            {viewer?.self ? (
              <p className="mut bknote">This is your page. Share it so founders can book you.</p>
            ) : (
              <a href={`/x/start?next=${encodeURIComponent(next)}`} className="btn bkcx" aria-label="Continue with X">
                Continue with <XGlyph />
              </a>
            )}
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
          </>
        )}
      </div>
    </div>
  );
}

import Link from 'next/link';
import { X } from '@phosphor-icons/react/dist/ssr';
import type { Prefill } from '../../lib/booking/request';
import type { SaleFormat } from '../../lib/formats';
import { FORMATS } from '../../lib/creator-page';
import type { PriceSet } from '../../lib/prices';
import { CreatorAvatar } from './CreatorAvatar';
import { XGlyph } from './XGlyph';
import { RequestForm } from './RequestForm';

const CLAIM = '/x/start?next=/claim';

/**
 * Request a creator (mock 6a). Server-rendered from ?book=<format>: the format seg and closing are links.
 * Signed out: Continue with X first. Signed in: their "I don't do" line, the request form and the money line
 * (nothing is charged until they say yes). A founder the creator's rule turns away sees the rule line and no form.
 * Centred card on desktop; on a phone it rises from the bottom.
 *
 * Offer mode (prices null, v7.3): someone not on EarnKit. The founder writes their own offer; no rule line and no
 * "I don't do". It sits in the page under the "isn't on EarnKit yet" line instead of over it, so there is no Close.
 * Their own page says "This is you." with Claim it with X.
 */
export function BookSheet({
  creator,
  format,
  viewer,
  briefCode,
}: {
  creator: { handle: string; name: string; avatarUrl: string | null; prices: PriceSet | null; formats: SaleFormat[]; wontDo: string | null };
  format: SaleFormat;
  /** Kept on the format links. */
  briefCode?: string | null;
  /**
   * null: signed out. ruleError: the creator's rule turns this founder away (the line to show instead of the form).
   * mustTag: their own handle, the tag field's start. dates: the date field's start and bounds (YYYY-MM-DD).
   */
  viewer: {
    self: boolean;
    email: string | null;
    firstFree?: boolean;
    /** Lock it on yes (v7.3): the creator is live with a saved payout wallet. */
    lockable?: boolean;
    ruleError?: string | null;
    mustTag?: string;
    dates?: { start: string; min: string; max: string };
    prefill?: Prefill | null;
  } | null;
}) {
  const page = `/@${creator.handle}`;
  const offer = creator.prices === null;
  const price = creator.prices === null ? null : creator.prices[format];
  const next = `${page}?book=${format}`;
  const body = (
    <>
        <div className="seg" role="tablist" aria-label="Format">
          {FORMATS.filter((f) => creator.formats.includes(f.key)).map((f) => (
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
        {!offer && creator.wontDo && (
          <p className="bkdont">
            <b>I don&apos;t do:</b> {creator.wontDo}
          </p>
        )}
        {viewer?.self && offer ? (
          <>
            <p className="mut bknote">This is you.</p>
            <a href={CLAIM} className="btn bkcx" aria-label="Claim it with X">
              Claim it with <XGlyph />
            </a>
          </>
        ) : viewer?.self ? (
          <p className="mut bknote">This is your page. Share it so founders can request you.</p>
        ) : !viewer ? (
          <>
            <a href={`/x/start?next=${encodeURIComponent(next)}`} className="btn bkcx" aria-label="Continue with X">
              Continue with <XGlyph />
            </a>
            <p className="mut bknote">You pay only if @{creator.handle} says yes.</p>
          </>
        ) : !offer && viewer.ruleError ? (
          <p className="bkerr" role="alert">
            {viewer.ruleError}
          </p>
        ) : (
          viewer.dates && (
            <RequestForm
              key={format}
              handle={creator.handle}
              format={format}
              price={price}
              firstFree={viewer.firstFree === true}
              lockable={!offer && viewer.lockable === true}
              email={viewer.email}
              founderHandle={viewer.mustTag ?? ''}
              defaultDate={viewer.dates.start}
              minDate={viewer.dates.min}
              maxDate={viewer.dates.max}
              prefill={viewer.prefill ?? null}
            />
          )
        )}
    </>
  );
  if (offer) {
    return (
      <section className="sheet bk bkinl" aria-label="Your offer">
        {body}
      </section>
    );
  }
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
        {body}
      </div>
    </div>
  );
}

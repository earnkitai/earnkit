import Link from 'next/link';
import { ArrowUpRight, Check, CircleNotch, XLogo } from '@phosphor-icons/react/dist/ssr';
import { finishingLine, type BookingView } from '../../../lib/booking/view';
import { noAnswerLine, statusOf } from '../../../lib/booking/status';
import { formatReach } from '../../../lib/worth/worth';
import { CreatorAvatar } from '../CreatorAvatar';
import { AutoRefresh } from './AutoRefresh';
import { FlagButton } from './FlagButton';
import { FLAG_LABELS } from '../../../lib/booking/flag';
import { BookingTrack } from './track';
import { TargetPost } from './TargetPost';
import { FounderCounter, WithdrawButton } from './FounderCounter';
import { FORMAT, day, firstName, money } from './format';
import { PayOnBase } from '../PayOnBase';
import { goneAtPayout } from '../../../lib/notify/copy';
import { offerIntent } from '../../../lib/share';
import { siteUrl } from '../../../lib/site';

const H = 3600_000;

/** What the accepted card needs to pay: the chain and the money as the server would build it now. */
export type PayProps = { chainId: number; quote: { priceCents: number; feeCents: number; totalCents: number; feeWaived: boolean } };

/** "17h" since the post, "3d" past a day, "5m" under an hour. */
function ago(from: Date, now: Date): string {
  const ms = Math.max(0, now.getTime() - from.getTime());
  if (ms >= 24 * H) return `${Math.floor(ms / (24 * H))}d`;
  if (ms >= H) return `${Math.floor(ms / H)}h`;
  return `${Math.max(1, Math.floor(ms / 60_000))}m`;
}

/** Request again (owner call 2026-12-21): the same format, the sheet prefilled from this booking. */
export function bookAgainHref(handle: string, format: string, code: string): string {
  return `/@${handle}?book=${format}&brief=${code}`;
}

function Closed({ title, line, again }: { title: string; line: string; again?: string }) {
  return (
    <div className="sheet bkd cb cbc">
      <h1 className="bkdt">{title}</h1>
      <p className="mut bkdn">{line}</p>
      {again && (
        <div className="bkda">
          <Link className="btn sm" href={again}>
            Request again
          </Link>
        </div>
      )}
    </div>
  );
}

/**
 * The booking page for the founder (mock 11, and mock 8b for a counter to answer). Server-rendered from
 * viewFor, which has already settled the clocks. v7.2 meanings: requested, countered and accepted have no
 * money held (accepted = said yes, unpaid: the pay card); only funded and later say locked or held. Where it is, then the post itself (text, author, time,
 * "Paid partnership"; no X embed), then how many saw it. Before the payout time the founder may flag an
 * objective miss.
 */
export function FounderView({ v, now, pay, lockMissed = false }: { v: BookingView; now: Date; pay?: PayProps | null; lockMissed?: boolean }) {
  const b = v.booking;
  const f = FORMAT[b.format];
  const name = v.creator.name || `@${v.creator.handle}`;
  const first = firstName(v.creator.name, v.creator.handle);
  const total = money(b.totalCents);
  const again = bookAgainHref(v.creator.handle, b.format, b.code);

  if (v.finishing)
    return (
      <div className="sheet bkd cb cbc" aria-live="polite">
        <h1 className="bkdt">{finishingLine(b.state)}</h1>
        <AutoRefresh every={60_000} />
      </div>
    );
  if (v.confirming)
    return (
      <div className="sheet bkd cb cbc" aria-live="polite">
        <div className="cbspin" aria-hidden="true">
          <CircleNotch size={28} />
        </div>
        <h1 className="bkdt">{b.state === 'accepted' ? 'Still confirming your payment' : 'Confirming on Base'}</h1>
        <p className="mut bkdn">This takes a moment.</p>
        <AutoRefresh every={4000} />
      </div>
    );

  const handle = `@${v.creator.handle}`;

  switch (b.state) {
    case 'requested':
      return (
        <div className="sheet bkd cb cbc">
          <h1 className="bkdt">Request sent</h1>
          <p className="mut bkdn">
            {handle} answers by {b.replyBy ? day(b.replyBy) : 'soon'}.
          </p>
          {/* Lock it on yes (v7.3): signed at request time, nothing moves until the yes. */}
          {b.lock?.signature ? (
            <p className="bkdn fplock">Locks on yes: {money(b.lock.totalCents)}</p>
          ) : lockMissed ? (
            <p className="mut bkdn fplock">Not locked. You pay after the yes.</p>
          ) : null}
          {/* v7.3: the founder's own post is how an unclaimed creator finds out; EarnKit never posts. */}
          <div className="bkda">
            <a
              className="btn ghost sm"
              href={offerIntent({ handle: v.creator.handle, priceCents: b.priceCents, format: b.format, code: b.code, site: siteUrl() })}
              target="_blank"
              rel="noopener noreferrer"
            >
              <XLogo size={14} /> Post the offer on X
            </a>
          </div>
          <BookingTrack state={b.state} b={b} />
          <TargetPost b={b} />
          <WithdrawButton code={b.code} />
        </div>
      );
    case 'countered': {
      const c = v.counter;
      const cents = c?.priceCents ?? b.priceCents;
      const when = c?.dueAt ? new Date(c.dueAt) : b.preferredAt;
      return (
        <div className="sheet bkd cb cbc">
          <h1 className="bkdt">
            {handle} suggests {money(cents)}
            {when ? ` · by ${day(when)}` : ''}
          </h1>
          <p className="mut bkdn">
            You asked for {money(b.priceCents)}
            {b.preferredAt ? ` · by ${day(b.preferredAt)}` : ''}. Answer by {b.replyBy ? day(b.replyBy) : 'soon'}.
          </p>
          {c?.note && <blockquote className="fvq mut">{c.note}</blockquote>}
          <BookingTrack state={b.state} b={b} />
          <TargetPost b={b} />
          <FounderCounter code={b.code} />
        </div>
      );
    }
    case 'accepted':
      // Said yes, unpaid: nothing is held yet. The money, then Pay on Base, then the way out.
      return (
        <div className="sheet bkd cb cbc">
          <h1 className="bkdt">{handle} said yes.</h1>
          {pay ? (
            <PayOnBase code={b.code} chainId={pay.chainId} quote={pay.quote} />
          ) : (
            <p className="mut bkdn">{money(b.priceCents)} for the {f.label.toLowerCase()}. Pay shows the total.</p>
          )}
          <TargetPost b={b} />
          <p className="mut fpby">
            {b.replyBy ? `Pay by ${day(b.replyBy)} or the request closes.` : 'Pay soon or the request closes.'}
          </p>
          <WithdrawButton code={b.code} />
        </div>
      );
    case 'declined':
      return <Closed title={statusOf('declined').label} line={`${first} said no${b.declineReason ? `: ${b.declineReason}` : ''}. Nothing was charged.`} />;
    case 'expired':
      return <Closed title={statusOf('expired').label} line={noAnswerLine(b.unclaimed, first)} />;
    case 'cancelled':
      return <Closed title={statusOf('cancelled').label} line={v.counter?.answer === 'refused' ? 'You passed on the counter. Nothing was charged.' : 'You took the request back. Nothing was charged.'} />;
    case 'missed':
      return <Closed title={statusOf('missed').label} line={`${first} didn't post by the due date. Your ${total} is back with you.`} />;
    case 'refunded':
      return <Closed title={statusOf('refunded').label} line={`${goneAtPayout(b) ? 'The post was gone at payout.' : 'EarnKit reviewed it.'} Your ${total} is back with you.`} />;
    case 'lapsed':
      return <Closed title={statusOf('lapsed').label} line={v.counter && v.counter.answer === null ? "The counter wasn't answered in 48 hours. Nothing was charged." : "It wasn't paid in time. Nothing was charged."} />;
  }

  // funded, live, flagged, released: where it is, the post, the numbers (mock 11).
  const st = b.state;
  const isLive = st === 'live' || st === 'flagged' || st === 'released';
  const canFlag = st === 'live' && b.flagBy !== null && now.getTime() < b.flagBy.getTime();
  const saw = b.impressionsD7 ?? b.impressions;

  return (
    <div className="sheet bkd cb fv">
      <div className="fvhead">
        <div className="fvwho">
          <CreatorAvatar name={v.creator.name} handle={v.creator.handle} url={v.creator.avatarUrl} size={40} />
          <h1 className="fvt">
            {f.label} by {name}
          </h1>
        </div>
        <div className="ext fvtot">{total}</div>
      </div>
      <BookingTrack state={b.state} b={b} />
      <TargetPost b={b} />

      {isLive && (b.postText !== null || b.liveUrl) && (
        <article className="fvpost" aria-label={`${f.label} by ${name}`}>
          <div className="fvph">
            <div className="fvpa">
              <b>{name}</b>{' '}
              <span className="mut">
                @{v.creator.handle}
                {b.postedAt ? ` · ${ago(b.postedAt, now)}` : ''}
              </span>
            </div>
            <span className="fvppl">Paid partnership</span>
          </div>
          {b.postText && <p className="fvptx">{b.postText}</p>}
          {b.liveUrl && /^https:\/\/x\.com\//.test(b.liveUrl) && (
            <a className="fvpx mut" href={b.liveUrl} target="_blank" rel="noopener noreferrer">
              See it on X <ArrowUpRight size={13} />
            </a>
          )}
        </article>
      )}

      {isLive && (
        <div className="fvnums">
          <div className="fvstats">
            <div>
              <div className="ext fvn">{saw !== null ? formatReach(saw) : 'Soon'}</div>
              <div className="mut fvl">Saw it</div>
            </div>
          </div>
          {canFlag && <FlagButton code={b.code} creator={first} reasons={FLAG_LABELS} />}
        </div>
      )}

      {st === 'funded' && <p className="mut bkdn">{first} posts by {b.dueAt ? day(b.dueAt) : 'the due date'}. If not, it comes back to you.</p>}
      {canFlag && b.flagBy && (
        <p className="mut bkdn">
          {first} is paid on {day(b.flagBy)} unless you flag a problem.
        </p>
      )}
      {st === 'flagged' && <p className="mut bkdn">You flagged a problem. EarnKit reviews it within 2 days.</p>}
      {st === 'released' && (
        <>
          <p className="mut bkdn fvpaid">
            <Check size={15} weight="bold" aria-hidden="true" /> {first} was paid.
          </p>
          <div className="bkda">
            <Link className="btn sm" href={again}>
              Request again
            </Link>
          </div>
        </>
      )}
    </div>
  );
}

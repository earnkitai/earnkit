import Link from 'next/link';
import { ArrowUpRight, Check, CircleNotch, Coins, HandTap, LockSimple } from '@phosphor-icons/react/dist/ssr';
import { finishingLine, type BookingView } from '../../../lib/booking/view';
import { needsReauth } from '../../../lib/booking/machine';
import { formatReach } from '../../../lib/worth/worth';
import { CreatorAvatar } from '../CreatorAvatar';
import { AutoRefresh } from './AutoRefresh';
import { FlagButton } from './FlagButton';
import { FounderChange } from './FounderChange';
import { Steps, type Step } from './Steps';
import { FORMAT, day, firstName, money } from './format';

const H = 3600_000;

/** "in 31h", or "in 25m" under an hour. */
function inHours(from: Date, to: Date): string {
  const ms = Math.max(0, to.getTime() - from.getTime());
  return ms >= H ? `in ${Math.ceil(ms / H)}h` : `in ${Math.max(1, Math.ceil(ms / 60_000))}m`;
}

/** "17h" since the post, "3d" past a day, "5m" under an hour. */
function ago(from: Date, now: Date): string {
  const ms = Math.max(0, now.getTime() - from.getTime());
  if (ms >= 24 * H) return `${Math.floor(ms / (24 * H))}d`;
  if (ms >= H) return `${Math.floor(ms / H)}h`;
  return `${Math.max(1, Math.floor(ms / 60_000))}m`;
}

/** Book again (owner call 2026-12-21): the same format, the sheet prefilled from this booking. */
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
            Book again
          </Link>
        </div>
      )}
    </div>
  );
}

/**
 * The booking page for the founder (mock 11, and mock 8b for a change to answer). Server-rendered from
 * viewFor, which has already settled the clocks. Where it is, then the post itself (text, author, time,
 * "Paid partnership"; no X embed), then two numbers: how many saw it and how many clicked through.
 */
export function FounderView({ v, now }: { v: BookingView; now: Date }) {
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
        <h1 className="bkdt">Confirming on Base</h1>
        <p className="mut bkdn">This takes a moment.</p>
        <AutoRefresh every={4000} />
      </div>
    );

  switch (b.state) {
    case 'declined':
      return <Closed title="Declined" line={`${first} said no. Your ${total} is back with you.`} />;
    case 'expired':
      return <Closed title="Expired" line={`${first} didn't answer in 48 hours. Your ${total} is back with you.`} />;
    case 'cancelled':
      return <Closed title="Cancelled" line={`Your ${total} is back with you.`} />;
    case 'missed':
      return <Closed title="Missed" line={`${first} didn't post by the due date. Your ${total} is back with you.`} />;
    case 'refunded':
      return <Closed title="Refunded" line={`EarnKit reviewed it. Your ${total} is back with you.`} />;

    case 'change_requested': {
      const c = b.change;
      const newDue = c ? new Date(c.dueAt) : null;
      const higher = needsReauth(b);
      return (
        <div className="sheet bkd cb">
          <p className="mut fvsug">{first} suggested a change</p>
          <div className="fvwho">
            <CreatorAvatar name={v.creator.name} handle={v.creator.handle} url={v.creator.avatarUrl} size={42} />
            <div className="cbname">{name}</div>
          </div>
          <div className="cbrows">
            <div className="cbrowi">
              <span className="mut">{f.label} by</span>
              <span>
                {newDue && b.dueAt && newDue.getTime() !== b.dueAt.getTime() ? (
                  <>
                    <s className="fnt">{day(b.dueAt)}</s> <b>{day(newDue)}</b>
                  </>
                ) : (
                  <b>{b.dueAt ? day(b.dueAt) : ''}</b>
                )}
              </span>
            </div>
            <div className="cbrowi">
              <span className="mut">Total</span>
              <span className="ext fvamt">
                {c?.totalCents ? (
                  <>
                    <s className="fnt">{total}</s> {money(c.totalCents)}
                  </>
                ) : (
                  total
                )}
              </span>
            </div>
          </div>
          {c?.note && <p className="cbbrief">&ldquo;{c.note}&rdquo;</p>}
          {higher && c?.totalCents && (
            <p className="mut fvline">
              You pay {money(c.totalCents)} on Base. Your {total} comes back once it&apos;s in.
            </p>
          )}
          <FounderChange code={b.code} creatorHandle={v.creator.handle} higher={higher} />
          {b.replyBy && (
            <p className="fnt cbby">
              Answer by {day(b.replyBy)}. If not, your {total} comes back.
            </p>
          )}
        </div>
      );
    }
  }

  // funded, accepted, live, flagged, released: where it is, the post, the numbers (mock 11).
  const st = b.state;
  const isLive = st === 'live' || st === 'flagged' || st === 'released';
  const steps: Step[] = [
    { key: 'funded', state: 'done', icon: <LockSimple size={19} weight="fill" />, t: 'Funded', d: b.fundedAt ? day(b.fundedAt) : undefined },
    st === 'funded'
      ? { key: 'acc', state: 'now', icon: <HandTap size={19} />, t: 'Accepted', d: b.replyBy ? `by ${day(b.replyBy)}` : undefined }
      : { key: 'acc', state: 'done', icon: <HandTap size={19} weight="fill" />, t: 'Accepted', d: b.acceptedAt ? day(b.acceptedAt) : undefined },
    isLive
      ? { key: 'live', state: 'done', icon: <f.Icon size={19} weight="fill" />, t: 'Live', d: b.liveAt ? day(b.liveAt) : undefined }
      : { key: 'live', state: st === 'accepted' ? 'now' : 'next', icon: <f.Icon size={19} />, t: 'Live', d: b.dueAt ? `by ${day(b.dueAt)}` : undefined },
    st === 'released'
      ? { key: 'paid', state: 'done', icon: <Coins size={19} weight="fill" />, t: 'Paid', d: b.releasedAt ? day(b.releasedAt) : undefined }
      : st === 'live' && b.flagBy
        ? { key: 'paid', state: 'now', icon: <Coins size={19} />, t: 'Paid', d: inHours(now, b.flagBy) }
        : st === 'flagged'
          ? { key: 'paid', state: 'now', icon: <Coins size={19} />, t: 'Paid', d: 'on hold' }
          : { key: 'paid', state: 'next', icon: <Coins size={19} />, t: 'Paid' },
  ];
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
      <Steps items={steps} />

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
            {b.goCode && (
              <div>
                <div className="ext fvn">{formatReach(b.clicks ?? 0)}</div>
                <div className="mut fvl">Clicked through</div>
              </div>
            )}
          </div>
          {canFlag && <FlagButton code={b.code} creator={first} />}
        </div>
      )}

      {st === 'funded' && <p className="mut bkdn">{first} answers by {b.replyBy ? day(b.replyBy) : 'soon'}. If not, it comes back to you.</p>}
      {st === 'accepted' && <p className="mut bkdn">{first} posts by {b.dueAt ? day(b.dueAt) : 'the due date'}. If not, it comes back to you.</p>}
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
              Book again
            </Link>
          </div>
        </>
      )}
    </div>
  );
}

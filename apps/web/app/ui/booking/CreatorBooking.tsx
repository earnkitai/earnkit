import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Check, CircleNotch, Clock, Coins, LinkSimple, LockSimple, Tag } from '@phosphor-icons/react/dist/ssr';
import { finishingLine, type BookingView } from '../../../lib/booking/view';
import { noAnswerLine, statusOf } from '../../../lib/booking/status';
import { COUNTER_DUE_LEAD_MS, dueDayBounds, MIN_DUE_LEAD_MS } from '../../../lib/booking/machine';
import { TARGET } from '../../../lib/formats';
import { AutoRefresh } from './AutoRefresh';
import { CreatorActions } from './CreatorActions';
import { PasteLink } from './PasteLink';
import { Steps } from './Steps';
import { BookingTrack } from './track';
import { FORMAT, day, isoDay, money } from './format';

const D = 86_400_000;

/** Founder mark: their initial in a dark square, their name, and their site (or handle). Mock 7b. */
function Founder({ v }: { v: BookingView }) {
  const f = v.founder;
  return (
    <div className="cbwho">
      <div className="cbmark" aria-hidden="true">
        {(f.name || f.handle).slice(0, 1).toUpperCase()}
      </div>
      <div>
        <div className="cbname">{f.name}</div>
        <div className="mut cbsite">@{f.handle}</div>
      </div>
    </div>
  );
}

/** A quote post: the founder's post it is for, to open and quote. Only the two of them see it. */
function TargetPost({ v }: { v: BookingView }) {
  const { targetUrl, format } = v.booking;
  const t = TARGET[format];
  const { Icon } = FORMAT[format];
  if (!t || !targetUrl) return null;
  return (
    <ul className="cbmust">
      <li>
        <Icon size={16} aria-hidden="true" />
        <span>
          {t.label}
          <a className="cbtarget" href={targetUrl} target="_blank" rel="noopener noreferrer">
            {targetUrl.replace(/^https:\/\//, '')}
          </a>
        </span>
      </li>
    </ul>
  );
}

/** The founder's must-haves: the link to include and the handle to tag (with `keep`, also keep it up). */
function MustHaves({ v, keep = false }: { v: BookingView; keep?: boolean }) {
  const { link, tag } = v.mustHaves;
  if (!link && !tag && !keep) return null;
  return (
    <ul className="cbmust" aria-label="Must-haves">
      {link && (
        <li>
          <LinkSimple size={16} aria-hidden="true" />
          <span>
            Include <b>{link}</b>
          </span>
        </li>
      )}
      {tag && (
        <li>
          <Tag size={16} aria-hidden="true" />
          <span>
            Tag <b>@{tag.replace(/^@/, '')}</b>
          </span>
        </li>
      )}
      {keep && (
        <li>
          <Clock size={16} aria-hidden="true" />
          <span>Keep it up 24 hours. We check it before you are paid.</span>
        </li>
      )}
    </ul>
  );
}

/** Under the answer to an offer made before they were on EarnKit (v7.3): set prices to get more. */
function SetPrices() {
  return (
    <p className="mut bkdn">
      <Link href="/claim">Set your prices and get more offers.</Link>
    </p>
  );
}

function Closed({ title, line, tick = false, children }: { title: string; line: string; tick?: boolean; children?: ReactNode }) {
  return (
    <div className="sheet bkd cb cbc">
      {tick && (
        <div className="tick" aria-hidden="true">
          <Check size={26} weight="bold" />
        </div>
      )}
      <h1 className="bkdt">{title}</h1>
      <p className="mut bkdn">{line}</p>
      {children}
    </div>
  );
}

/**
 * The booking page for the creator (mocks 7 and 8), and read-only for the owner. Server-rendered from
 * viewFor, which has already settled the clocks. While a chain write is in flight: "Confirming on Base"
 * and no buttons.
 */
export function CreatorBooking({ v, now, readOnly = false }: { v: BookingView; now: Date; readOnly?: boolean }) {
  const b = v.booking;
  const f = FORMAT[b.format];
  const who = v.founder.name || `@${v.founder.handle}`;
  const price = money(b.priceCents);
  const total = money(b.totalCents);
  const setPrices = b.unclaimed && !readOnly ? <SetPrices /> : null;

  // Past 10 minutes something is slow: check once a minute, not every few seconds.
  const every = v.confirmingSince && now.getTime() - v.confirmingSince.getTime() > 10 * 60_000 ? 60_000 : 4000;
  if (v.finishing)
    return (
      <div className="sheet bkd cb cbc" aria-live="polite">
        {b.state === 'released' && (
          <div className="tick" aria-hidden="true">
            <Check size={26} weight="bold" />
          </div>
        )}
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
        <AutoRefresh every={every} />
      </div>
    );

  const waiting = (title: string, line: string) => (
    <div className="sheet bkd cb cbc">
      <h1 className="bkdt">{title}</h1>
      <p className="mut bkdn">{line}</p>
      <BookingTrack state={b.state} b={b} />
      {setPrices}
    </div>
  );

  switch (b.state) {
    case 'countered': {
      const c = v.counter;
      return waiting(
        `Waiting for ${who}`,
        `You suggested ${money(c?.priceCents ?? b.priceCents)} · by ${day(c?.dueAt ? new Date(c.dueAt) : (b.preferredAt ?? now))}. They answer by ${b.replyBy ? day(b.replyBy) : 'soon'}.`,
      );
    }
    case 'accepted':
      return waiting(`Waiting for ${who} to pay ${price}`, `By ${b.replyBy ? day(b.replyBy) : 'soon'}. Post once it is paid.`);
    case 'lapsed':
      return <Closed title={statusOf('lapsed').label} line={v.counter && v.counter.answer === null ? `${who} didn't answer your counter. Nothing was charged.` : `${who} didn't pay in time. Nothing was charged.`} />;
    case 'declined':
      return (
        <Closed title={statusOf('declined').label} line="You said no. Nothing was charged.">
          {setPrices}
        </Closed>
      );
    case 'expired':
      return <Closed title={statusOf('expired').label} line={noAnswerLine(b.unclaimed, null)} />;
    case 'cancelled':
      return <Closed title={statusOf('lapsed').label} line={v.counter?.answer === 'refused' ? `${who} passed on your counter. Nothing was charged.` : `${who} took the request back. Nothing was charged.`} />;
    case 'missed':
      return (
        <Closed
          title={statusOf('missed').label}
          line={v.submissionExpired ? "We couldn't confirm your post in time." : `The due date passed, so ${who} gets their ${total} back.`}
        />
      );
    case 'refunded':
      return <Closed title={statusOf('refunded').label} line={`${who} got their ${total} back after a review.`} />;
    case 'released':
      return <Closed tick title={`${price} is yours`} line="Paid in USDC on Base." />;
    case 'flagged':
      return <Closed title={statusOf('flagged').label} line={`${who} flagged a problem. EarnKit reviews it within 2 days.`} />;

    case 'requested': {
      const due = b.preferredAt ?? new Date(now.getTime() + 7 * D);
      return (
        <div className="sheet bkd cb">
          <Founder v={v} />
          <div className="ext cbprice">{price}</div>
          <div className="cbmeta">
            <span className="mut">
              {f.label} · by {day(due)}
            </span>
          </div>
          <TargetPost v={v} />
          <p className="cbbrief">{b.brief}</p>
          <MustHaves v={v} />
          {readOnly ? null : (
            <>
              <CreatorActions
                code={b.code}
                founder={who}
                price={price}
                priceCents={b.priceCents}
                preferredDay={isoDay(due)}
                acceptMinDay={dueDayBounds(now, MIN_DUE_LEAD_MS).min}
                counterMinDay={dueDayBounds(now, COUNTER_DUE_LEAD_MS).min}
                maxDay={dueDayBounds(now).max}
                payoutSaved={v.payoutSaved}
              />
              {b.replyBy && <p className="fnt cbby">Answer by {day(b.replyBy)}.</p>}
            </>
          )}
        </div>
      );
    }

    case 'funded': {
      const due = b.dueAt!;
      return (
        <div className="sheet bkd cb cbc">
          <div className="tick" aria-hidden="true">
            <Check size={26} weight="bold" />
          </div>
          <h1 className="bkdt">{price} is locked</h1>
          <Steps
            items={[
              { key: 'acc', state: 'done', icon: <LockSimple size={19} weight="fill" />, t: statusOf('funded').label },
              { key: 'post', state: 'now', icon: <f.Icon size={19} />, t: 'Post it', d: `by ${day(due)}` },
              { key: 'pay', state: 'next', icon: <Coins size={19} />, t: price, d: 'to you' },
            ]}
          />
          <p className="cbtip">
            <Tag size={17} aria-hidden="true" />
            <span>
              Turn on <b>Paid partnership</b> when you post on X.
            </span>
          </p>
          <TargetPost v={v} />
          <details className="cbdet">
            <summary className="mut">The brief</summary>
            <p>{b.brief}</p>
          </details>
          {b.postSubmittedUrl ? (
            <p className="mut bkdn">Got it. We&apos;ll confirm your post shortly.</p>
          ) : (
            <>
              <MustHaves v={v} keep />
              {b.postRejectReason && (
                <p className="bkerr cberr" role="alert">
                  {b.postRejectReason}
                </p>
              )}
              {!readOnly && <PasteLink code={b.code} />}
            </>
          )}
        </div>
      );
    }

    case 'live': {
      const at = b.flagBy;
      return (
        <div className="sheet bkd cb cbc">
          <div className="tick" aria-hidden="true">
            <Check size={26} weight="bold" />
          </div>
          <h1 className="bkdt">It&apos;s live</h1>
          <Steps
            items={[
              { key: 'acc', state: 'done', icon: <LockSimple size={19} weight="fill" />, t: statusOf('funded').label },
              { key: 'post', state: 'done', icon: <f.Icon size={19} weight="fill" />, t: statusOf('live').label },
              { key: 'pay', state: 'now', icon: <Coins size={19} />, t: price, d: at ? `to you ${day(at)}` : 'to you' },
            ]}
          />
          <p className="mut bkdn">
            {price} comes to you {at ? `on ${day(at)}` : 'soon'}. Keep the post up until then.
          </p>
          {b.liveUrl && /^https:\/\/x\.com\//.test(b.liveUrl) && (
            <div className="bkda">
              <a className="btn ghost sm" href={b.liveUrl} target="_blank" rel="noopener noreferrer">
                See your post <ArrowUpRight size={14} />
              </a>
            </div>
          )}
        </div>
      );
    }
  }
}

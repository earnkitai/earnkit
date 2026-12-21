import { ArrowUpRight, Check, CircleNotch, Coins, HandTap, LinkSimple, LockSimple, Tag } from '@phosphor-icons/react/dist/ssr';
import { finishingLine, type BookingView } from '../../../lib/booking/view';
import { MAX_CHANGE_MS } from '../../../lib/booking/machine';
import { CopyButton } from '../CopyButton';
import { AutoRefresh } from './AutoRefresh';
import { CreatorActions } from './CreatorActions';
import { PasteLink } from './PasteLink';
import { Steps } from './Steps';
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
        <div className="mut cbsite">{f.site ?? `@${f.handle}`}</div>
      </div>
    </div>
  );
}

function Closed({ title, line, tick = false }: { title: string; line: string; tick?: boolean }) {
  return (
    <div className="sheet bkd cb cbc">
      {tick && (
        <div className="tick" aria-hidden="true">
          <Check size={26} weight="bold" />
        </div>
      )}
      <h1 className="bkdt">{title}</h1>
      <p className="mut bkdn">{line}</p>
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
  const goLink = b.goCode ? `earnkit.com/go/${b.goCode}` : null;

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

  switch (b.state) {
    case 'pending':
      return <Closed title="Not paid yet" line="Nothing is held for this booking yet." />;
    case 'abandoned':
      return <Closed title="Never paid" line="This booking was not paid, so there is nothing to do." />;
    case 'declined':
      return <Closed title="Declined" line={`${who} gets their ${total} back.`} />;
    case 'expired':
      return <Closed title="Expired" line={`There was no answer in 48 hours, so ${who} gets their ${total} back.`} />;
    case 'cancelled':
      return <Closed title="Cancelled" line={`The change was not approved, so ${who} gets their ${total} back.`} />;
    case 'missed':
      return (
        <Closed
          title="Missed"
          line={v.submissionExpired ? "We couldn't confirm your post in time." : `The due date passed, so ${who} gets their ${total} back.`}
        />
      );
    case 'refunded':
      return <Closed title="Refunded" line={`${who} got their ${total} back after a review.`} />;
    case 'released':
      return <Closed tick title={`${price} is yours`} line="Paid in USDC on Base." />;
    case 'flagged':
      return <Closed title="Under review" line={`${who} flagged a problem. EarnKit reviews it within 2 days.`} />;

    case 'funded': {
      const due = b.dueAt!;
      return (
        <div className="sheet bkd cb">
          <Founder v={v} />
          <div className="ext cbprice">{price}</div>
          <div className="cbmeta">
            <span className="chipf cbchipf">
              <LockSimple size={13} weight="fill" aria-hidden="true" />
              Funded
            </span>
            <span className="mut">
              {f.label} · by {day(due)}
            </span>
          </div>
          <p className="cbbrief">{b.brief}</p>
          {goLink && (
            <p className="mut cbgol">
              <LinkSimple size={14} aria-hidden="true" /> Put {goLink} in your post.
            </p>
          )}
          {readOnly ? null : (
            <>
              <CreatorActions
                code={b.code}
                founder={who}
                total={total}
                canChange={!b.changeUsed}
                dueDay={isoDay(due)}
                minDay={isoDay(new Date(now.getTime() + D))}
                maxDay={isoDay(new Date(due.getTime() + MAX_CHANGE_MS))}
                price={b.priceCents / 100}
              />
              {b.replyBy && <p className="fnt cbby">Answer by {day(b.replyBy)}.</p>}
            </>
          )}
        </div>
      );
    }

    case 'change_requested': {
      const c = b.change;
      const newDue = c ? new Date(c.dueAt) : null;
      return (
        <div className="sheet bkd cb">
          <Founder v={v} />
          <h1 className="bkdt cbh">Change sent</h1>
          <div className="cbrows">
            <div className="cbrowi">
              <span className="mut">Post by</span>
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
              <span className="mut">Price</span>
              <span>
                {c?.priceCents ? (
                  <>
                    <s className="fnt">{price}</s> <b>{money(c.priceCents)}</b>
                  </>
                ) : (
                  <b>{price}</b>
                )}
              </span>
            </div>
          </div>
          {c?.note && <p className="cbbrief">&ldquo;{c.note}&rdquo;</p>}
          {b.replyBy && (
            <p className="mut bkdn">
              {who} answers by {day(b.replyBy)}. If not, they get their {total} back.
            </p>
          )}
        </div>
      );
    }

    case 'accepted': {
      const due = b.dueAt!;
      return (
        <div className="sheet bkd cb cbc">
          <div className="tick" aria-hidden="true">
            <Check size={26} weight="bold" />
          </div>
          <h1 className="bkdt">Accepted</h1>
          <Steps
            items={[
              { key: 'acc', state: 'done', icon: <HandTap size={19} weight="fill" />, t: 'Accepted' },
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
          {goLink && (
            <div className="cbtip cbgo2">
              <LinkSimple size={17} aria-hidden="true" />
              <span>
                Add your link: <b>{goLink}</b>
              </span>
              {!readOnly && <CopyButton text={`https://${goLink}`} />}
            </div>
          )}
          <details className="cbdet">
            <summary className="mut">The brief</summary>
            <p>{b.brief}</p>
          </details>
          {b.postSubmittedUrl ? (
            <p className="mut bkdn">Got it. We&apos;ll confirm your post shortly.</p>
          ) : (
            <>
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
              { key: 'acc', state: 'done', icon: <HandTap size={19} weight="fill" />, t: 'Accepted' },
              { key: 'post', state: 'done', icon: <f.Icon size={19} weight="fill" />, t: 'Live' },
              { key: 'pay', state: 'now', icon: <Coins size={19} />, t: price, d: at ? `to you ${day(at)}` : 'to you' },
            ]}
          />
          <p className="mut bkdn">
            {price} comes to you {at ? `on ${day(at)}` : 'soon'}, unless {who} flags a problem.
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

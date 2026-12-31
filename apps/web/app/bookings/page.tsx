import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { CreatorAvatar } from '../ui/CreatorAvatar';
import { getSession, getSignedInNav } from '../../lib/auth/session';
import { byDeadline, requestsToYou, yourRequests, type ListedBooking } from '../../lib/booking/list';
import { statusOf } from '../../lib/booking/status';
import { bookAgainHref } from '../ui/booking/FounderView';
import { Day, Says, When } from '../ui/calls/bits';
import { askPath, TOPIC_LABEL } from '../../lib/calls/choices';
import { introsOn } from '../../lib/intros/base';
import { turnLine, type Turn } from '../../lib/calls/says';
import { FORMAT, day, money } from '../ui/booking/format';
import '../ui/activate.css';
import '../ui/creator.css';
import '../ui/booking/booking.css';

export const metadata: Metadata = { title: 'Bookings', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/** Where a call is, in a few words, and the date that matters now. */
function CallLine({ call }: { call: Turn }) {
  const { screen: s, at, first } = call;
  const time = at && <When iso={at} />;
  const until = (iso: string | null) => iso && <> · until <Day iso={iso} /></>;
  switch (s.is) {
    case 'asked': return <>Waiting for an answer{until(s.until)}</>;
    case 'request': return <>New request{until(s.until)}</>;
    case 'suggested': return s.total !== null ? <>{first} suggests {money(s.price)}{until(s.until)}</> : <>You suggested {money(s.price)}{until(s.until)}</>;
    case 'pay': return <>Ready to pay{until(s.until)}</>;
    case 'said_yes': return <>Waiting for the payment{until(s.until)}</>;
    case 'confirming': return <>Confirming the payment</>;
    case 'pick': return <>Paid, no time yet{until(s.until)}</>;
    case 'booked': return <>Call on {time}</>;
    case 'after': return s.saidFine ? <>You said it went fine</> : s.over ? <>How was it? {time}</> : <>Now, {time}</>;
    case 'off': return <>Called off</>;
    case 'waiting': return <>Waiting for {first}&apos;s answer{until(s.until)}</>;
    case 'answer': return <>{s.about === 'had_call' ? `${first} says you already had the call` : `${first} says the call didn't happen`}{until(s.until)}</>;
    case 'review': return <>EarnKit is looking at it</>;
    case 'moving': return s.to === 'paid' ? <>Payment on its way</> : <>Refund on its way</>;
    case 'ended': return s.how === 'paid' ? <>Paid</> : s.how === 'back' ? <>Refunded</> : <>Closed</>;
  }
}

function Rows({ list, label, again }: { list: ListedBooking[]; label: string; again?: boolean }) {
  return (
    <ul className="bklist" aria-label={label}>
      {list.map((b) => {
        // What waits on them says by when, and what happens after.
        const turn = b.needsYou && b.call ? turnLine(b.call) : null;
        return (
        <li key={b.code} className="bkrow">
          <CreatorAvatar name={b.person.name} handle={b.person.handle} url={b.person.avatarUrl} size={36} />
          <Link href={`/b/${b.code}`} className="bkrm" style={{ color: 'inherit', textDecoration: 'none' }}>
            <div className="bkrn">
              {money(b.call?.screen.is === 'suggested' ? b.call.screen.price : b.priceCents)} · {b.call?.topic ? TOPIC_LABEL[b.call.topic] : FORMAT[b.format].label} · {b.person.name}
            </div>
            <div className="mut bkrs">
              {b.call ? (
                turn ? <>{turn.what}{turn.what.endsWith('?') ? '' : '.'} <Says line={turn.line} /></> : <CallLine call={b.call} />
              ) : (
                <>
                  {statusOf(b.state).label}
                  {b.by ? ` · by ${day(b.by)}` : ` · ${day(b.createdAt)}`}
                </>
              )}
            </div>
          </Link>
          {again && b.state === 'released' && (b.format !== 'call' || !introsOn()) && (
            <Link className="btn ghost sm bkagain" href={b.format === 'call' ? askPath(b.person.handle) : bookAgainHref(b.person.handle, b.format, b.code)}>
              {b.format === 'call' ? 'Ask again' : 'Request again'}
            </Link>
          )}
        </li>
        );
      })}
    </ul>
  );
}

/**
 * /bookings: posts and calls together. What needs this person comes first, from either side; then the other requests
 * sent to them, and the others they sent, newest first, each with where it is and its next date.
 */
export default async function BookingsPage() {
  const session = await getSession();
  if (!session) redirect(`/x/start?next=${encodeURIComponent('/bookings')}`);
  const [signedIn, toAll, yoursAll] = await Promise.all([getSignedInNav(), requestsToYou(session.xUserId), yourRequests(session.xUserId)]);
  const needs = [...toAll, ...yoursAll].filter((b) => b.needsYou).sort(byDeadline);
  const toYou = toAll.filter((b) => !b.needsYou);
  const yours = yoursAll.filter((b) => !b.needsYou);

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} active="bookings" />
      <main className="bkpage bkcol">
        <h1 className="ext bkhd">Bookings</h1>
        {needs.length > 0 && (
          <section className="bkrows" aria-labelledby="bk-needs">
            <h2 id="bk-needs">Needs you</h2>
            <Rows list={needs} label="Needs you" />
          </section>
        )}
        {toYou.length > 0 && (
          <section className="bkrows" aria-labelledby="bk-to-you">
            <h2 id="bk-to-you">Requests to you</h2>
            <Rows list={toYou} label="Requests to you" />
          </section>
        )}
        {yours.length > 0 && (
          <section className="bkrows" aria-labelledby="bk-yours">
            <h2 id="bk-yours">Your requests</h2>
            <Rows list={yours} label="Your requests" again />
          </section>
        )}
        {needs.length === 0 && toYou.length === 0 && yours.length === 0 && (
          <div className="sheet bkd cb cbc">
            <p className="mut bkdn">No requests yet.</p>
            <div className="bkda">
              <Link className="btn sm" href="/creators">
                Find creators
              </Link>
              {!signedIn?.live && (
                <Link className="btn ghost sm" href="/creators/join">
                  Get paid to post
                </Link>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

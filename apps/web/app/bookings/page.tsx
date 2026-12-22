import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { CreatorAvatar } from '../ui/CreatorAvatar';
import { getSession, getSignedInNav } from '../../lib/auth/session';
import { requestsToYou, yourRequests, type ListedBooking } from '../../lib/booking/list';
import { statusOf } from '../../lib/booking/status';
import { bookAgainHref } from '../ui/booking/FounderView';
import { FORMAT, day, money } from '../ui/booking/format';
import '../ui/activate.css';
import '../ui/creator.css';
import '../ui/booking/booking.css';

export const metadata: Metadata = { title: 'Bookings', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

function Rows({ list, label, again }: { list: ListedBooking[]; label: string; again: boolean }) {
  return (
    <ul className="bklist" aria-label={label}>
      {list.map((b) => (
        <li key={b.code} className="bkrow">
          <CreatorAvatar name={b.person.name} handle={b.person.handle} url={b.person.avatarUrl} size={36} />
          <Link href={`/b/${b.code}`} className="bkrm" style={{ color: 'inherit', textDecoration: 'none' }}>
            <div className="bkrn">
              {money(b.priceCents)} · {FORMAT[b.format].label} · {b.person.name}
            </div>
            <div className="mut bkrs">
              {statusOf(b.state).label}
              {b.by ? ` · by ${day(b.by)}` : ` · ${day(b.createdAt)}`}
            </div>
          </Link>
          {again && b.state === 'released' && (
            <Link className="btn ghost sm bkagain" href={bookAgainHref(b.person.handle, b.format, b.code)}>
              Request again
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

/** /bookings: requests sent to you, and requests you sent, newest first, each with where it is and its next date. */
export default async function BookingsPage() {
  const session = await getSession();
  if (!session) redirect(`/x/start?next=${encodeURIComponent('/bookings')}`);
  const [signedIn, toYou, yours] = await Promise.all([getSignedInNav(), requestsToYou(session.xUserId), yourRequests(session.xUserId)]);

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} active="bookings" />
      <main className="bkpage bkcol">
        <h1 className="ext bkhd">Bookings</h1>
        {toYou.length > 0 && (
          <section className="bkrows" aria-labelledby="bk-to-you">
            <h2 id="bk-to-you">Requests to you</h2>
            <Rows list={toYou} label="Requests to you" again={false} />
          </section>
        )}
        {yours.length > 0 && (
          <section className="bkrows" aria-labelledby="bk-yours">
            <h2 id="bk-yours">Your requests</h2>
            <Rows list={yours} label="Your requests" again />
          </section>
        )}
        {toYou.length === 0 && yours.length === 0 && (
          <div className="sheet bkd cb cbc">
            <p className="mut bkdn">No requests yet.</p>
            <div className="bkda">
              <Link className="btn sm" href="/creators">
                Find creators
              </Link>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

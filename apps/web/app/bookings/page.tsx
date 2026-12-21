import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { CreatorAvatar } from '../ui/CreatorAvatar';
import { getSession, getSignedInNav } from '../../lib/auth/session';
import { foundersBookings, type ListedBooking } from '../../lib/booking/list';
import { bookAgainHref } from '../ui/booking/FounderView';
import { FORMAT, day, firstName, money } from '../ui/booking/format';
import '../ui/activate.css';
import '../ui/creator.css';
import '../ui/booking/booking.css';

export const metadata: Metadata = { title: 'Bookings', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

function stateLine(b: ListedBooking): string {
  const who = firstName(b.creator.name, b.creator.handle);
  switch (b.state) {
    case 'requested':
      return `Waiting for ${who}`;
    case 'countered':
      return `${who} sent a counter`;
    case 'accepted':
      return 'Accepted, not paid';
    case 'funded':
      return 'Locked';
    case 'lapsed':
      return 'Closed';
    case 'live':
      return 'Live';
    case 'flagged':
      return 'Under review';
    case 'released':
      return 'Paid';
    case 'declined':
      return 'Declined';
    case 'expired':
      return 'Expired';
    case 'cancelled':
      return 'Cancelled';
    case 'missed':
      return 'Missed, money back';
    case 'refunded':
      return 'Refunded';
    default:
      return 'Not paid';
  }
}

/** /bookings: every booking the signed-in founder paid for, newest first, each with where it is. */
export default async function BookingsPage() {
  const session = await getSession();
  if (!session) redirect(`/x/start?next=${encodeURIComponent('/bookings')}`);
  const [signedIn, list] = await Promise.all([getSignedInNav(), foundersBookings(session.xUserId)]);

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} active="bookings" />
      <main className="bkpage bkcol">
        <h1 className="ext bkhd">Bookings</h1>
        {list.length === 0 ? (
          <div className="sheet bkd cb cbc">
            <p className="mut bkdn">No bookings yet.</p>
            <div className="bkda">
              <Link className="btn sm" href="/creators">
                Find creators
              </Link>
            </div>
          </div>
        ) : (
          <ul className="bklist" aria-label="Your bookings">
            {list.map((b) => (
              <li key={b.code} className="bkrow">
                <CreatorAvatar name={b.creator.name} handle={b.creator.handle} url={b.creator.avatarUrl} size={36} />
                <Link href={`/b/${b.code}`} className="bkrm" style={{ color: 'inherit', textDecoration: 'none' }}>
                  <div className="bkrn">
                    {FORMAT[b.format].label} by {b.creator.name}
                  </div>
                  <div className="mut bkrs">
                    {stateLine(b)} · {day(b.createdAt)}
                  </div>
                </Link>
                {b.state === 'released' && (
                  <Link className="btn ghost sm bkagain" href={bookAgainHref(b.creator.handle, b.format, b.code)}>
                    Book again
                  </Link>
                )}
                <div className="ext bkrt">{money(b.totalCents)}</div>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

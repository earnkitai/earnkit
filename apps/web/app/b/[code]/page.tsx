import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Nav } from '../../ui/Nav';
import { getSession, getSignedInNav } from '../../../lib/auth/session';
import { viewFor } from '../../../lib/booking/view';
import { now as clockNow } from '../../../lib/clock';
import { chainConfig } from '../../../lib/chain/config';
import { CreatorBooking } from '../../ui/booking/CreatorBooking';
import { FounderView } from '../../ui/booking/FounderView';
import { Booked } from './booked';
import { Paid } from './paid';
import '../../ui/activate.css';
import '../../ui/creator.css';
import '../../ui/booking/booking.css';

export const metadata: Metadata = { title: 'Booking', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';


function basescan(tx: string | null): string | null {
  if (!tx || !/^0x[0-9a-fA-F]{64}$/.test(tx)) return null;
  return `${chainConfig().chain === 'base' ? 'https://basescan.org' : 'https://sepolia.basescan.org'}/tx/${tx}`;
}

/**
 * /b/<code>. viewFor settles the booking first (the read path), then says who is looking: the creator
 * (mocks 7 and 8; once released, the paid page), the founder (Booked right after paying, mock 6c; then mock 11, and mock 8b for a
 * change to answer), or an owner (the creator's view, read-only). Anyone else gets a 404, whether or not the booking exists.
 */
export default async function BookingPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  if (!/^[a-z2-7]{10}$/.test(code)) notFound();
  const session = await getSession();
  if (!session) redirect(`/x/start?next=${encodeURIComponent(`/b/${code}`)}`);
  const now = clockNow();
  const v = await viewFor(code, session, now);
  if (!v) notFound();
  const b = v.booking;
  const signedIn = await getSignedInNav();

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} active={v.role === 'founder' ? 'bookings' : undefined} />
      <main className="bkpage">
        {v.role === 'creator' && b.state === 'released' && !v.finishing ? (
          <Paid priceCents={b.priceCents} via={v.payoutVia} basescan={basescan(b.captureTx)} />
        ) : v.role !== 'founder' ? (
          <CreatorBooking v={v} now={now} readOnly={v.role === 'owner'} />
        ) : b.state === 'funded' && !b.change && !v.confirming && b.replyBy && b.dueAt ? (
          <Booked
            totalCents={b.totalCents}
            creatorName={v.creator.name}
            creatorHandle={v.creator.handle}
            format={b.format}
            replyBy={b.replyBy}
            dueAt={b.dueAt}
            basescan={basescan(b.authTx)}
          />
        ) : b.state !== 'pending' && b.state !== 'abandoned' ? (
          <FounderView v={v} now={now} />
        ) : (
          <div className="sheet bkd">
            <h1 className="bkdt">{b.state === 'pending' ? 'Waiting for your payment' : 'This booking is closed'}</h1>
            <p className="mut bkdn">{b.state === 'pending' ? 'Nothing was charged yet.' : 'Any money held went back to you.'}</p>
            <div className="bkda">
              <Link className="btn sm" href={`/@${v.creator.handle}`}>
                Back to @{v.creator.handle}
              </Link>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

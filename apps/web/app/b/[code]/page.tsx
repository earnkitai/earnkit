import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { Nav } from '../../ui/Nav';
import { getSession, getSignedInNav } from '../../../lib/auth/session';
import { viewFor, type BookingView } from '../../../lib/booking/view';
import { now as clockNow } from '../../../lib/clock';
import { chainConfig } from '../../../lib/chain/config';
import { CreatorBooking } from '../../ui/booking/CreatorBooking';
import { FounderView, type PayProps } from '../../ui/booking/FounderView';
import { payQuote } from '../../../lib/booking/quote';
import { sql } from '../../../lib/db';
import { Locked } from './locked';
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

/** The money the accepted card shows before Pay: the shared quote (lib/booking/quote.ts). Pay decides again on the server. */
async function payProps(b: BookingView, now: Date): Promise<PayProps> {
  return { chainId: chainConfig().chainId, quote: await payQuote(sql, b.booking, now) };
}

/**
 * /b/<code>. viewFor settles the booking first (the read path), then says who is looking: the creator
 * (mocks 7 and 8; once released, the paid page), the founder (the pay card once accepted, Locked once paid,
 * then mock 11; mock 8b for a counter to answer), or an owner (the creator's view, read-only). Anyone else gets
 * a 404, whether or not the booking exists.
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
  const pay = v.role === 'founder' && b.state === 'accepted' && !v.confirming ? await payProps(v, now) : null;

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} active={v.role === 'founder' ? 'bookings' : undefined} />
      <main className="bkpage">
        {v.role === 'creator' && b.state === 'released' && !v.finishing ? (
          <Paid priceCents={b.priceCents} via={v.payoutVia} basescan={basescan(b.captureTx)} />
        ) : v.role !== 'founder' ? (
          <CreatorBooking v={v} now={now} readOnly={v.role === 'owner'} />
        ) : b.state === 'funded' && !v.confirming && b.dueAt ? (
          <Locked totalCents={b.totalCents} creatorHandle={v.creator.handle} dueAt={b.dueAt} basescan={basescan(b.authTx)} />
        ) : (
          <FounderView v={v} now={now} pay={pay} />
        )}
      </main>
    </div>
  );
}

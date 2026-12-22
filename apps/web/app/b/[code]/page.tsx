import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { Nav } from '../../ui/Nav';
import { getSession, getSignedInNav } from '../../../lib/auth/session';
import { viewFor, type BookingView } from '../../../lib/booking/view';
import { now as clockNow } from '../../../lib/clock';
import { chainConfig } from '../../../lib/chain/config';
import { CreatorBooking } from '../../ui/booking/CreatorBooking';
import { FounderView, type PayProps } from '../../ui/booking/FounderView';
import { feeCents } from '../../../lib/booking/machine';
import { freeFirstUsed } from '../../../lib/booking/store';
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

/**
 * The money the accepted card shows before Pay: a stored, still-signable payment as built, else price + fee
 * as preparePayment would build it now (no fee while the founder's free first booking is unused). Pay
 * decides again on the server.
 */
async function payQuote(b: BookingView, now: Date): Promise<PayProps> {
  const k = b.booking;
  const chainId = chainConfig().chainId;
  const waived = !(await freeFirstUsed(sql, k.founderId, k.id));
  // Same rule as preparePayment: a signable stored payment is kept unless it is free and the free booking is gone.
  if (k.paymentInfo && now.getTime() < k.paymentInfo.preApprovalExpiry * 1000 - 2 * 60_000 && (waived || !k.feeWaived))
    return { chainId, quote: { priceCents: k.priceCents, feeCents: k.feeCents, totalCents: k.totalCents, feeWaived: k.feeWaived } };
  const fee = feeCents(k.priceCents, waived);
  return { chainId, quote: { priceCents: k.priceCents, feeCents: fee, totalCents: k.priceCents + fee, feeWaived: waived } };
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
  const pay = v.role === 'founder' && b.state === 'accepted' && !v.confirming ? await payQuote(v, now) : null;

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

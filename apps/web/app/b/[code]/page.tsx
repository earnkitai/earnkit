import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { Nav } from '../../ui/Nav';
import { getSession, getSignedInNav } from '../../../lib/auth/session';
import { viewFor, type BookingView } from '../../../lib/booking/view';
import { now as clockNow } from '../../../lib/clock';
import { chainConfig } from '../../../lib/chain/config';
import { CreatorBooking } from '../../ui/booking/CreatorBooking';
import { FounderView, type PayProps } from '../../ui/booking/FounderView';
import { TargetPost } from '../../ui/booking/TargetPost';
import { payQuote } from '../../../lib/booking/quote';
import { sql } from '../../../lib/db';
import { Locked } from './locked';
import { Paid } from './paid';
import { publicViewFor, receiptFor } from '../../../lib/booking/public';
import { basescanTx } from '../../../lib/share';
import { money } from '../../../lib/money';
import { siteUrl } from '../../../lib/site';
import { OfferEnded, OfferTeaser } from './teaser';
import { Receipt } from './receipt';
import { CallPage } from './call';
import { paidCallLink } from '../../../lib/calls/profile';
import '../../ui/activate.css';
import '../../ui/creator.css';
import '../../ui/booking/booking.css';

export const dynamic = 'force-dynamic';

const ROBOTS = { index: false, follow: false };

/**
 * Always noindex. A released booking's title is its receipt ("@maya_builds got paid $150 on EarnKit") with
 * the large card (opengraph-image.tsx); anything else says only "Booking", so no offer details leak into a preview.
 */
export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const { code } = await params;
  const r = await receiptFor(code).catch(() => null);
  if (!r) return { title: 'Booking', robots: ROBOTS };
  const title = `@${r.creator.handle} got paid ${money(r.paidCents)} on EarnKit`;
  const path = `/b/${r.code}`;
  const images = [{ url: `${path}/opengraph-image`, width: 1200, height: 630, alt: `@${r.creator.handle}: paid ${money(r.paidCents)}` }];
  return {
    title: { absolute: title },
    robots: ROBOTS,
    openGraph: { type: 'website', siteName: 'EarnKit', url: path, title, images },
    twitter: { card: 'summary_large_image', site: '@EarnKitAI', title, images },
  };
}

const basescan = (tx: string | null) => basescanTx(tx, chainConfig().chain);

/** The money the accepted card shows before Pay: the shared quote (lib/booking/quote.ts). Pay decides again on the server. */
async function payProps(b: BookingView, now: Date): Promise<PayProps> {
  return { chainId: chainConfig().chainId, quote: await payQuote(sql, b.booking, now) };
}

/**
 * /b/<code>. viewFor settles the booking first (the read path), then says who is looking: the creator
 * (mocks 7 and 8; once released, the paid page), the founder (the pay card once accepted, Locked once paid,
 * then mock 11; mock 8b for a counter to answer), or an owner (the creator's view, read-only). Anyone else, signed
 * in or not, gets the public view (publicViewFor: the stored row only, no settle, no brief): the receipt of a
 * released booking, or an offer to someone not on EarnKit; without one, signed out goes to sign-in and signed in gets a 404, whether or not the
 * booking exists. A call (v8.0) has its own page (call.tsx), and this is the one place that asks for the booking link.
 */
export default async function BookingPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ lock?: string | string[] }> }) {
  const [{ code }, sp] = await Promise.all([params, searchParams]);
  if (!/^[a-z2-7]{10}$/.test(code)) notFound();
  const session = await getSession();
  const now = clockNow();
  const v = session ? await viewFor(code, session, now) : null;
  if (!v) return <PublicPage code={code} signedInSession={!!session} now={now} />;
  const b = v.booking;
  const signedIn = await getSignedInNav();
  if (b.format === 'call') return <CallPage v={v} me={session!.xUserId} now={now} signedIn={signedIn} calendar={v.role === 'founder' ? await paidCallLink(code, session!.xUserId, now) : null} />;
  const pay = v.role === 'founder' && b.state === 'accepted' && !v.confirming ? await payProps(v, now) : null;

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} active={v.role === 'founder' ? 'bookings' : undefined} />
      <main className="bkpage">
        {v.role === 'creator' && b.state === 'released' && !v.finishing ? (
          <Paid priceCents={b.priceCents} via={v.payoutVia} basescan={basescan(b.captureTx)} format={b.format} code={b.code} site={siteUrl()} />
        ) : v.role !== 'founder' ? (
          <CreatorBooking v={v} now={now} readOnly={v.role === 'owner'} />
        ) : b.state === 'funded' && !v.confirming && b.dueAt ? (
          <Locked totalCents={b.totalCents} creatorHandle={v.creator.handle} dueAt={b.dueAt} basescan={basescan(b.authTx)}>
            <TargetPost b={b} />
          </Locked>
        ) : (
          <FounderView v={v} now={now} pay={pay} lockMissed={sp.lock === 'no'} />
        )}
      </main>
    </div>
  );
}

/** A visitor who isn't a party: a released booking's receipt, the teaser or "This offer has ended", or (no public view) sign-in or a 404. */
async function PublicPage({ code, signedInSession, now }: { code: string; signedInSession: boolean; now: Date }) {
  const p = await publicViewFor(code, now);
  if (!p) {
    if (!signedInSession) redirect(`/x/start?next=${encodeURIComponent(`/b/${code}`)}`);
    notFound();
  }
  const signedIn = signedInSession ? await getSignedInNav() : undefined;
  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} />
      <main className="bkpage">{p.kind === 'receipt' ? <Receipt r={p} /> : p.kind === 'teaser' ? <OfferTeaser t={p} /> : <OfferEnded />}</main>
    </div>
  );
}

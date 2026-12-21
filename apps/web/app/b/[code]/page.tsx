import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Nav } from '../../ui/Nav';
import { getSession, getSignedInNav } from '../../../lib/auth/session';
import { sql } from '../../../lib/db';
import { getBooking, settle } from '../../../lib/booking/store';
import { chainConfig } from '../../../lib/chain/config';
import { Booked } from './booked';
import '../../ui/activate.css';
import '../../ui/creator.css';

export const metadata: Metadata = { title: 'Booking', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const FUNDED = ['funded', 'change_requested', 'accepted', 'live', 'flagged', 'released'];

function basescan(tx: string | null): string | null {
  if (!tx || !/^0x[0-9a-fA-F]{64}$/.test(tx)) return null;
  return `${chainConfig().chain === 'base' ? 'https://basescan.org' : 'https://sepolia.basescan.org'}/tx/${tx}`;
}

/**
 * v7.1 Task 3: the founder lands here after paying and sees Booked (mock 6c). Task 4 builds the full
 * booking page (creator and owner views). Anyone else gets a 404.
 */
export default async function BookingPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  if (!/^[a-z2-7]{10}$/.test(code)) notFound();
  const session = await getSession();
  if (!session) redirect(`/x/start?next=${encodeURIComponent(`/b/${code}`)}`);
  const found = await getBooking(code);
  if (!found) notFound();
  const [me] = await sql`select id from kit.creators where x_user_id = ${session.xUserId}`;
  if (!me || Number(me.id) !== found.founderId) notFound();
  // The read path: clocks due now apply first. If it can't run, show the row as it is.
  const b = await settle(code).catch(() => found);
  const [c] = await sql`select handle, coalesce(name, handle) as name from kit.creators where id = ${b.creatorId}`;
  const signedIn = await getSignedInNav();

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} />
      <main className="bkpage">
        {FUNDED.includes(b.state) && b.replyBy && b.dueAt ? (
          <Booked
            totalCents={b.totalCents}
            creatorName={c.name as string}
            creatorHandle={c.handle as string}
            format={b.format}
            replyBy={b.replyBy}
            dueAt={b.dueAt}
            basescan={basescan(b.authTx)}
          />
        ) : (
          <div className="sheet bkd">
            <h1 className="bkdt">{b.state === 'pending' ? 'Waiting for your payment' : 'This booking is closed'}</h1>
            <p className="mut bkdn">{b.state === 'pending' ? 'Nothing was charged yet.' : 'Any money held went back to you.'}</p>
            <div className="bkda">
              <Link className="btn sm" href={`/@${c.handle}`}>
                Back to @{c.handle}
              </Link>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { getSession, getSignedInNav } from '../../lib/auth/session';
import { bookingsNeedingOwner, isOwner } from '../../lib/booking/admin';
import { money } from '../ui/booking/format';
import { OwnerButtons } from './OwnerButtons';
import '../ui/activate.css';
import '../ui/creator.css';
import '../ui/booking/booking.css';

export const metadata: Metadata = { title: 'Admin', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const WHY = {
  flagged: 'Flagged',
  tx: 'Transaction waits on you',
  old_payment: 'Old payment still held',
  stuck: 'Stuck for over a day',
  stale_closed: 'Closed, old payment still held',
  overdue: 'Clock overdue',
} as const;

/**
 * /admin: bookings that need the owner. A 404 for everyone not in KIT_OWNER_X_IDS, signed in or not, so
 * nobody learns the page exists. Release and Refund go through act and show only where act allows them now;
 * Mark tx dropped is shown, and allowed, only when the chain shows the tx's nonce slot used and none of its
 * hashes landed (outbox.ts dropEligible). Stuck writes and closed bookings holding an old payment are listed
 * too (Task 6): this page is how the owner hears of them in v7.1.
 */
export default async function AdminPage() {
  const session = await getSession();
  if (!session || !isOwner(session.xUserId)) notFound();
  const [signedIn, items] = await Promise.all([getSignedInNav(), bookingsNeedingOwner()]);

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} />
      <main className="bkpage bkcol">
        <h1 className="ext bkhd">Needs you</h1>
        {items.length === 0 ? (
          <div className="sheet bkd cb cbc">
            <p className="mut bkdn">Nothing needs you.</p>
          </div>
        ) : (
          <ul className="bklist" aria-label="Bookings that need you">
            {items.map((it) => (
              <li key={`${it.code}-${it.why}-${it.nonce ?? ''}`} className="bkrow adrow">
                <div className="bkrm">
                  <div className="bkrn">
                    <Link href={`/b/${it.code}`}>{it.code}</Link> · {WHY[it.why]}
                    {it.why === 'tx' ? ` (${it.op} #${it.nonce})` : ''}
                  </div>
                  <div className="mut bkrs">
                    {money(it.totalCents)} · @{it.founder} booked @{it.creator} · {it.state}
                    {it.note ? ` · ${it.note}` : ''}
                  </div>
                </div>
                <OwnerButtons item={{ code: it.code, why: it.why, nonce: it.nonce, canDrop: it.canDrop, canRelease: it.canRelease, canRefund: it.canRefund }} />
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

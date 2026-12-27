import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { getSession, getSignedInNav } from '../../lib/auth/session';
import { bookingsNeedingOwner, isOwner, openOffersToUnclaimed } from '../../lib/booking/admin';
import { siteUrl } from '../../lib/site';
import { CopyButton } from '../ui/CopyButton';
import { FORMAT, day, money } from '../ui/booking/format';
import { OwnerButtons } from './OwnerButtons';
import '../ui/activate.css';
import '../ui/creator.css';
import '../ui/booking/booking.css';

export const metadata: Metadata = { title: 'Admin', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const WHY = {
  flagged: 'Flagged',
  tx: 'Transaction waits on you',
  stuck: 'Stuck for over a day',
  overdue: 'Clock overdue',
} as const;

/**
 * /admin: bookings that need the owner. A 404 for everyone not in KIT_OWNER_X_IDS, signed in or not, so
 * nobody learns the page exists. Release and Refund go through act and show only where act allows them now;
 * Mark tx dropped is shown, and allowed, only when the chain shows the tx's nonce slot used and none of its
 * hashes landed (outbox.ts dropEligible). Stuck writes and overdue clocks (a payout waiting on X, a missed
 * post the sweep has not closed) are listed too. Below: open offers to people not on EarnKit, each with its
 * link to copy and pass on.
 */
export default async function AdminPage() {
  const session = await getSession();
  if (!session || !isOwner(session.xUserId)) notFound();
  const [signedIn, items, offers] = await Promise.all([getSignedInNav(), bookingsNeedingOwner(), openOffersToUnclaimed()]);
  const site = siteUrl();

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
                  {it.sides?.map((s) => (
                    <div key={s} className="mut bkrs">
                      {s}
                    </div>
                  ))}
                </div>
                <OwnerButtons item={{ code: it.code, why: it.why, nonce: it.nonce, canDrop: it.canDrop, canRelease: it.canRelease, canRefund: it.canRefund }} />
              </li>
            ))}
          </ul>
        )}
        <h2 className="ext bkhd">Open offers</h2>
        {offers.length === 0 ? (
          <div className="sheet bkd cb cbc">
            <p className="mut bkdn">No open offers to people not on EarnKit.</p>
          </div>
        ) : (
          <ul className="bklist" aria-label="Open offers">
            {offers.map((o) => (
              <li key={o.code} className="bkrow adrow">
                <div className="bkrm">
                  <div className="bkrn">
                    <Link href={`/b/${o.code}`}>{o.code}</Link> · {money(o.priceCents)} {FORMAT[o.format].label.toLowerCase()}
                  </div>
                  <div className="mut bkrs">
                    @{o.founder} offers @{o.creator} · answer by {day(o.replyBy)}
                  </div>
                </div>
                <CopyButton text={`${site}/b/${o.code}`} label="Copy link" />
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

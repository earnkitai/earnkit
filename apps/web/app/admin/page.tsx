import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { getSession, getSignedInNav } from '../../lib/auth/session';
import { bookingsNeedingOwner, isOwner, openOffersToUnclaimed } from '../../lib/booking/admin';
import { siteUrl } from '../../lib/site';
import { CopyButton } from '../ui/CopyButton';
import { FORMAT, day, money } from '../ui/booking/format';
import { savedWants } from '../../lib/calls/wants';
import { introsOn } from '../../lib/intros/base';
import { introDesk } from '../../lib/intros/desk';
import { lookOf } from '../../lib/intros/people';
import { unsentCallNotices, WHY_UNSENT } from '../../lib/notify';
import { IntroDeskView } from './IntroDesk';
import { ForgetEmail, OwnerButtons } from './OwnerButtons';
import '../ui/activate.css';
import '../ui/creator.css';
import '../ui/booking/booking.css';
import './desk.css';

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
 * link to copy and pass on. For calls (v8.0): emails that didn't reach someone, and who people looked for and didn't find.
 * While intros are on (v8.1) they come first, and what is empty below them is left out.
 */
export default async function AdminPage() {
  const session = await getSession();
  if (!session || !isOwner(session.xUserId)) notFound();
  const me = session.xUserId;
  const [signedIn, items, offers, unsent, wants, desk] = await Promise.all([getSignedInNav(), bookingsNeedingOwner(), openOffersToUnclaimed(), unsentCallNotices(me), savedWants(me), introsOn() ? introDesk({ xUserId: me }) : null]);
  const looks = desk && Object.fromEntries([...[...desk.ideas, ...desk.matches].map((m) => m.founder), ...desk.people].map((p) => [p.id, lookOf(p)]));
  const site = siteUrl();

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} />
      <main className="bkpage bkcol">
        <h1 className="ext bkhd">Needs you</h1>
        {desk && looks && <IntroDeskView desk={desk} looks={looks} />}
        {desk && items.length > 0 && <h2 className="ext bkhd">Bookings</h2>}
        {desk && !items.length ? null : items.length === 0 ? (
          <div className="sheet bkd cb cbc">
            <p className="mut bkdn">Nothing needs you.</p>
          </div>
        ) : (
          <ul className="bklist" aria-label="Bookings that need you">
            {items.map((it) => (
              <li key={`${it.code}-${it.why}-${it.nonce ?? ''}`} className={`bkrow adrow ${it.sides ? 'adcall' : ''}`}>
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
                <OwnerButtons item={{ code: it.code, why: it.why, nonce: it.nonce, canDrop: it.canDrop, canRelease: it.canRelease, canRefund: it.canRefund, words: it.callPriceCents === undefined ? undefined : { release: `Pay @${it.creator} ${money(it.callPriceCents)}`, refund: `Refund @${it.founder} ${money(it.totalCents)}` } }} />
              </li>
            ))}
          </ul>
        )}
        {(!desk || !!unsent?.length) && <h2 className="ext bkhd">{desk ? 'Emails about calls that didn’t arrive' : "Emails that didn't arrive"}</h2>}
        {desk && !unsent?.length ? null : !unsent?.length ? (
          <div className="sheet bkd cb cbc">
            <p className="mut bkdn">Every call email went out.</p>
          </div>
        ) : (
          <ul className="bklist" aria-label="Emails that didn't arrive">
            {unsent.map((u) => (
              <li key={u.id} className="bkrow adrow">
                <div className="bkrm">
                  <div className="bkrn">
                    <a href={`https://x.com/${u.handle}`} target="_blank" rel="noopener noreferrer">
                      @{u.handle}
                    </a>{' '}
                    · <Link href={`/b/${u.code}`}>{u.code}</Link> · {day(u.at)}
                  </div>
                  <div className="mut bkrs">{u.title}</div>
                  <div className="mut bkrs">
                    {WHY_UNSENT[u.why]}
                    {u.why === 'failed' && ` Tried ${u.tries} ${u.tries === 1 ? 'time' : 'times'}.`}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {(!desk || !!wants?.length) && <h2 className="ext bkhd">Who people looked for</h2>}
        {desk && !wants?.length ? null : !wants?.length ? (
          <div className="sheet bkd cb cbc">
            <p className="mut bkdn">No saved searches yet.</p>
          </div>
        ) : (
          <ul className="bklist" aria-label="Who people looked for">
            {wants.map((w) => (
              <li key={w.wants} className="bkrow adrow">
                <div className="bkrm">
                  <div className="bkrn">{w.wants}</div>
                  <div className="mut bkrs">
                    {w.count === 1 ? 'Once' : `${w.count} times`} · {day(w.lastAt)}
                  </div>
                  {w.emails.map((e) => (
                    <div key={e} className="bkrs">
                      <ForgetEmail email={e} />
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        {(!desk || offers.length > 0) && <h2 className="ext bkhd">Open offers</h2>}
        {desk && !offers.length ? null : offers.length === 0 ? (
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

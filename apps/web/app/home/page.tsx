import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { getSession, getSignedInNav } from '../../lib/auth/session';
import Link from 'next/link';
import { creatorEarnings, creatorHome, creatorNeedsYou } from '../../lib/home';
import { hasUnseen } from '../../lib/notify';
import { now as clockNow } from '../../lib/clock';
import { FORMAT, day, money } from '../ui/booking/format';
import { shortAddress } from '../../lib/payout';
import { siteUrl } from '../../lib/site';
import { TOPICS } from '../../lib/worth/topics';
import { FormatsPanel, RulePanel, WontDoPanel } from './RequestPanels';
import { BioPanel, EmailPanel, PageLink, PayoutPanel, PricesPanel, RefreshButton, TopicsPanel } from './HomePanels';
import '../ui/activate.css';
import './home.css';

export const metadata: Metadata = { title: 'Home', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function CreatorHomePage() {
  const session = await getSession();
  if (!session) redirect('/x/start?next=/home');
  const me = await creatorHome(session.xUserId);
  if (!me) redirect('/x/start?next=/home');
  if (!me.live) redirect('/claim');
  const [earned, needs, unseen, nav] = await Promise.all([creatorEarnings(session.xUserId), creatorNeedsYou(session.xUserId, clockNow()), hasUnseen(session.xUserId), getSignedInNav()]);

  const site = siteUrl();
  const url = `${site}/@${me.handle}`;
  const shown = `${new URL(site).host}/@${me.handle}`;
  const payout = me.payout ? { name: me.payout.name, short: shortAddress(me.payout.address) } : null;

  return (
    <div className="sky page">
      <Nav active="home" signedIn={{ handle: me.handle, avatarUrl: me.avatarUrl, unseen, bookings: nav?.bookings === true }} />
      <main className="hm">
        <div className="hlab mut">Earned</div>
        <div className="htop">
          <div className="ext hearn">{money(earned)}</div>
          <PageLink url={url} label={shown} className="hlinkd" />
        </div>

        <h2 className="hh">Needs you</h2>
        {needs.length === 0 ? (
          <div className="g hcard hempty mut">Nothing yet. Requests show up here.</div>
        ) : (
          <ul className="g hcard hneeds" aria-label="Needs you">
            {needs.map((n) => (
              <li key={n.code}>
                <Link className="hneed" href={`/b/${n.code}`}>
                  <span className="hneedm">
                    <span className="hneedt">
                      {money(n.priceCents)} · {FORMAT[n.format].label}
                    </span>
                    <span className="mut hneeds2">{n.founder}</span>
                  </span>
                  <span className="hneedby">
                    {n.what === 'reply' ? 'Reply' : 'Post'} by {day(n.by)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}

        <BioPanel url={url} shown={shown} />
        <PricesPanel initial={me.prices} />
        <TopicsPanel all={[...TOPICS]} initial={me.topics} />
        <FormatsPanel initial={me.formats} />
        <RulePanel initial={me.rule} />
        <WontDoPanel initial={me.wontDo ?? ''} />
        <PayoutPanel current={payout} askEmail={!me.email} />
        <EmailPanel initial={me.email ?? ''} emailBookings={me.emailBookings} />

        <div className="hacts">
          <RefreshButton />
          <form action="/x/signout" method="post">
            <button type="submit" className="hsignout mut">
              Sign out
            </button>
          </form>
        </div>

        <PageLink url={url} label="Copy my page link" className="hlinkm" />
      </main>
    </div>
  );
}

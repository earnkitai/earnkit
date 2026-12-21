import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { getSession } from '../../lib/auth/session';
import { creatorHome } from '../../lib/home';
import { shortAddress } from '../../lib/payout';
import { siteUrl } from '../../lib/site';
import { TOPICS } from '../../lib/worth/topics';
import { EmailPanel, PageLink, PayoutPanel, PricesPanel, RefreshButton, TopicsPanel } from './HomePanels';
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

  const site = siteUrl();
  const url = `${site}/@${me.handle}`;
  const shown = `${new URL(site).host}/@${me.handle}`;
  const payout = me.payout ? { name: me.payout.name, short: shortAddress(me.payout.address) } : null;

  return (
    <div className="sky page">
      <Nav active="home" signedIn={{ handle: me.handle, avatarUrl: me.avatarUrl }} />
      <main className="hm">
        <div className="hlab mut">Earned</div>
        <div className="htop">
          <div className="ext hearn">$0</div>
          <PageLink url={url} label={shown} className="hlinkd" />
        </div>

        <h2 className="hh">Needs you</h2>
        <div className="g hcard hempty mut">Nothing yet. Bookings show up here.</div>

        <PricesPanel initial={me.prices} />
        <TopicsPanel all={[...TOPICS]} initial={me.topics} />
        <PayoutPanel current={payout} />
        <EmailPanel initial={me.email ?? ''} />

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

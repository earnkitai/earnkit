import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Forgets } from '../ui/Forgets';
import { Nav } from '../ui/Nav';
import { getSession, getSignedInNav } from '../../lib/auth/session';
import Link from 'next/link';
import { creatorEarnings, creatorHome, creatorNeedsYou } from '../../lib/home';
import { callsNeedingYou, byDeadline } from '../../lib/booking/list';
import { priceNow, turnLine } from '../../lib/calls/says';
import { Says } from '../ui/calls/bits';
import { introsOn } from '../../lib/intros/base';
import { hasUnseen } from '../../lib/notify';
import { now as clockNow } from '../../lib/clock';
import { FORMAT, day, money } from '../ui/booking/format';
import { shortAddress } from '../../lib/payout';
import { siteUrl } from '../../lib/site';
import { TOPICS } from '../../lib/worth/topics';
import { FormatsPanel, RulePanel, WontDoPanel } from './RequestPanels';
import { CallsPanel } from './CallsPanel';
import { BioPanel, EmailPanel, PageLink, PayoutPanel, PricesPanel, RefreshButton, TopicsPanel } from './HomePanels';
import '../ui/activate.css';
import './home.css';
import '../ui/calls/calls.css';

export const metadata: Metadata = { title: 'Your page', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function CreatorHomePage() {
  const session = await getSession();
  if (!session) redirect('/x/start?next=/home');
  const me = await creatorHome(session.xUserId);
  if (!me) redirect('/x/start?next=/home');
  // A founder who signed in has no page of their own: what they booked is what they came for.
  if (!me.live) redirect('/bookings');
  const now = clockNow();
  const [earned, postNeeds, calls, unseen, nav] = await Promise.all([creatorEarnings(session.xUserId), creatorNeedsYou(session.xUserId, now), callsNeedingYou(session.xUserId, now), hasUnseen(session.xUserId), getSignedInNav()]);

  const needs = [...postNeeds.map((n) => ({ ...n, turn: null, post: n })), ...calls.map((b) => ({ code: b.code, by: b.by, turn: turnLine(b.call!), priceCents: priceNow(b.call!), post: null }))].sort(byDeadline);

  const site = siteUrl();
  const url = `${site}/@${me.handle}`;
  const shown = `${new URL(site).host}/@${me.handle}`;
  // Someone live for calls only has no post format on: the post settings wait until they add prices.
  const posts = me.formats.length > 0;
  const payout = me.payout ? { name: me.payout.name, short: shortAddress(me.payout.address) } : null;

  return (
    <div className="sky page">
      <Nav active="home" signedIn={{ handle: me.handle, avatarUrl: me.avatarUrl, unseen, bookings: nav?.bookings === true, live: true }} />
      <main className="hm">
        <div className="hlab mut">Earned</div>
        <div className="htop">
          <div className="ext hearn">{money(earned)}</div>
          <PageLink url={url} label={shown} className="hlinkd" />
        </div>

        {!me.email && <EmailPanel initial="" emailBookings={me.emailBookings} />}

        <h2 className="hh">Needs you</h2>
        {needs.length === 0 ? (
          <div className="g hcard hempty mut">Nothing yet. Requests show up here.</div>
        ) : (
          <ul className="g hcard hneeds" aria-label="Needs you">
            {needs.map((n) => (
              <li key={n.code}>
                {!n.post ? (
                  <Link className="hneed" href={`/b/${n.code}`}>
                    <span className="hneedm">
                      <span className="hneedt">{n.turn?.what}</span>
                      <span className="mut hneedw">
                        <Says line={n.turn?.line ?? []} />
                      </span>
                    </span>
                    <span className="hneedt">{money(n.priceCents)}</span>
                  </Link>
                ) : (
                <Link className="hneed" href={`/b/${n.code}`}>
                  <span className="hneedm">
                    <span className="hneedt">
                      {money(n.priceCents)} · {FORMAT[n.post.format].label}
                    </span>
                    <span className="mut hneeds2">{n.post.founder}</span>
                  </span>
                  <span className="hneedby">
                    {n.post.what === 'reply' ? 'Reply' : 'Post'} by {day(n.post.by)}
                  </span>
                </Link>
                )}
              </li>
            ))}
          </ul>
        )}

        {me.call ? <CallsPanel call={me.call} /> : !introsOn() && <CallCard />}

        <BioPanel url={url} shown={shown} />
        {posts && (
          <>
            <PricesPanel initial={me.prices} title={me.call ? 'Your post prices' : undefined} />
            <TopicsPanel all={[...TOPICS]} initial={me.topics} />
            <FormatsPanel initial={me.formats} />
          </>
        )}
        <RulePanel initial={me.rule} />
        {posts && <WontDoPanel initial={me.wontDo ?? ''} />}
        <PayoutPanel current={payout} askEmail={!me.email} />
        {me.email && <EmailPanel initial={me.email} emailBookings={me.emailBookings} />}

        {!posts && (
          <Link href="/claim" className="kalso">
            <span>
              Get paid for <b>posts</b> too
            </span>
            <b>Add prices</b>
          </Link>
        )}

        <div className="hacts">
          {posts && <RefreshButton />}
          <Forgets action="/x/signout" method="post">
            <button type="submit" className="hsignout mut">
              Sign out
            </button>
          </Forgets>
        </div>

        <PageLink url={url} label="Copy my page link" className="hlinkm" />
      </main>
    </div>
  );
}

/** For someone on EarnKit who has no calls yet. Nothing changes until they choose to. */
function CallCard() {
  return (
    <section className="kc kglass kcard" aria-labelledby="h-addcall">
      <h2 id="h-addcall" className="kct">People can now pay to talk to you</h2>
      <p className="mut">Set a price for a 15 minute call. Your post prices stay as they are.</p>
      <Link href="/calls/start" className="btn">
        Add a call price
      </Link>
    </section>
  );
}

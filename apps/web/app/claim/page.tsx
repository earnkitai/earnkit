import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { ClaimForm } from './ClaimForm';
import { getSession } from '../../lib/auth/session';
import { creatorByXUserId } from '../../lib/creator';
import { lookupSelf } from '../../lib/lookup';
import { prices as defaultPrices } from '../../lib/worth/worth';
import '../ui/activate.css';

export const metadata: Metadata = { title: 'Your worth', robots: { index: false, follow: false } };

const PAUSED = 'Lookups are paused right now. Try again soon.';
const usd = (n: number) => `$${n.toLocaleString('en-US')}`;

export default async function ClaimPage() {
  const session = await getSession();
  if (!session) redirect('/x/start?next=/claim');
  const creator = await creatorByXUserId(session.xUserId).catch(() => null);
  if (!creator) redirect('/x/start?next=/claim');
  if (creator.live) redirect('/home');

  const r = await lookupSelf(session.xUserId);
  if (r.kind === 'member') redirect('/home');
  const nav = { handle: creator.handle, avatarUrl: creator.avatarUrl };

  let body: React.ReactNode;
  if (r.kind === 'claimable') {
    body = (
      <>
        <p className="mut ckick">A post from you is worth</p>
        <div className="ext cworth">{usd(r.prices.post)}</div>
        <p className="mut creach">{r.reach.toLocaleString('en-US')} people see a typical post of yours</p>
        <ClaimForm initial={r.prices} />
      </>
    );
  } else if (r.kind === 'too_few_posts') {
    body = (
      <>
        <p className="cmsg">We need 5 recent posts to price you. Set your prices for now.</p>
        <ClaimForm initial={defaultPrices(0)} />
      </>
    );
  } else if (r.kind === 'protected') {
    body = (
      <p className="cmsg">
        Your account is private, so founders can&apos;t see your posts. Make it public on X, then come back.
      </p>
    );
  } else if (r.kind === 'paused') {
    body = (
      <>
        <p className="cmsg">{PAUSED}</p>
        <a href="/claim" className="btn cretry">
          Retry
        </a>
      </>
    );
  } else {
    body = (
      <>
        <p className="cmsg">Our X lookups are busy. Try again in a minute.</p>
        <a href="/claim" className="btn cretry">
          Retry
        </a>
      </>
    );
  }

  return (
    <div className="sky page act">
      <Nav bare signedIn={nav} />
      <main className="claim">{body}</main>
    </div>
  );
}

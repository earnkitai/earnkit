import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { ClaimForm } from './ClaimForm';
import { getSession } from '../../lib/auth/session';
import { creatorByXUserId } from '../../lib/creator';
import { lookupSelf } from '../../lib/lookup';
import '../ui/activate.css';

export const metadata: Metadata = { title: 'Set your prices', robots: { index: false, follow: false } };

const PAUSED = 'Lookups are paused right now. Try again soon.';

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
        <h1 className="ext ctitle">Set your prices</h1>
        <p className="mut creach">{r.reach.toLocaleString('en-US')} people see a typical post of yours</p>
        <ClaimForm />
      </>
    );
  } else if (r.kind === 'too_few_posts') {
    body = (
      <>
        <h1 className="ext ctitle">Set your prices</h1>
        <p className="mut creach">Your views show on your page once you have 5 recent posts.</p>
        <ClaimForm />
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

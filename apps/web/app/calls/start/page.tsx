import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Nav } from '../../ui/Nav';
import { getSession } from '../../../lib/auth/session';
import { creatorByXUserId } from '../../../lib/creator';
import { StartCalls } from './StartCalls';
import '../../ui/calls/calls.css';

export const metadata: Metadata = { title: 'Take calls', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const SIGN_IN = '/x/start?next=/calls/start';

/** The invite link: X sign-in, then four quick steps. Someone who already set up their calls changes them on /home. */
export default async function StartCallsPage() {
  const session = await getSession();
  if (!session) redirect(SIGN_IN);
  const me = await creatorByXUserId(session.xUserId);
  if (!me) redirect(SIGN_IN);
  if (me.calls) redirect('/home#calls');
  return (
    <div className="sky page kc kbare">
      <Nav bare signedIn={{ handle: me.handle, avatarUrl: me.avatarUrl }} />
      <main className="kob">
        <StartCalls who={me.handle} adding={me.live} />
      </main>
    </div>
  );
}

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Check } from '@phosphor-icons/react/dist/ssr';
import { Nav } from '../../ui/Nav';
import { CopyButton } from '../../ui/CopyButton';
import { getSession } from '../../../lib/auth/session';
import { creatorByXUserId } from '../../../lib/creator';
import { emailState } from '../../../lib/home';
import { siteUrl } from '../../../lib/site';
import { LiveEmail } from './LiveEmail';
import '../../ui/calls/calls.css';

export const metadata: Metadata = { title: "You're live for calls", robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function CallsLivePage() {
  const session = await getSession();
  if (!session) redirect('/x/start?next=/calls/live');
  const me = await creatorByXUserId(session.xUserId);
  // Not set up yet: the steps. Turned off: /calls/start sends them on to /home.
  if (me?.calls !== 'on') redirect('/calls/start');

  const emails = await emailState(session.xUserId);
  const site = siteUrl();
  return (
    <div className="sky page kc kbare">
      <Nav bare signedIn={{ handle: me.handle, avatarUrl: me.avatarUrl }} />
      <main className="kmid">
        <div className="kok" aria-hidden="true">
          <Check size={28} weight="bold" />
        </div>
        <h1 className="ext kbig">You&apos;re live</h1>
        <p className="mut klead">Share your link.</p>
        <div className="kglass kshare">
          <span>
            {new URL(site).host}/@{me.handle}
          </span>
          <CopyButton text={`${site}/@${me.handle}`} label="Copy link" className="btn sm" plain />
        </div>
        <LiveEmail saved={emails === 'on' ? (me.email ?? '') : ''} off={emails === 'off'} />
      </main>
    </div>
  );
}

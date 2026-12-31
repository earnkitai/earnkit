import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Check } from '@phosphor-icons/react/dist/ssr';
import { Nav } from '../ui/Nav';
import { CopyButton } from '../ui/CopyButton';
import { getSession } from '../../lib/auth/session';
import { creatorByXUserId } from '../../lib/creator';
import { siteUrl } from '../../lib/site';
import '../ui/activate.css';

export const metadata: Metadata = { title: "You're live", robots: { index: false, follow: false } };

export default async function LivePage() {
  const session = await getSession();
  if (!session) redirect('/x/start?next=/live');
  const creator = await creatorByXUserId(session.xUserId).catch(() => null);
  if (!creator) redirect('/x/start?next=/live');
  if (!creator.live) redirect('/claim');

  const site = siteUrl();
  const pageUrl = `${site}/@${creator.handle}`;
  const shown = `${new URL(site).host}/@${creator.handle}`;
  return (
    <div className="sky page act">
      <Nav bare signedIn={{ handle: creator.handle, avatarUrl: creator.avatarUrl }} />
      <main className="live">
        <div className="tick" aria-hidden="true">
          <Check size={26} weight="bold" />
        </div>
        <h1 className="lh">You&apos;re live</h1>
        <div className="lurl">
          <span className="mut">{shown}</span>
          <CopyButton text={pageUrl} />
        </div>
        <div className="cgrow" />
        <a className="btn lshare" href="/home">
          Go to your page
        </a>
        <a className="llater mut" href={`/@${creator.handle}`}>
          See what founders see
        </a>
      </main>
    </div>
  );
}

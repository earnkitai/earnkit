import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Check } from '@phosphor-icons/react/dist/ssr';
import { Nav } from '../ui/Nav';
import { XGlyph } from '../ui/XGlyph';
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
  const post = (creator.pricePost ?? 20).toLocaleString('en-US');
  const intent = `https://x.com/intent/post?text=${encodeURIComponent(`A post from me is worth $${post}, apparently.\n${pageUrl}`)}`;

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
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className="livecard"
          src={`/u/${creator.handle}/opengraph-image`}
          width={1200}
          height={630}
          alt={`@${creator.handle}: a post is worth $${post}`}
        />
        <div className="cgrow" />
        <a className="btn lshare" href={intent} target="_blank" rel="noopener noreferrer">
          Share on <XGlyph />
        </a>
        <a className="llater mut" href="/home">
          Later
        </a>
      </main>
    </div>
  );
}

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CreatorsHome } from '../../ui/CreatorsHome';
import { pageMeta } from '../../../lib/meta';
import { getSignedInNav } from '../../../lib/auth/session';
import { SITE_CARD_ALT, SITE_CARD_SIZE } from '../../../lib/site';
import { introsOn } from '../../../lib/intros/base';

export const dynamic = 'force-dynamic';
const DESCRIPTION = 'You set your price. Founders book you for posts on X.';
const CARD = { ...SITE_CARD_SIZE, alt: SITE_CARD_ALT };
/** With the card of the creators, as the one of the site is about intros. */
export const metadata: Metadata = {
  ...pageMeta('For creators', DESCRIPTION),
  openGraph: { type: 'website', siteName: 'EarnKit', url: '/creators/join', description: DESCRIPTION, images: [{ url: '/opengraph-image', ...CARD }] },
  twitter: { card: 'summary_large_image', site: '@EarnKitAI', description: DESCRIPTION, images: [{ url: '/twitter-image', ...CARD }] },
};

/** While intros are off this is the home page itself. */
export default async function JoinPage() {
  if (!introsOn()) notFound();
  return <CreatorsHome signedIn={await getSignedInNav()} />;
}

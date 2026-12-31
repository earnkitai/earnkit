import type { Metadata } from 'next';
import { CreatorsHome } from '../../ui/front/CreatorsHome';
import { getSignedInNav } from '../../../lib/auth/session';
import { SITE_CARD_SIZE } from '../../../lib/site';

export const dynamic = 'force-dynamic';
const TITLE = 'Get paid to post on X';
const DESCRIPTION = 'Founders pay you to post about their launch. You keep everything you charge.';
const CARD = { url: '/creators/join/opengraph-image', ...SITE_CARD_SIZE, alt: `EarnKit: ${TITLE}.` };
export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { type: 'website', siteName: 'EarnKit', url: '/creators/join', title: TITLE, description: DESCRIPTION, images: [CARD] },
  twitter: { card: 'summary_large_image', site: '@EarnKitAI', title: TITLE, description: DESCRIPTION, images: [CARD] },
};

/** The page to send a creator. */
export default async function JoinPage() {
  return <CreatorsHome signedIn={await getSignedInNav()} />;
}

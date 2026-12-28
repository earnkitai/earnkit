import { notFound } from 'next/navigation';
import { CreatorsHome } from '../../ui/CreatorsHome';
import { pageMeta } from '../../../lib/meta';
import { getSignedInNav } from '../../../lib/auth/session';
import { introsOn } from '../../../lib/intros/base';

export const dynamic = 'force-dynamic';
export const metadata = pageMeta('For creators', 'You set your price. Founders book you for posts on X.');

/** While intros are off this is the home page itself. */
export default async function JoinPage() {
  if (!introsOn()) notFound();
  return <CreatorsHome signedIn={await getSignedInNav()} />;
}

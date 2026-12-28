import type { Metadata } from 'next';
import { IntrosHome } from './ui/front/IntrosHome';
import { introsMeta } from '../lib/front/meta';
import { getSignedInNav } from '../lib/auth/session';

export const metadata: Metadata = introsMeta();

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The home page is about intros. /x/start and /x/callback send a failed sign-in here with ?signin=failed. */
export default async function Home({ searchParams }: Props) {
  const [signedIn, sp] = await Promise.all([getSignedInNav(), searchParams]);
  return <IntrosHome signedIn={signedIn} signinFailed={sp.signin === 'failed'} />;
}

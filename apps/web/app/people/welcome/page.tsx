import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { CallsHome } from '../../ui/front/CallsHome';
import { getSignedInNav } from '../../../lib/auth/session';
import { callsMeta } from '../../../lib/front/meta';
import { callsHomeOn } from '../../../lib/front/people';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { ...callsMeta(), alternates: { canonical: '/people/welcome' }, robots: { index: false, follow: true } };

/** Where the calls home page waits until enough people take calls. Then it is /, and this address leads there. */
export default async function WelcomePage() {
  if (await callsHomeOn()) redirect('/');
  return <CallsHome signedIn={await getSignedInNav()} signinFailed={false} />;
}

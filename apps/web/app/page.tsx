import type { Metadata } from 'next';
import { connection } from 'next/server';
import { CreatorsHome } from './ui/CreatorsHome';
import { CallsHome } from './ui/front/CallsHome';
import { IntrosHome } from './ui/front/IntrosHome';
import { callsMeta, introsMeta } from '../lib/front/meta';
import { callsHomeOn } from '../lib/front/people';
import { getSignedInNav } from '../lib/auth/session';
import { introsOn } from '../lib/intros/base';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The creators' page has the title, description and card of the site; the other two have their own. */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  if (introsOn()) return introsMeta();
  return (await callsHomeOn()) ? callsMeta() : {};
}

/** About intros once they are on. Until then the page of v8.0. /x/start and /x/callback send a failed sign-in here with ?signin=failed. */
export default async function Home({ searchParams }: Props) {
  const [signedIn, sp] = await Promise.all([getSignedInNav(), searchParams]);
  const signinFailed = sp.signin === 'failed';
  if (introsOn()) return <IntrosHome signedIn={signedIn} signinFailed={signinFailed} />;
  if (await callsHomeOn()) return <CallsHome signedIn={signedIn} signinFailed={signinFailed} />;
  return <CreatorsHome signedIn={signedIn} active="home" signinFailed={signinFailed} />;
}

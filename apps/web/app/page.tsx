import type { Metadata } from 'next';
import { connection } from 'next/server';
import { CallsHome } from './ui/front/CallsHome';
import { FoundersHome } from './ui/front/FoundersHome';
import { IntrosHome } from './ui/front/IntrosHome';
import { callsMeta, introsMeta } from '../lib/front/meta';
import { callsHomeOn } from '../lib/front/people';
import { getSignedInNav } from '../lib/auth/session';
import { introsOn } from '../lib/intros/base';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The founders' page has the title, description and card of the site; the other two have their own. */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  if (introsOn()) return introsMeta();
  return (await callsHomeOn()) ? callsMeta() : {};
}

/** For founders who want creators to post about their launch (v8.2). KIT_INTROS=1 makes it about intros (v8.1), KIT_CALLS_HOME=on about calls (v8.0). /x/start and /x/callback send a failed sign-in here with ?signin=failed. */
export default async function Home({ searchParams }: Props) {
  const [signedIn, sp] = await Promise.all([getSignedInNav(), searchParams]);
  const signinFailed = sp.signin === 'failed';
  if (introsOn()) return <IntrosHome signedIn={signedIn} signinFailed={signinFailed} />;
  if (await callsHomeOn()) return <CallsHome signedIn={signedIn} signinFailed={signinFailed} />;
  return <FoundersHome signedIn={signedIn} signinFailed={signinFailed} />;
}

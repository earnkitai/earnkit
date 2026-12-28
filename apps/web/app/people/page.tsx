import type { Metadata } from 'next';
import { Nav } from '../ui/Nav';
import { Footer } from '../ui/Footer';
import { getSignedInNav } from '../../lib/auth/session';
import { listCallPeople } from '../../lib/calls/list';
import { FindPeople } from './FindPeople';
import '../ui/calls/calls.css';

export const metadata: Metadata = {
  title: 'Find people to talk to',
  description: 'Founders, operators, investors and engineers who take 15 minute video calls. Free to ask.',
  alternates: { canonical: '/people' },
  // Calls are not offered on the site right now (v8.1): the page works for who has the link.
  robots: { index: false, follow: true },
};
export const dynamic = 'force-dynamic';

/** Everyone who takes calls. Opening the page only reads; a search goes through findPeopleAction. */
export default async function PeoplePage() {
  const [signedIn, people] = await Promise.all([getSignedInNav(), listCallPeople()]);
  return (
    <div className="sky page kc">
      <Nav signedIn={signedIn} active="people" />
      <main className="kfind">
        <FindPeople everyone={people} />
      </main>
      <Footer />
    </div>
  );
}

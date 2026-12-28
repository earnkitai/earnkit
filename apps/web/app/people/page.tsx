import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Nav } from '../ui/Nav';
import { Footer } from '../ui/Footer';
import { getSignedInNav } from '../../lib/auth/session';
import { introsOn } from '../../lib/intros/base';
import { listCallPeople } from '../../lib/calls/list';
import { FindPeople } from './FindPeople';
import '../ui/calls/calls.css';

const META: Metadata = {
  title: 'Find people to talk to',
  description: 'Founders, operators, investors and engineers who take 15 minute video calls. Free to ask.',
  alternates: { canonical: '/people' },
};
/** While intros are on, calls are not offered on the site: the page works for who has the link. */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  return introsOn() ? { ...META, robots: { index: false, follow: true } } : META;
}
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

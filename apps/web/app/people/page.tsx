import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { Nav } from '../ui/Nav';
import { Footer } from '../ui/Footer';
import { getSignedInNav } from '../../lib/auth/session';
import { introsOn } from '../../lib/intros/base';
import { listCallPeople } from '../../lib/calls/list';
import { FindPeople } from './FindPeople';
import '../ui/calls/calls.css';

export const metadata: Metadata = {
  title: 'Find people to talk to',
  description: 'Founders, operators, investors and engineers who take 15 minute video calls. Free to ask.',
  alternates: { canonical: '/people' },
};
export const dynamic = 'force-dynamic';

/** Everyone who takes calls. While intros are on, calls are not offered and this leads home. Opening the page only reads; a search goes through findPeopleAction. */
export default async function PeoplePage() {
  await connection();
  if (introsOn()) redirect('/');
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

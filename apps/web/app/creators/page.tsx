import type { Metadata } from 'next';
import { Nav } from '../ui/Nav';
import { Footer } from '../ui/Footer';
import { CreatorSearch } from '../ui/CreatorSearch';
import { getSignedInNav } from '../../lib/auth/session';
import { searchCreators, type CreatorCard } from '../../lib/search';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Find creators | EarnKit' };

export default async function CreatorsPage() {
  const signedIn = await getSignedInNav();
  let initial: CreatorCard[] = [];
  try {
    initial = await searchCreators();
  } catch (e) {
    console.error(`creators page: ${e instanceof Error ? e.message : 'failed'}`);
  }
  return (
    <div className="sky page">
      <Nav active="creators" signedIn={signedIn} />
      <main className="finder">
        <CreatorSearch initial={initial} />
      </main>
      <Footer />
    </div>
  );
}

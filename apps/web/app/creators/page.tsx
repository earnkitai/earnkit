import { Nav } from '../ui/Nav';
import { Footer } from '../ui/Footer';
import { CreatorSearch } from '../ui/CreatorSearch';
import { OfferBox } from '../ui/OfferBox';
import { getSignedInNav } from '../../lib/auth/session';
import { searchCreators, type CreatorCard } from '../../lib/search';
import { pageMeta } from '../../lib/meta';

export const dynamic = 'force-dynamic';
export const metadata = pageMeta('Find creators', 'Creators on X with their reach and prices. Book a post, video or podcast mention, paid on Base.');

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
        <OfferBox />
        <CreatorSearch initial={initial} />
      </main>
      <Footer />
    </div>
  );
}

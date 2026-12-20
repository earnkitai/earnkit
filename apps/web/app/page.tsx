import { Nav } from './ui/Nav';
import { Footer } from './ui/Footer';
import { getSignedInNav } from '../lib/auth/session';

export default async function Home() {
  const signedIn = await getSignedInNav();
  return (
    <div className="sky page">
      <Nav active="home" signedIn={signedIn} />
      <main className="hero">
        <h1 className="ext">Know your worth.</h1>
      </main>
      <Footer />
    </div>
  );
}

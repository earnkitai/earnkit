import { headers } from 'next/headers';
import { Nav } from './ui/Nav';
import { Footer } from './ui/Footer';
import { HandleBox } from './ui/HandleBox';
import { HowItWorks } from './ui/HowItWorks';
import { getSignedInNav } from '../lib/auth/session';

async function siteUrl(): Promise<string> {
  const fixed = process.env.KIT_SITE_URL?.replace(/\/$/, '');
  if (fixed) return fixed;
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3107';
  const proto = h.get('x-forwarded-proto') ?? (/^(localhost|127\.)/.test(host) ? 'http' : 'https');
  return `${proto}://${host}`;
}

export default async function Home() {
  const [signedIn, site] = await Promise.all([getSignedInNav(), siteUrl()]);
  return (
    <div className="sky page home">
      <Nav active="home" signedIn={signedIn} />
      <main>
        <section className="hhero">
          <h1 className="ext">Know your worth.</h1>
          <p className="mut hsub">See what a post from you is worth, then get booked for it.</p>
          <HandleBox id="hero" site={site} label="Look up your worth" />
        </section>
        <HowItWorks />
        <section className="hclose">
          <h2 className="ext">
            Your audience is <br className="dbr" />
            already worth something.
          </h2>
          <p className="mut hsub2">Find out how much, then let founders pay you for it.</p>
          <HandleBox id="closing" site={site} label="Look up your worth again" />
        </section>
      </main>
      <Footer />
    </div>
  );
}

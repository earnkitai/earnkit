import { headers } from 'next/headers';
import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { Nav } from './ui/Nav';
import { Footer } from './ui/Footer';
import { HandleBox } from './ui/HandleBox';
import { HowItWorks } from './ui/HowItWorks';
import { getSignedInNav } from '../lib/auth/session';
import { FOUNDER_LINE_MIN, liveCreatorCount } from '../lib/booking/list';

/** The founder line shows once real creators are on the shelf (owner, 2026-12-21: "otherwise it would look bad"). */
async function founderLine(): Promise<boolean> {
  try {
    return (await liveCreatorCount()) >= FOUNDER_LINE_MIN;
  } catch {
    return false;
  }
}

async function siteUrl(): Promise<string> {
  const fixed = process.env.KIT_SITE_URL?.replace(/\/$/, '');
  if (fixed) return fixed;
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3107';
  const proto = h.get('x-forwarded-proto') ?? (/^(localhost|127\.)/.test(host) ? 'http' : 'https');
  return `${proto}://${host}`;
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function Home({ searchParams }: Props) {
  const [signedIn, site, sp, founders] = await Promise.all([getSignedInNav(), siteUrl(), searchParams, founderLine()]);
  // /x/start and /x/callback send a failed sign-in here with ?signin=failed.
  const signinFailed = sp.signin === 'failed';
  return (
    <div className="sky page home">
      <Nav active="home" signedIn={signedIn} />
      <main>
        <section className="hhero">
          <h1 className="ext">Know your worth.</h1>
          <p className="mut hsub">See what a post from you is worth, then get booked for it.</p>
          {signinFailed && (
            <p className="hfail" role="alert">
              Sign-in didn&apos;t work. Try again.
            </p>
          )}
          <HandleBox id="hero" site={site} label="Look up your worth" />
          {founders && (
            <Link href="/creators" className="hfound">
              Launching something? Book creators on X. <ArrowRight size={14} aria-hidden="true" />
            </Link>
          )}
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

import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { Nav } from './ui/Nav';
import { Footer } from './ui/Footer';
import { HowItWorks } from './ui/HowItWorks';
import { XGlyph } from './ui/XGlyph';
import { CallsHome } from './ui/front/CallsHome';
import { callsMeta } from '../lib/front/meta';
import { callsHomeOn } from '../lib/front/people';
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

/** Signs in with X, then sets prices. */
function ContinueWithX() {
  return (
    <div className="hcta">
      <a href="/x/start?next=/claim" className="btn" aria-label="Continue with X">
        Continue with <XGlyph />
      </a>
    </div>
  );
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The page about calls has its own title, description and card; the other one has the site's. */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  return (await callsHomeOn()) ? callsMeta() : {};
}

export default async function Home({ searchParams }: Props) {
  const [signedIn, sp, calls] = await Promise.all([getSignedInNav(), searchParams, callsHomeOn()]);
  if (calls) return <CallsHome signedIn={signedIn} signinFailed={sp.signin === 'failed'} />;
  const founders = await founderLine();
  // /x/start and /x/callback send a failed sign-in here with ?signin=failed.
  const signinFailed = sp.signin === 'failed';
  return (
    <div className="sky page home">
      <Nav active="home" signedIn={signedIn} />
      <main>
        <section className="hhero">
          <h1 className="ext">You set your price.</h1>
          <p className="mut hsub">Founders book you for posts on X, at your price.</p>
          {signinFailed && (
            <p className="hfail" role="alert">
              Sign-in didn&apos;t work. Try again.
            </p>
          )}
          <ContinueWithX />
          {founders && (
            <Link href="/creators" className="hfound">
              Launching something? Book creators on X. <ArrowRight size={14} aria-hidden="true" />
            </Link>
          )}
        </section>
        <HowItWorks />
        <section className="hclose">
          <h2 className="ext">
            Name your price. <br className="dbr" />
            Get booked for it.
          </h2>
          <p className="mut hsub2">Founders pay the fee. You keep all of your price.</p>
          <ContinueWithX />
        </section>
      </main>
      <Footer />
    </div>
  );
}

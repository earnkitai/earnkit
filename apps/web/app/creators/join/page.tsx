import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { Nav } from '../../ui/Nav';
import { Footer } from '../../ui/Footer';
import { HowItWorks } from '../../ui/HowItWorks';
import { XGlyph } from '../../ui/XGlyph';
import { pageMeta } from '../../../lib/meta';
import { getSignedInNav } from '../../../lib/auth/session';
import { FOUNDER_LINE_MIN, liveCreatorCount } from '../../../lib/booking/list';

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

export const dynamic = 'force-dynamic';
export const metadata = pageMeta('For creators', 'You set your price. Founders book you for posts on X.');

/** For creators who sell posts on X: the quiet extra next to intros. */
export default async function JoinPage() {
  const [signedIn, founders] = await Promise.all([getSignedInNav(), founderLine()]);
  return (
    <div className="sky page home">
      <Nav signedIn={signedIn} />
      <main>
        <section className="hhero">
          <h1 className="ext">You set your price.</h1>
          <p className="mut hsub">Founders book you for posts on X, at your price.</p>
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

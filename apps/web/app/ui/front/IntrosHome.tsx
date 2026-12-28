import type { CSSProperties } from 'react';
import Link from 'next/link';
import { headers } from 'next/headers';
import { NavBar, type SignedIn } from '../NavBar';
import { FootBar } from '../FootBar';
import hero from '../../../public/hero/hero.json';
import { SAMPLE_TOWERS } from './sample-towers';
import { Flight, type TowerPerson } from './Flight';
import './front.css';

const GetIntro = () => (
  <Link href="/intro" className="btn wgo">Get an intro</Link>
);

/**
 * The home page (v8.1): one flight over the city behind everything, and glass cards that come forward over it. The cards
 * are drawn from the same glass and show nobody: no one appears here who isn't real.
 */
export async function IntrosHome({ signedIn, signinFailed }: { signedIn?: SignedIn; signinFailed: boolean }) {
  const still = (await headers()).get('save-data')?.toLowerCase() === 'on';
  // Real people come with sign-up. Until then the towers are bare; the owner's own card shows only on a developer's machine.
  const towers: TowerPerson[] = process.env.NODE_ENV !== 'production' ? SAMPLE_TOWERS : [];
  return (
    <div className={still ? 'page wpage wstill' : 'page wpage'} style={{ '--par': `${hero.phone.w}/${hero.phone.h}` } as CSSProperties}>
      <Flight people={towers} still={still} />
      <NavBar active="intros" signedIn={signedIn} />
      <main className="wmain">
        <section className="whero">
          <div className="wsay">
            <h1 className="ext">Meet the people you&apos;re building for.</h1>
            <p>Talk to people who already want what you make.</p>
            {signinFailed && <p className="wfail" role="alert">Sign-in didn&apos;t work. Try again.</p>}
            <GetIntro />
          </div>
        </section>

        <section className="whow" aria-labelledby="how">
          <h2 className="ext" id="how">How it works</h2>
          <ol className="wthree">
            <li className="wst">
              <div className="wart wpick" aria-hidden="true">
                <span>Startup founders</span><span className="on">Developers</span><span>Online stores</span>
              </div>
              <h3>You say who</h3>
              <p>Tap the people you&apos;d love to talk to.</p>
            </li>
            <li className="wst">
              <div className="wart wjoin" aria-hidden="true">
                <span><i>You build</i>A code review tool</span>
                <b />
                <span><i>They need</i>Faster code reviews</span>
              </div>
              <h3>We find who needs it</h3>
              <p>They say yes before you&apos;re introduced.</p>
            </li>
            <li className="wst">
              <div className="wart wday" aria-hidden="true">
                <i>Tuesday</i>
                <b className="ext">10:00</b>
              </div>
              <h3>You two talk</h3>
              <p>About what you make, with someone who wants it.</p>
            </li>
          </ol>
        </section>

        <section className="wst wend walone">
          <div className="whello">
            <h2 className="ext" id="who">So, who would you love to meet?</h2>
            <GetIntro />
          </div>
        </section>
      </main>
      <FootBar front />
    </div>
  );
}

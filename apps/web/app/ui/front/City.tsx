import type { CSSProperties, ReactNode } from 'react';
import { headers } from 'next/headers';
import type { NavActive, SignedIn } from '../NavBar';
import { Nav } from '../Nav';
import { Footer } from '../Footer';
import hero from '../../../public/hero/hero.json';
import { Flight } from './Flight';
import './front.css';

export type Step = { art: ReactNode; title: string; text: string };
type Props = {
  title: string; text: string; /** The buttons, here and at the end. */ go: ReactNode;
  steps: [Step, Step, Step]; /** A card of its own between the steps and the end. */ more?: ReactNode; end: string; endGo: ReactNode;
  active?: NavActive; signedIn?: SignedIn; signinFailed?: boolean;
};

/** A page over the city (v8.2): one flight behind everything, and glass cards that come forward over it. It shows nobody. */
export async function City({ title, text, go, steps, more, end, endGo, active, signedIn, signinFailed = false }: Props) {
  const still = (await headers()).get('save-data')?.toLowerCase() === 'on';
  return (
    <div className={still ? 'page wpage wstill' : 'page wpage'} style={{ '--par': `${hero.phone.w}/${hero.phone.h}` } as CSSProperties}>
      <Flight still={still} />
      <Nav active={active} signedIn={signedIn} />
      <main className="wmain">
        <section className="whero">
          <div className="wsay">
            <h1 className="ext">{title}</h1>
            <p>{text}</p>
            {signinFailed && <p className="wfail" role="alert">Sign-in didn&apos;t work. Try again.</p>}
            {go}
          </div>
        </section>
        <section className="whow" aria-labelledby="how">
          <h2 className="ext" id="how">How it works</h2>
          <ol className="wthree">
            {steps.map((s) => (
              <li className="wst" key={s.title}>
                {s.art}
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ol>
        </section>
        {more}
        <section className="wst wend walone">
          <div className="whello">
            <h2 className="ext">{end}</h2>
            {endGo}
          </div>
        </section>
      </main>
      <Footer front />
    </div>
  );
}

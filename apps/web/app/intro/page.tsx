import type { Metadata } from 'next';
import type { CSSProperties } from 'react';
import { NavBar } from '../ui/NavBar';
import { getSignedInNav } from '../../lib/auth/session';
import { introsMeta } from '../../lib/front/meta';
import { isMeet } from '../../lib/intro-terms';
import hero from '../../public/hero/hero.json';
import { IntroSteps } from './IntroSteps';
import '../ui/front/front.css';
import './intro.css';

export const metadata: Metadata = {
  title: 'Get an intro',
  description: "Say who you'd love to meet. Asking is free.",
  openGraph: introsMeta().openGraph,
  twitter: introsMeta().twitter,
};

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** One question at a time, on glass over the city. meet: the pill they tapped at the end of the home page. */
export default async function IntroPage({ searchParams }: Props) {
  const [signedIn, sp] = await Promise.all([getSignedInNav(), searchParams]);
  return (
    <div className="page wpage ipage" style={{ '--par': `${hero.phone.w}/${hero.phone.h}` } as CSSProperties}>
      <div className="wfly" aria-hidden="true">
        <div className="wscene">
          <picture>
            <source media="(max-width:760px)" type="image/avif" srcSet={`/hero/${hero.phone.avif}`} />
            <source media="(max-width:760px)" srcSet={`/hero/${hero.phone.jpg}`} />
            <source type="image/avif" srcSet={`/hero/${hero.desktop.avif}`} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/hero/${hero.desktop.jpg}`} alt="" />
          </picture>
        </div>
        <div className="wshade" />
      </div>
      <NavBar active="intros" signedIn={signedIn} />
      <main className="imain">
        <IntroSteps first={isMeet(sp.meet) ? sp.meet : null} />
      </main>
    </div>
  );
}

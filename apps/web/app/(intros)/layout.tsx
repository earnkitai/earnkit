import type { CSSProperties, ReactNode } from 'react';
import { connection } from 'next/server';
import { notFound } from 'next/navigation';
import { Nav } from '../ui/Nav';
import { hereByLink } from '../../lib/intros/who';
import { notMe } from './actions';
import { introsOn } from '../../lib/intros/base';
import hero from '../../public/hero/hero.json';
import '../ui/front/front.css';
import '../intro/intro.css';
import './intros.css';

/** Every page of an intro: one sheet of glass over the city. The city and the bar stay while the pages change. */
export default async function IntrosLayout({ children }: { children: ReactNode }) {
  await connection();
  if (!introsOn()) notFound();
  const here = await hereByLink();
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
      <Nav quiet />
      <main className="imain">
        {here && (
          <form action={notMe} className="ihere">
            <span>Here as {here}</span>
            <button type="submit" className="ilink">Not you?</button>
          </form>
        )}
        {children}
      </main>
    </div>
  );
}

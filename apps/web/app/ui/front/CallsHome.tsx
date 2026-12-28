import type { CSSProperties } from 'react';
import Link from 'next/link';
import { headers } from 'next/headers';
import { VideoCamera } from '@phosphor-icons/react/dist/ssr';
import { CreatorAvatar } from '../CreatorAvatar';
import type { SignedIn } from '../NavBar';
import { Nav } from '../Nav';
import { Footer } from '../Footer';
import { TOPIC_LABEL } from '../../../lib/calls/choices';
import { frontPeople, pickFront } from '../../../lib/front/people';
import hero from '../../../public/hero/hero.json';
import { Flight } from './Flight';
import './front.css';

const SeeWho = () => (
  <Link href="/people" className="btn wgo">See who&apos;s here</Link>
);

/**
 * The home page of calls (v8.0): one flight over the city behind everything, and glass cards that come forward over it.
 * Everyone named on it takes calls right now. With few people there are fewer cards, never a made-up one.
 */
export async function CallsHome({ signedIn, signinFailed }: { signedIn?: SignedIn; signinFailed: boolean }) {
  const [people, head] = await Promise.all([frontPeople(), headers()]);
  const { star, list, towers } = pickFront(people);
  const still = head.get('save-data')?.toLowerCase() === 'on';
  return (
    <div className={still ? 'page wpage wcalls wstill' : 'page wpage wcalls'} style={{ '--par': `${hero.phone.w}/${hero.phone.h}` } as CSSProperties}>
      <Flight calls people={towers.map((p) => ({ name: p.name, photo: p.avatarUrl, role: p.roles }))} still={still} />
      <Nav signedIn={signedIn} />
      <main className="wmain">
        <section className="whero">
          <div className="wsay">
            <h1 className="ext">What you&apos;ve built deserves to be seen.</h1>
            <p>Meet founders, operators and investors who&apos;d like to hear about it.</p>
            {signinFailed && <p className="wfail" role="alert">Sign-in didn&apos;t work. Try again.</p>}
            <SeeWho />
          </div>
        </section>

        <section className="whow" aria-labelledby="how">
          <h2 className="ext" id="how">How it works</h2>
          {list.length > 0 && (
            <div className="wst w1">
              <h3>People worth meeting</h3>
              <ul className="wgc wlist">
                {list.map((p) => (
                  <li key={p.handle}>
                    <Link href={`/@${p.handle}`} className="wrow">
                      <CreatorAvatar name={p.name} handle={p.handle} url={p.avatarUrl} size={52} />
                      <span>
                        <b>{p.name}</b>
                        <i>{p.line}</i>
                      </span>
                      <span className="ext">{p.price}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="w2">
            <div className="wst">
              <h3>Your story, in your words</h3>
              {/* A picture of asking, not a form. */}
              <div className="wgc wpad" aria-hidden="true">
                <div className="wto">
                  {star && <CreatorAvatar name={star.name} handle={star.handle} url={star.avatarUrl} size={40} />}
                  <b>{star ? `Ask ${star.first} for a call` : 'Ask for a call'}</b>
                </div>
                <p>Shiplog turns your commits into a changelog your users read. Can I show you?</p>
                <span className="btn">Send</span>
              </div>
            </div>
            <div className="wst">
              <h3>A real conversation</h3>
              <div className="wgc wpad wtalk" aria-hidden="true">
                <div className="wduo">
                  {star ? <CreatorAvatar name={star.name} handle={star.handle} url={star.avatarUrl} size={76} /> : <span className="wyou"><VideoCamera size={30} /></span>}
                  {star && (
                    <span className="wyou">
                      <svg viewBox="0 0 76 76" width="76" height="76" fill="none">
                        <circle cx="38" cy="31" r="11" fill="#fff" fillOpacity=".85" />
                        <path d="M17 63c2-12 11-18 21-18s19 6 21 18" fill="#fff" fillOpacity=".85" />
                      </svg>
                    </span>
                  )}
                </div>
                <b className="wwhen">Tuesday, 10:00 AM</b>
                <span className="btn">Join the call</span>
              </div>
            </div>
          </div>
        </section>

        <section className={star ? 'wst wend' : 'wst wend walone'}>
          <div className="whello">
            <h2 className="ext">It all starts with hello.</h2>
            <SeeWho />
          </div>
          {star && (
            <Link href={`/@${star.handle}`} className="wgc wcard">
              <span className="wwho">
                <CreatorAvatar name={star.name} handle={star.handle} url={star.avatarUrl} size={64} />
                <span>
                  <b>{star.name}</b>
                  <i>{star.line}</i>
                </span>
              </span>
              <span className="wtags">
                {star.topics.slice(0, 2).map((t) => <span className="wtag" key={t}>{TOPIC_LABEL[t]}</span>)}
              </span>
              <span className="wdeal">
                <span>15 minute call</span>
                <span className="ext">{star.price}</span>
              </span>
            </Link>
          )}
        </section>
      </main>
      <Footer front />
    </div>
  );
}

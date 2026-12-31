import Link from 'next/link';
import type { SignedIn } from '../NavBar';
import { XGlyph } from '../XGlyph';
import { City } from './City';

/** Signs in with X, then sets prices. Somebody whose page is up has done that. */
const Start = ({ live }: { live: boolean }) =>
  live ? <Link href="/home" className="btn wgo">Open your page</Link> : <a href="/x/start?next=/claim" className="btn wgo" aria-label="Continue with X">Continue with <XGlyph /></a>;

/** The page to send a creator (v8.2): /creators/join. */
export function CreatorsHome({ signedIn }: { signedIn?: SignedIn }) {
  const go = <Start live={signedIn?.live === true} />;
  return (
    <City
      active="join"
      signedIn={signedIn}
      title="Get paid to post on X."
      text="Founders pay you to post about their launch."
      go={go}
      steps={[
        {
          art: <div className="wart wpick" aria-hidden="true"><span className="on">Posts</span><span>Videos</span><span>Calls</span></div>,
          title: 'Choose what you offer',
          text: 'And what you charge for it. Change it any time.',
        },
        {
          art: <div className="wart wjoin" aria-hidden="true"><span><i>A founder</i>We launch Tuesday</span><b /><span><i>You</i>I&apos;m in</span></div>,
          title: 'Say yes to the ones you like',
          text: 'Their money is set aside before you post.',
        },
        {
          art: <div className="wart wday" aria-hidden="true"><i>USDC on Base</i><b className="ext">Paid</b></div>,
          title: 'Get paid a day later',
          text: 'You keep everything you charge.',
        },
      ]}
      end="Your next post could be a paid one."
      endGo={go}
    />
  );
}

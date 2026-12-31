import Link from 'next/link';
import type { SignedIn } from '../NavBar';
import { City } from './City';

const Find = () => <Link href="/creators" className="btn wgo">Find creators</Link>;

/** The home page (v8.2): for a founder with something to launch, who is the one who pays. Creators have /creators/join. */
export function FoundersHome({ signedIn, signinFailed }: { signedIn?: SignedIn; signinFailed: boolean }) {
  return (
    <City
      active="home"
      signedIn={signedIn}
      signinFailed={signinFailed}
      title="Get your launch seen on X."
      text="Pay creators to post about what you've built."
      go={<Find />}
      steps={[
        {
          art: <div className="wart wpick" aria-hidden="true"><span>A post</span><span className="on">A quote post</span><span>A video</span></div>,
          title: 'Pick a creator',
          text: 'You see their price and how many people see their posts.',
        },
        {
          art: <div className="wart wjoin" aria-hidden="true"><span><i>You</i>We launch Tuesday</span><b /><span><i>Them</i>I&apos;m in</span></div>,
          title: 'They say yes',
          text: 'Only then do you pay, in USDC on Base.',
        },
        {
          art: <div className="wart wday" aria-hidden="true"><i>Your launch</i><b className="ext">Live</b></div>,
          title: 'It goes live',
          text: 'If the post never goes up, you get everything back.',
        },
      ]}
      more={
        <section className="wst wend wside">
          <div>
            <h2 className="ext">You post on X?</h2>
            <p>Get paid by founders for posts, videos and calls.</p>
          </div>
          <Link href="/creators/join" className="btn wglass">Get paid</Link>
        </section>
      }
      end="So, what are you launching?"
      endGo={<Find />}
    />
  );
}

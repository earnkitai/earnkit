import Link from 'next/link';
import { Wordmark } from './Logo';
import { XGlyph } from './XGlyph';
import { NavMenu } from './NavMenu';

export type NavActive = 'creators' | 'docs' | 'home' | 'bookings';

export function Nav({
  active,
  signedIn,
  bare,
}: {
  active?: NavActive;
  /** Logo and avatar only, for focused screens (claim, you're live). */
  bare?: boolean;
  signedIn?: { handle: string; avatarUrl: string | null };
}) {
  return (
    <nav className="nav" aria-label="Main">
      <div className="l">
        <Link href="/" aria-label="EarnKit home" className="logolink">
          <Wordmark className="logo" width={108} height={20} />
        </Link>
        {!bare && (
          <div className="links">
            <Link href="/creators" className={active === 'creators' ? 'on' : undefined}>Find creators</Link>
            <Link href="/docs" className={active === 'docs' ? 'on' : undefined}>Docs</Link>
          </div>
        )}
      </div>
      <div className="r">
        {signedIn ? (
          <Link href="/home" className="avlink" aria-label={`@${signedIn.handle}`}>
            {signedIn.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={signedIn.avatarUrl} alt="" width={44} height={44} className="av" />
            ) : (
              <span className="av a1" aria-hidden="true">{signedIn.handle.charAt(0).toUpperCase()}</span>
            )}
          </Link>
        ) : (
          <a href="/x/start?next=/home" className="btn navbtn signin">
            Continue with <XGlyph />
          </a>
        )}
        {!bare && <NavMenu />}
      </div>
    </nav>
  );
}

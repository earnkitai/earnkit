import Link from 'next/link';
import { Wordmark } from './Logo';
import { XGlyph } from './XGlyph';
import { NavMenu } from './NavMenu';
import { Avatar } from './Avatar';
import { Bell } from './Bell';

export type NavActive = 'people' | 'creators' | 'docs' | 'home' | 'bookings';

export type SignedIn = { handle: string; avatarUrl: string | null; bookings?: boolean; unseen?: boolean };

/**
 * The bar itself. calls: / is the calls home page, so Find people is the main link and creators move to the menu and the
 * footer. Pages use Nav (Nav.tsx), which works that out; only the error page and the calls home use this directly.
 */
export function NavBar({
  active,
  signedIn,
  bare,
  calls = false,
}: {
  active?: NavActive;
  /** Logo and avatar only, for focused screens (claim, you're live). */
  bare?: boolean;
  /** bookings: they have a paid booking as a founder, so Bookings shows. unseen: the bell's blue dot. */
  signedIn?: SignedIn;
  calls?: boolean;
}) {
  return (
    <nav className="nav" aria-label="Main">
      <div className="l">
        <Link href="/" aria-label="EarnKit home" className="logolink">
          <Wordmark className="logo" width={108} height={20} />
        </Link>
        {!bare && (
          <div className="links">
            {signedIn && <Link href="/home" className={active === 'home' ? 'on' : undefined}>Home</Link>}
            {calls ? (
              <Link href="/people" className={active === 'people' ? 'on' : undefined}>Find people</Link>
            ) : (
              <Link href="/creators" className={active === 'creators' ? 'on' : undefined}>Find creators</Link>
            )}
            {signedIn?.bookings && <Link href="/bookings" className={active === 'bookings' ? 'on' : undefined}>Bookings</Link>}
            <Link href="/docs" className={active === 'docs' ? 'on' : undefined}>Docs</Link>
          </div>
        )}
      </div>
      <div className="r">
        {signedIn && !bare && <Bell unseen={signedIn.unseen === true} />}
        {signedIn ? (
          <Link href="/home" className="avlink" aria-label={`@${signedIn.handle}`}>
            <Avatar url={signedIn.avatarUrl} label={signedIn.handle} size={44} />
          </Link>
        ) : (
          <a href="/x/start?next=/home" className="btn navbtn signin">
            Continue with <XGlyph />
          </a>
        )}
        {!bare && <NavMenu calls={calls} signedIn={!!signedIn} bookings={signedIn?.bookings === true} />}
      </div>
    </nav>
  );
}

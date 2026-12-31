import Link from 'next/link';
import { Wordmark } from './Logo';
import { NavMenu } from './NavMenu';
import { Avatar } from './Avatar';
import { Bell } from './Bell';

export type NavActive = 'intros' | 'people' | 'creators' | 'join' | 'docs' | 'home' | 'bookings';

export type SignedIn = { handle: string; avatarUrl: string | null; bookings?: boolean; unseen?: boolean; /** They have a creator page people can see. */ live?: boolean };
/** intros: they are on, and / is about them. calls: they are off, and / is the calls home page. Neither: / is for founders who want creators. */
export type Site = { intros?: boolean; calls?: boolean; /** Your intros opens something for this browser. */ known?: boolean };
export type NavProps = {
  active?: NavActive;
  /** Logo and avatar only, for focused screens (claim, you're live). */
  bare?: boolean;
  /** The pages of an intro: nothing of the creators' side. */
  quiet?: boolean;
  /** bookings: they have a paid booking as a founder, so Bookings shows. unseen: the bell's blue dot. */
  signedIn?: SignedIn;
};

/** The bar itself. Pages use Nav (Nav.tsx), which knows what the site is about; only the error page uses this directly. */
export function NavBar({ active, signedIn: account, bare, quiet, intros = false, calls = false, known = false }: NavProps & Site) {
  const signedIn = quiet ? undefined : account;
  const main: [NavActive, string, string][] = intros ? [['intros', '/', 'Intros'], ['creators', '/creators', 'Creators']] : calls ? [['people', '/people', 'Find people']] : [['creators', '/creators', 'Find creators'], ...(account?.live ? [] : [['join', '/creators/join', 'For creators'] as [NavActive, string, string]])];
  return (
    <nav className="nav" aria-label="Main">
      <div className="l">
        <Link href="/" aria-label="EarnKit home" className="logolink">
          <Wordmark className="logo" width={108} height={20} />
        </Link>
        {!bare && (
          <div className="links">
            {/* With intros on, their picture opens the same page, and Home next to Intros reads as the same thing twice. */}
            {signedIn && !intros && <Link href="/home" className={active === 'home' ? 'on' : undefined}>Home</Link>}
            {main.map(([key, href, label]) => <Link key={key} href={href} className={active === key ? 'on' : undefined}>{label}</Link>)}
            {signedIn?.bookings && <Link href="/bookings" className={active === 'bookings' ? 'on' : undefined}>Bookings</Link>}
            <Link href="/docs" className={active === 'docs' ? 'on' : undefined}>Docs</Link>
          </div>
        )}
      </div>
      <div className="r">
        {signedIn && !bare && <Bell unseen={signedIn.unseen === true} />}
        {intros && (!bare || !account) && <Link href="/intros" className="signin">{known ? 'Your intros' : 'Sign in'}</Link>}
        {signedIn ? (
          <Link href={intros && !signedIn.live ? '/intros' : '/home'} className="avlink" aria-label={`@${signedIn.handle}`}>
            <Avatar url={signedIn.avatarUrl} label={signedIn.handle} size={44} />
          </Link>
        ) : (
          !intros && (
            <a href="/x/start?next=/home" className="signin">Sign in</a>
          )
        )}
        {!bare && <NavMenu intros={intros} calls={calls} signedIn={!!signedIn} creator={signedIn?.live === true} bookings={signedIn?.bookings === true} known={known} />}
      </div>
    </nav>
  );
}

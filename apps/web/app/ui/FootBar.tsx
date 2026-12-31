import Link from 'next/link';
import { LinkedinLogo } from '@phosphor-icons/react/dist/ssr';
import { Wordmark } from './Logo';
import { XGlyph } from './XGlyph';

/**
 * intros: they are on. calls: / is the calls home page, so taking calls and the creators have a link here. front: over the city, in light, with
 * the short list of links.
 */
export function FootBar({ intros = false, calls = false, front = false }: { intros?: boolean; calls?: boolean; front?: boolean }) {
  return (
    <footer className={['foot', front && 'wfoot', intros && 'fintros'].filter(Boolean).join(' ')}>
      <Wordmark width={86} height={16} />
      <div className="footlinks">
        {!calls && <Link href="/creators/join">For creators</Link>}
        {calls && <Link href="/calls/start">Take calls</Link>}
        {calls && <Link href="/creators">Creators</Link>}
        <Link href="/docs">Docs</Link>
        {!front && <Link href="/brand">Brand</Link>}
        <Link href="/terms">Terms</Link>
        <Link href="/privacy">Privacy</Link>
      </div>
      <div className="footsocial">
        <a href="https://x.com/EarnKitAI" aria-label="EarnKit on X" target="_blank" rel="noopener noreferrer">
          <XGlyph />
        </a>
        <a href="https://www.linkedin.com/company/earnkit" aria-label="EarnKit on LinkedIn" target="_blank" rel="noopener noreferrer">
          <LinkedinLogo weight="fill" size={17} />
        </a>
      </div>
    </footer>
  );
}

import Link from 'next/link';
import { LinkedinLogo } from '@phosphor-icons/react/dist/ssr';
import { Wordmark } from './Logo';
import { XGlyph } from './XGlyph';

export function Footer() {
  return (
    <footer className="foot">
      <Wordmark width={86} height={16} />
      <div className="footlinks">
        <Link href="/docs">Docs</Link>
        <Link href="/brand">Brand</Link>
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

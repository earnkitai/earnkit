import Link from 'next/link';
import type { LookupResult } from '../../lib/lookup';
import { XGlyph } from './XGlyph';
import { Avatar } from './Avatar';
import { rangeLabel, rangeWords } from '../../lib/worth/worth';

const CLAIM = '/x/start?next=/claim';
const num = (n: number) => n.toLocaleString('en-US');

const MESSAGES = {
  too_few_posts: 'Not enough recent posts to price yet.',
  protected: 'This account is private.',
  not_found: 'No X account with that handle.',
  invalid: "That isn't an X handle.",
  paused: 'Lookups are paused right now. Try again soon.',
} as const;

export function inviteHref(handle: string, low: number, high: number, site: string): string {
  const text = `@${handle} your posts are worth ${rangeWords({ low, high })} on EarnKit. Claim it: ${site}/claim`;
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
}

function ResultAvatar({ name, handle, url }: { name: string; handle: string; url: string | null }) {
  return <Avatar url={url} label={name || handle} size={46} className="av rav" fallbackClassName="av a1 rav" />;
}

/** The card under a handle box. `site` is used in the invite post. */
export function WorthResult({ result, site }: { result: LookupResult; site: string }) {
  switch (result.kind) {
    case 'member':
    case 'claimable': {
      const member = result.kind === 'member';
      return (
        <div className="result g">
          <div className="who">
            <ResultAvatar name={result.name} handle={result.handle} url={result.avatarUrl} />
            <div>
              <div className="ext price">${num(result.prices.post)}</div>
              <div className="mut rsub">a post · {num(result.reach)} see a typical one</div>
            </div>
          </div>
          <div className="ract">
            {member ? (
              <Link href={`/@${result.handle}`} className="btn">Book</Link>
            ) : (
              <Link href={CLAIM} className="btn">Claim it with <XGlyph /></Link>
            )}
          </div>
        </div>
      );
    }
    case 'other':
      return (
        <div className="result g two">
          <div className="who">
            <ResultAvatar name={result.name} handle={result.handle} url={result.avatarUrl} />
            <div>
              <div className="ext price range">{rangeLabel(result.range)}</div>
              <div className="mut rsub">a post · not on EarnKit yet</div>
            </div>
          </div>
          <div className="ract">
            <Link href={CLAIM} className="btn">Claim it with <XGlyph /></Link>
            <a
              href={inviteHref(result.handle, result.range.low, result.range.high, site)}
              className="btn ghost"
              target="_blank"
              rel="noopener noreferrer"
            >
              Invite them
            </a>
          </div>
        </div>
      );
    case 'busy':
      return (
        <div className="result g msg">
          <p>
            Lots of lookups today. Try again tomorrow, or{' '}
            <Link href={CLAIM} className="inl">claim yours with <XGlyph /></Link>
          </p>
        </div>
      );
    default:
      return (
        <div className="result g msg">
          <p>{MESSAGES[result.kind]}</p>
        </div>
      );
  }
}

export function WorthSkeleton() {
  return (
    <div className="result g skel" aria-hidden="true">
      <div className="who">
        <span className="av sk skav" />
        <div>
          <span className="sk skl1" />
          <span className="sk skl2" />
        </div>
      </div>
      <span className="sk skbtn" />
    </div>
  );
}

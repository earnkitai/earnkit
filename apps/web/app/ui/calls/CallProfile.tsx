import Link from 'next/link';
import { Intersect, Lightbulb, ChatText, MonitorPlay, User } from '@phosphor-icons/react/dist/ssr';
import type { CreatorPage } from '../../../lib/creator';
import type { PublicCall } from '../../../lib/calls/profile';
import type { CallTopic } from '../../../lib/formats';
import { NOT_FOR_LABEL, ROLE_LABEL, TOPIC_LABEL, TOPIC_LINE, askPath } from '../../../lib/calls/choices';
import { bioLine, FORMATS, formatEngagement } from '../../../lib/creator-page';
import type { RequestRule } from '../../../lib/request-rules';
import { formatReach } from '../../../lib/worth/worth';
import { AudienceLine } from '../AudienceLine';
import { CopyButton } from '../CopyButton';
import { CreatorAvatar } from '../CreatorAvatar';
import { OfferRow } from '../OfferRow';
import { firstName } from '../booking/format';
import './calls.css';

const TOPIC_ICON: Record<CallTopic, typeof User> = { pitch: MonitorPlay, feedback: ChatText, advice: Lightbulb, hiring: User, partnerships: Intersect };

/** Photo, name, handle and bio, and what they are. */
function Head({ c }: { c: CreatorPage }) {
  const bio = bioLine(c.bio);
  return (
    <div className="khead">
      <CreatorAvatar name={c.name} handle={c.handle} url={c.avatarUrl} size={132} />
      <div>
        <h1>
          {c.name}
          {c.verified && <VerifiedMark />}
        </h1>
        <div className="mut kby">
          @{c.handle}
          {bio && ` · ${bio}`}
        </div>
        {c.call && (
          <div className="kroles">
            {c.call.roles.map((r) => (
              <span key={r} className="ktag">{ROLE_LABEL[r]}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function VerifiedMark() {
  return (
    <svg className="kvt" viewBox="0 0 24 24" role="img" aria-label="Verified on X">
      <path
        fill="#1D9BF0"
        d="M22.5 12.5c0-1.6-.9-3-2.1-3.7.1-.4.2-.9.2-1.3 0-2.2-1.7-3.9-3.8-3.9-.5 0-.9.1-1.3.2C14.8 2.5 13.5 1.5 12 1.5s-2.8.9-3.4 2.3c-.4-.1-.9-.2-1.3-.2-2.1 0-3.8 1.7-3.8 3.9 0 .5.1.9.2 1.3C2.4 9.5 1.5 10.9 1.5 12.5c0 1.5.8 2.8 2 3.6v.4c0 2.2 1.7 3.9 3.8 3.9.5 0 .9-.1 1.3-.2.6 1.4 1.9 2.3 3.4 2.3s2.8-.9 3.4-2.3c.4.1.9.2 1.3.2 2.1 0 3.8-1.7 3.8-3.9v-.4c1.2-.8 2-2.1 2-3.6z"
      />
      <path fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M8 12.3l2.7 2.7L16 9.5" />
    </svg>
  );
}

/** Who they take requests from. "1,000+ followers" alone would read as their own number here. */
function openTo(rule: RequestRule): string | null {
  if (rule.kind === 'verified') return 'Open to verified X accounts.';
  return rule.kind === 'min_followers' ? `Open to X accounts with ${rule.min.toLocaleString('en-US')}+ followers.` : null;
}

/** /@handle for someone who takes calls. self: their own page, with their link to copy instead of the ask. */
export function CallProfile({ creator: c, call, site, self }: { creator: CreatorPage; call: PublicCall; site: string; self: boolean }) {
  const price = `$${call.price.toLocaleString('en-US')}`;
  const open = openTo(c.rule);
  return (
    <div className="kgrid">
      <div>
        <Head c={c} />
        {call.followers !== null && (
          <div className="kstat">
            <div className="ext">{formatReach(call.followers)}</div>
            <div className="mut">Followers</div>
          </div>
        )}
      </div>
      <aside className="kside" aria-label="Book a call">
        <div className="kbook">
          <div className={`ext kp ${price.length > 6 ? 'long' : ''}`}>{price}</div>
          <div className="mut">for a 15 minute video call</div>
          {self ? (
            <CopyButton text={`${site}/@${c.handle}`} label="Copy my link" className="btn kwide" plain />
          ) : (
            <Link href={askPath(c.handle)} prefetch={false} className="btn kwide">
              Ask for a call
            </Link>
          )}
          <p className="mut kfree">Free to ask. Pay if {firstName(c.name, c.handle)} says yes.</p>
          {open && <p className="mut kfree">{open}</p>}
        </div>
      </aside>
      <div className="kabout">
        <h2 className="kt">Book me for</h2>
        <div className="offers kglass">
          {call.for.map((t) => {
            const Icon = TOPIC_ICON[t];
            return (
              <div key={t} className="of">
                <div className="ofl">
                  <div className="ic" aria-hidden="true">
                    <Icon size={20} />
                  </div>
                  <div>
                    <div className="oft">{TOPIC_LABEL[t]}</div>
                    <div className="mut ofd">{TOPIC_LINE[t]}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        {call.notFor.length > 0 && (
          <>
            <h2 className="kt">Not for</h2>
            <div className="kpills">
              {call.notFor.map((n) => (
                <span key={n} className="ktag">{NOT_FOR_LABEL[n]}</span>
              ))}
            </div>
          </>
        )}
        {c.formats.length > 0 && <AlsoPosts c={c} />}
      </div>
    </div>
  );
}

/** The one quiet row for their posts. Opened, it has all a founder booking a post saw before, Book included. */
function AlsoPosts({ c }: { c: CreatorPage }) {
  const eng = formatEngagement(c.engagement);
  const from = Math.min(...c.formats.map((f) => c.prices[f]!));
  return (
    <details className="kalso">
      <summary>
        <span>
          Also does <b>paid posts</b>
        </span>
        <b>from ${from.toLocaleString('en-US')}</b>
      </summary>
      {c.reach != null && (
        <p className="mut kseen">
          {formatReach(c.reach)} people see a typical post{eng && `, and ${eng} engage with it`}.
        </p>
      )}
      <AudienceLine input={{ followers: c.followers, typicalReach: c.reach, engagement: c.engagement, reachP90: c.reachP90 }} topics={c.topics} />
      <div className="offers kglass">
        {FORMATS.filter((f) => c.formats.includes(f.key)).map((f) => (
          <OfferRow key={f.key} format={f.key} price={c.prices[f.key]!} href={`/@${c.handle}?book=${f.key}`} />
        ))}
      </div>
      {c.wontDo && <p className="mut cpnote">I don&apos;t do: {c.wontDo}</p>}
    </details>
  );
}

/** /@handle for someone who turned their calls off and does no posts: the page stays up and says so. */
export function CallsOffProfile({ creator: c, self }: { creator: CreatorPage; self: boolean }) {
  return (
    <>
      <Head c={c} />
      <div className="kglass koff">
        <b>Not taking calls right now</b>
        {self ? (
          <Link href="/home#calls" className="btn">
            Change it on Home
          </Link>
        ) : (
          <a href={`https://x.com/${c.handle}`} className="btn ghost" target="_blank" rel="noopener noreferrer">
            See @{c.handle} on X
          </a>
        )}
      </div>
    </>
  );
}

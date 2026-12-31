import Link from 'next/link';
import { Intersect, Lightbulb, ChatText, MonitorPlay, User } from '@phosphor-icons/react/dist/ssr';
import type { CreatorPage } from '../../../lib/creator';
import type { PublicCall } from '../../../lib/calls/profile';
import type { CallTopic } from '../../../lib/formats';
import { NOT_FOR_LABEL, ROLE_LABEL, TOPIC_LABEL, TOPIC_LINE, askPath } from '../../../lib/calls/choices';
import { bioLine } from '../../../lib/creator-page';
import type { RequestRule } from '../../../lib/request-rules';
import { formatReach } from '../../../lib/worth/worth';
import { CopyButton } from '../CopyButton';
import { CreatorAvatar } from '../CreatorAvatar';
import { FORMAT, firstName } from '../booking/format';
import './calls.css';

const TOPIC_ICON: Record<CallTopic, typeof User> = { pitch: MonitorPlay, feedback: ChatText, advice: Lightbulb, hiring: User, partnerships: Intersect };

/** Photo, name, handle and bio, and what they are. */
export function Head({ c }: { c: CreatorPage }) {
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

/** /@handle for someone who only takes calls. self: their own page, with their link to copy instead of the ask. */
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
      </div>
    </div>
  );
}

/** A call as the last row of what they offer, for someone who also posts. */
export function CallRow({ handle, price }: { handle: string; price: number }) {
  const { Icon } = FORMAT.call;
  return (
    <div className="of">
      <div className="ofl">
        <div className="ic" aria-hidden="true">
          <Icon size={20} />
        </div>
        <div>
          <div className="oft">
            <span className="long">15 minute video call</span>
            <span className="short" aria-hidden="true">Call</span>
          </div>
          <div className="mut ofd">Free to ask. You pay if they say yes.</div>
        </div>
      </div>
      <div className="ofr">
        <div className="ext ofp">${price.toLocaleString('en-US')}</div>
        <Link href={askPath(handle)} prefetch={false} className="btn sm ofb" aria-label="Ask for a call">
          Ask
        </Link>
      </div>
    </div>
  );
}

const inWords = (labels: string[]) => labels.map((l) => l.charAt(0).toLowerCase() + l.slice(1)).join(', ');

/** What a call is for and not for, in two quiet lines. */
export function CallFor({ call }: { call: PublicCall }) {
  return (
    <>
      {call.for.length > 0 && <p className="mut cpnote">Calls are for: {inWords(call.for.map((t) => TOPIC_LABEL[t]))}</p>}
      {call.notFor.length > 0 && <p className="mut cpnote cpnext">Not for: {inWords(call.notFor.map((n) => NOT_FOR_LABEL[n]))}</p>}
    </>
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
            Change it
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

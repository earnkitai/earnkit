import Link from 'next/link';
import { ArrowUpRight, ChatCenteredText, Check, HandTap, LockSimple, Microphone, VideoCamera } from '@phosphor-icons/react/dist/ssr';

const FORMAT = {
  post: { label: 'Post', Icon: ChatCenteredText },
  video: { label: 'Video', Icon: VideoCamera },
  podcast: { label: 'Podcast', Icon: Microphone },
} as const;

const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Mock 6c: the founder's view right after paying. Money held, who does what by when, and the promise. */
export function Booked({
  totalCents,
  creatorName,
  creatorHandle,
  format,
  replyBy,
  dueAt,
  basescan,
}: {
  totalCents: number;
  creatorName: string;
  creatorHandle: string;
  format: keyof typeof FORMAT;
  replyBy: Date;
  dueAt: Date;
  basescan: string | null;
}) {
  const first = creatorName.trim().split(/\s+/)[0] || creatorHandle;
  const f = FORMAT[format];
  return (
    <div className="sheet bkd">
      <div className="tick" aria-hidden="true">
        <Check size={26} weight="bold" />
      </div>
      <h1 className="bkdt">Booked</h1>
      <ol className="steps">
        <li className="st done">
          <div className="c" aria-hidden="true">
            <LockSimple size={19} weight="fill" />
          </div>
          <div className="t">{money(totalCents)} held</div>
          <div className="d">on Base</div>
        </li>
        <li className="ln off" aria-hidden="true" />
        <li className="st next">
          <div className="c" aria-hidden="true">
            <HandTap size={19} />
          </div>
          <div className="t">{first} accepts</div>
          <div className="d">by {day(replyBy)}</div>
        </li>
        <li className="ln off" aria-hidden="true" />
        <li className="st next">
          <div className="c" aria-hidden="true">
            <f.Icon size={19} />
          </div>
          <div className="t">{f.label} live</div>
          <div className="d">by {day(dueAt)}</div>
        </li>
      </ol>
      <p className="mut bkdn">If not, it comes back to you.</p>
      <div className="bkda">
        {basescan && (
          <a className="btn ghost sm" href={basescan} target="_blank" rel="noopener noreferrer">
            Basescan <ArrowUpRight size={14} />
          </a>
        )}
        <Link className="btn sm" href={`/@${creatorHandle}`}>
          Done
        </Link>
      </div>
    </div>
  );
}

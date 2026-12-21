import Link from 'next/link';
import { ArrowUpRight, Check, HandTap, LockSimple } from '@phosphor-icons/react/dist/ssr';
import { Steps } from '../../ui/booking/Steps';
import { FORMAT, day, firstName, money } from '../../ui/booking/format';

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
  const f = FORMAT[format];
  return (
    <div className="sheet bkd">
      <div className="tick" aria-hidden="true">
        <Check size={26} weight="bold" />
      </div>
      <h1 className="bkdt">Booked</h1>
      <Steps
        items={[
          { key: 'held', state: 'done', icon: <LockSimple size={19} weight="fill" />, t: `${money(totalCents)} held`, d: 'on Base' },
          { key: 'accept', state: 'next', icon: <HandTap size={19} />, t: `${firstName(creatorName, creatorHandle)} accepts`, d: `by ${day(replyBy)}` },
          { key: 'live', state: 'next', icon: <f.Icon size={19} />, t: `${f.label} live`, d: `by ${day(dueAt)}` },
        ]}
      />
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

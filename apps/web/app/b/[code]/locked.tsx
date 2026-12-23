import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight, LockSimple } from '@phosphor-icons/react/dist/ssr';
import { day, money } from '../../ui/booking/format';

/**
 * The founder's view once paid (funded): the money is locked in escrow on Base, who posts by when, and the
 * promise. Basescan shows our authorize; Done goes back to the creator's page.
 */
export function Locked({ totalCents, creatorHandle, dueAt, basescan, children }: { totalCents: number; creatorHandle: string; dueAt: Date; basescan: string | null; children?: ReactNode }) {
  return (
    <div className="sheet bkd cb cbc">
      <div className="tick" aria-hidden="true">
        <LockSimple size={26} weight="fill" />
      </div>
      <h1 className="bkdt">{money(totalCents)} locked on Base</h1>
      <p className="bkdn fplk">
        @{creatorHandle} posts by {day(dueAt)}
      </p>
      <p className="mut fpby">If not, it comes back to you.</p>
      {children}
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

import Link from 'next/link';
import { ArrowUpRight, Check } from '@phosphor-icons/react/dist/ssr';
import { money } from '../../ui/booking/format';

/**
 * The creator's view of a released booking (Task 6): the money is theirs, where it is, the capture on
 * Basescan, and Done back to creator home. A Base Account payout says so; an own wallet says "your wallet".
 */
export function Paid({ priceCents, via, basescan }: { priceCents: number; via: 'base' | 'wallet' | null; basescan: string | null }) {
  return (
    <div className="sheet bkd cb cbc">
      <div className="tick" aria-hidden="true">
        <Check size={26} weight="bold" />
      </div>
      <h1 className="bkdt">{money(priceCents)} is yours</h1>
      <p className="mut bkdn">{via === 'base' ? 'In your Base Account, as USDC' : 'In your wallet, as USDC'}</p>
      <div className="bkda">
        {basescan && (
          <a className="btn ghost sm" href={basescan} target="_blank" rel="noopener noreferrer">
            Basescan <ArrowUpRight size={14} />
          </a>
        )}
        <Link className="btn sm" href="/home">
          Done
        </Link>
      </div>
    </div>
  );
}

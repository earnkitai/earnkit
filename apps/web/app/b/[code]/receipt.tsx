import { ArrowUpRight } from '@phosphor-icons/react/dist/ssr';
import { CreatorAvatar } from '../../ui/CreatorAvatar';
import { money } from '../../ui/booking/format';
import type { Format } from '../../../lib/booking/machine';
import type { Receipt as ReceiptView } from '../../../lib/booking/public';

const WHAT: Record<Format, string> = { post: 'a post', video: 'a video', podcast: 'a podcast', quote: 'a quote post', reply: 'a reply' };

/**
 * /b/<code> for anyone who isn't a party to a released booking (v7.3): who got paid what, for what, from whom,
 * the post and the capture on Basescan. Only the receipt's allowlisted fields; never the brief.
 */
export function Receipt({ r }: { r: ReceiptView }) {
  return (
    <div className="sheet bkd cb cbc">
      <div className="cbwho">
        <CreatorAvatar name={r.creator.name} handle={r.creator.handle} url={r.creator.avatarUrl} size={40} />
        <div>
          <div className="cbname">{r.creator.name}</div>
          <div className="mut cbsite">@{r.creator.handle}</div>
        </div>
      </div>
      <h1 className="bkdt">{`@${r.creator.handle} got paid ${money(r.paidCents)}`}</h1>
      <p className="mut bkdn">{`for ${WHAT[r.format]} from @${r.founder.handle}`}</p>
      <p className="mut bkdn">Paid in USDC on Base</p>
      <div className="bkda">
        {r.postUrl && (
          <a className="btn ghost sm" href={r.postUrl} target="_blank" rel="noopener noreferrer">
            See the post <ArrowUpRight size={14} />
          </a>
        )}
        {r.basescan && (
          <a className="btn ghost sm" href={r.basescan} target="_blank" rel="noopener noreferrer">
            Basescan <ArrowUpRight size={14} />
          </a>
        )}
      </div>
    </div>
  );
}

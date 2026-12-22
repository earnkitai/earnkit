import Link from 'next/link';
import { CreatorAvatar } from '../../ui/CreatorAvatar';
import { day, money } from '../../ui/booking/format';
import type { PublicView } from '../../../lib/booking/public';

type Teaser = Extract<PublicView, { kind: 'teaser' }>;

/**
 * /b/<code> for anyone who isn't a party to an open offer to someone not on EarnKit (v7.3): who offers what,
 * by when, and sign in as the creator to see the brief and answer. Never the brief or the must-haves.
 */
export function OfferTeaser({ t }: { t: Teaser }) {
  const what = t.format === 'video' ? 'a video' : t.format === 'podcast' ? 'a podcast' : 'a post';
  const next = `/x/start?next=${encodeURIComponent(`/b/${t.code}`)}`;
  return (
    <div className="sheet bkd cb">
      <div className="cbwho">
        <CreatorAvatar name={t.founder.name} handle={t.founder.handle} url={t.founder.avatarUrl} size={40} />
        <div>
          <div className="cbname">{t.founder.name}</div>
          <div className="mut cbsite">@{t.founder.handle}</div>
        </div>
      </div>
      <h1 className="bkdt">{`@${t.founder.handle} offers @${t.creatorHandle} ${money(t.priceCents)} for ${what}`}</h1>
      <div className="cbmeta">
        <span className="mut">{t.preferredAt ? `By ${day(t.preferredAt)}` : null}</span>
      </div>
      <p className="mut bkdn">Paid in USDC on Base once it&apos;s live</p>
      <div className="bkda">
        <Link className="btn cbcta" href={next}>
          {`Sign in with X as @${t.creatorHandle} to see the brief and answer`}
        </Link>
      </div>
    </div>
  );
}

export function OfferEnded() {
  return (
    <div className="sheet bkd cb cbc">
      <h1 className="bkdt">This offer has ended</h1>
    </div>
  );
}

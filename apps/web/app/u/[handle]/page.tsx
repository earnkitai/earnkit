import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Nav } from '../../ui/Nav';
import { Footer } from '../../ui/Footer';
import { JsonLd } from '../../ui/JsonLd';
import { XGlyph } from '../../ui/XGlyph';
import { OfferRow } from '../../ui/OfferRow';
import { BookSheet } from '../../ui/BookSheet';
import { AudienceLine } from '../../ui/AudienceLine';
import { CreatorAvatar } from '../../ui/CreatorAvatar';
import { WorthResult } from '../../ui/WorthResult';
import { getSession, getSignedInNav } from '../../../lib/auth/session';
import { sql } from '../../../lib/db';
import { liveCreatorByHandle, type CreatorPage } from '../../../lib/creator';
import { rangeLabel } from '../../../lib/worth/worth';
import { bioLine, bookFormat, creatorJsonLd, FORMATS, formatEngagement, inviteHref } from '../../../lib/creator-page';
import { canRequest, ruleLine } from '../../../lib/request-rules';
import { DUE_DAYS, dueDayBounds, type Format } from '../../../lib/booking/machine';
import { currentChainId } from '../../../lib/chain/config';
import { now as clockNow } from '../../../lib/clock';
import { normaliseHandle } from '../../../lib/handle';
import { firstBookingFree } from '../../../lib/booking/pay';
import { lookup, type LookupResult } from '../../../lib/lookup';
import { allowColdLookup, clientIp, makeLimiter } from '../../../lib/rate-limit';
import { siteUrl } from '../../../lib/site';
import { formatReach } from '../../../lib/worth/worth';
import '../../ui/creator.css';

export const dynamic = 'force-dynamic';

const CLAIM = '/x/start?next=/claim';
const CARD = { width: 1200, height: 630 };
// Same policy as /api/worth: a non-member page may cost an X read, so crawlers can't drain the budget.
const allow = makeLimiter(20, 60_000);

type Other = Extract<LookupResult, { kind: 'other' }>;
type Resolved =
  | { kind: 'member'; creator: CreatorPage }
  | { kind: 'other'; result: Other }
  | { kind: 'message'; handle: string; result: Exclude<LookupResult, { kind: 'member' | 'claimable' | 'other' }> };

/** Once per request (metadata and page share it). Members come from the DB only; never X. */
const resolve = cache(async (raw: string): Promise<Resolved | null> => {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const handle = normaliseHandle(decoded);
  if (!handle || decoded.replace(/^@/, '').toLowerCase() !== handle) return null;

  const member = await liveCreatorByHandle(handle).catch((e) => {
    console.error(`creator page: ${e instanceof Error ? e.message : 'db failed'}`);
    return undefined;
  });
  if (member) return { kind: 'member', creator: member };
  if (member === undefined) return { kind: 'message', handle, result: { kind: 'busy' } };

  const ip = clientIp(await headers());
  if (!allow(ip)) return { kind: 'message', handle, result: { kind: 'busy' } };
  // Cached answers are free; a cold miss spends one of the IP's daily lookups (shared with /api/worth).
  const r = await lookup(handle, { scope: 'public', allowCold: () => allowColdLookup(ip) });
  switch (r.kind) {
    case 'invalid':
    case 'not_found':
      return null;
    case 'other':
      return { kind: 'other', result: r };
    case 'member':
    case 'claimable': {
      // Went live a moment ago: read it the member way.
      const c = await liveCreatorByHandle(handle).catch(() => null);
      return c ? { kind: 'member', creator: c } : { kind: 'message', handle, result: { kind: 'busy' } };
    }
    default:
      return { kind: 'message', handle, result: r };
  }
});

type Props = { params: Promise<{ handle: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const usd = (n: number) => `$${n.toLocaleString('en-US')}`;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle } = await params;
  const r = await resolve(handle);
  if (!r) return { title: "This page isn't here", robots: { index: false } };
  if (r.kind === 'member') {
    const c = r.creator;
    const path = `/@${c.handle}`;
    const title = `${c.name} (@${c.handle}) on EarnKit: ${usd(c.prices.post)} a post`;
    const description =
      c.reach != null
        ? `${formatReach(c.reach)} people see a typical post. Book a post, video or podcast mention.`
        : 'Book a post, video or podcast mention.';
    const images = [{ url: `${path}/opengraph-image`, ...CARD, alt: `@${c.handle}: ${usd(c.prices.post)} a post` }];
    return {
      title: { absolute: title },
      description,
      alternates: { canonical: path },
      openGraph: { type: 'profile', siteName: 'EarnKit', url: path, title, description, images },
      twitter: { card: 'summary_large_image', site: '@EarnKitAI', title, description, images },
    };
  }
  if (r.kind === 'other') {
    const o = r.result;
    return {
      title: `${o.name} (@${o.handle}): about ${usd(o.range.low)}–${o.range.high.toLocaleString('en-US')} a post`,
      description: `${formatReach(o.reach)} people see a typical post. Not on EarnKit yet.`,
      alternates: { canonical: `/@${o.handle}` },
      robots: { index: false },
    };
  }
  return { title: `@${r.handle}`, alternates: { canonical: `/@${r.handle}` }, robots: { index: false } };
}

export default async function CreatorPageView({ params, searchParams }: Props) {
  const [{ handle }, sp] = await Promise.all([params, searchParams]);
  const r = await resolve(handle);
  if (!r) notFound();
  const signedIn = await getSignedInNav();
  const site = siteUrl();
  const asked = r.kind === 'member' ? bookFormat(sp.book) : null;
  // Only formats the creator has on are offered.
  const book = asked && r.kind === 'member' && r.creator.formats.includes(asked) ? asked : null;
  const briefCode = typeof sp.brief === 'string' ? sp.brief : null;
  const viewer = book && r.kind === 'member' ? await bookViewer(r.creator, book, briefCode) : null;

  return (
    <div className="sky page cp">
      <Nav signedIn={signedIn} />
      <main>
        {r.kind === 'member' && <Member creator={r.creator} site={site} book={book} viewer={viewer} briefCode={briefCode} />}
        {r.kind === 'other' && <Claim o={r.result} site={site} />}
        {r.kind === 'message' && (
          <>
            <div className="cphead">
              <h1>@{r.handle}</h1>
            </div>
            <div className="cpmsg">
              <WorthResult result={r.result} site={site} />
            </div>
          </>
        )}
      </main>
      <Footer />
    </div>
  );
}

/** Who opens the request sheet: null when signed out; self on their own page; ruleError when the creator's rule turns them away. */
type Viewer = {
  self: boolean;
  email: string | null;
  firstFree: boolean;
  ruleError: string | null;
  mustTag: string;
  dates: { start: string; min: string; max: string };
  /** Request again: the brief and must-haves of the founder's own released booking (else null). */
  prefill: { brief: string; link: string | null; tag: string | null } | null;
};

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The signed-in person requesting. firstFree: no booking of theirs ever reached funded (decided again at pay time).
 * The rule check here only decides what to show; createRequest checks it again on the server.
 */
async function bookViewer(creator: CreatorPage, format: Format, briefCode: string | null): Promise<Viewer | null> {
  const s = await getSession();
  if (!s) return null;
  const now = clockNow();
  const day = 24 * 3600_000;
  // Exactly the days createRequest accepts (a picked day is the end of that day in UTC).
  const dates = { start: ymd(new Date(now.getTime() + DUE_DAYS[format] * day)), ...dueDayBounds(now) };
  try {
    const [me] = await sql`select handle_lc, email, x_followers, x_verified from kit.creators where x_user_id = ${s.xUserId}`;
    const self = me?.handle_lc === creator.handle.toLowerCase();
    const check = canRequest(
      {
        followers: me?.x_followers == null ? null : Number(me.x_followers),
        verified: me?.x_verified == null ? null : me.x_verified === true,
      },
      creator.rule,
      creator.handle,
    );
    // Only the founder's own released booking with this creator and format prefills; anything else is an empty sheet.
    let prefill: Viewer['prefill'] = null;
    if (!self && briefCode && /^[a-z2-7]{10}$/.test(briefCode)) {
      const [pb] = await sql`
        select b.brief, b.link, b.must_tag from kit.bookings b
        join kit.creators f on f.id = b.founder_id join kit.creators c on c.id = b.creator_id
        where b.code = ${briefCode} and b.chain_id = ${currentChainId()} and b.state = 'released' and b.format = ${format}
          and f.x_user_id = ${s.xUserId} and c.handle_lc = ${creator.handle.toLowerCase()} limit 1`;
      if (pb) prefill = { brief: String(pb.brief), link: (pb.link as string | null) ?? null, tag: (pb.must_tag as string | null) ?? null };
    }
    return {
      prefill,
      self,
      email: (me?.email as string | null) ?? null,
      firstFree: await firstBookingFree(s.xUserId),
      ruleError: 'error' in check ? check.error : null,
      mustTag: s.handle,
      dates,
    };
  } catch {
    return {
      self: s.handle.toLowerCase() === creator.handle.toLowerCase(),
      email: null,
      firstFree: false,
      ruleError: null,
      mustTag: s.handle,
      dates,
      prefill: null,
    };
  }
}

function Member({
  creator: c,
  site,
  book,
  viewer,
  briefCode,
}: {
  creator: CreatorPage;
  site: string;
  book: ReturnType<typeof bookFormat>;
  viewer: Viewer | null;
  briefCode: string | null;
}) {
  const bio = bioLine(c.bio);
  const eng = formatEngagement(c.engagement);
  return (
    <>
      <JsonLd data={creatorJsonLd(c, site)} />
      <div className="cphead">
        <CreatorAvatar name={c.name} handle={c.handle} url={c.avatarUrl} size={80} />
        <div>
          <h1>{c.name}</h1>
          <div className="mut cpsub">
            @{c.handle}
            {bio && <span className="bio"> · {bio}</span>}
          </div>
        </div>
      </div>
      {(c.reach != null || eng) && (
        <div className="cpstats">
          {c.reach != null && (
            <div>
              <div className="ext cpn">{formatReach(c.reach)}</div>
              <div className="mut cpl">See a typical post</div>
            </div>
          )}
          {eng && (
            <div>
              <div className="ext cpn">{eng}</div>
              <div className="mut cpl">
                <span className="long">Engage with it</span>
                <span className="short" aria-hidden="true">Engage</span>
              </div>
            </div>
          )}
        </div>
      )}
      <AudienceLine input={{ followers: c.followers, typicalReach: c.reach, engagement: c.engagement, reachP90: c.reachP90 }} topics={c.topics} />
      <div className="offers g">
        {FORMATS.filter((f) => c.formats.includes(f.key)).map((f) => (
          <OfferRow key={f.key} format={f.key} price={c.prices[f.key]} href={`/@${c.handle}?book=${f.key}`} />
        ))}
      </div>
      {(c.wontDo || ruleLine(c.rule)) && (
        <p className="mut cpnote">
          {ruleLine(c.rule)}
          {c.wontDo && ruleLine(c.rule) ? ' · ' : ''}
          {c.wontDo && <>I don&apos;t do: {c.wontDo}</>}
        </p>
      )}
      {book && <BookSheet creator={c} format={book} viewer={viewer} briefCode={briefCode} />}
    </>
  );
}

function Claim({ o, site }: { o: Other; site: string }) {
  return (
    <>
      <div className="cphead">
        <CreatorAvatar name={o.name} handle={o.handle} url={o.avatarUrl} size={80} />
        <div>
          <h1>{o.name}</h1>
          <div className="mut cpsub">@{o.handle}</div>
        </div>
      </div>
      <div className="claimcard g">
        <div className="ext crange">
          {rangeLabel(o.range)}
        </div>
        <div className="mut crsub">a post · not on EarnKit yet</div>
        <div className="cracts">
          <Link href={CLAIM} className="btn">
            Claim it with <XGlyph />
          </Link>
          <a href={inviteHref(o.handle, o.range.low, o.range.high, site)} className="btn ghost" target="_blank" rel="noopener noreferrer">
            Invite them
          </a>
        </div>
      </div>
    </>
  );
}

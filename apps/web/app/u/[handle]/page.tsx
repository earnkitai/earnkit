import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Nav } from '../../ui/Nav';
import { Footer } from '../../ui/Footer';
import { JsonLd } from '../../ui/JsonLd';
import { OfferRow } from '../../ui/OfferRow';
import { BookSheet } from '../../ui/BookSheet';
import { CallFor, CallProfile, CallRow, CallsOffProfile, Head } from '../../ui/calls/CallProfile';
import { AudienceLine } from '../../ui/AudienceLine';
import { CopyButton } from '../../ui/CopyButton';
import { CreatorAvatar } from '../../ui/CreatorAvatar';
import { getSession, getSignedInNav } from '../../../lib/auth/session';
import { sql } from '../../../lib/db';
import { liveCreatorByHandle, type CreatorPage } from '../../../lib/creator';
import { bioLine, bookFormat, creatorJsonLd, FORMATS, formatEngagement, pageKind, offered } from '../../../lib/creator-page';
import { introsOn } from '../../../lib/intros/base';
import { canRequest, ruleLine } from '../../../lib/request-rules';
import { DUE_DAYS, dueDayBounds } from '../../../lib/booking/machine';
import { SOLD_WORDS, UNCLAIMED_FORMATS, type SaleFormat } from '../../../lib/formats';
import { requestAgain, type Prefill } from '../../../lib/booking/request';
import { now as clockNow } from '../../../lib/clock';
import { normaliseHandle } from '../../../lib/handle';
import { firstBookingFree } from '../../../lib/booking/pay';
import { offerTarget, REFUSAL, type OfferTarget } from '../../../lib/offer-target';
import { allowColdLookup, clientIp, makeLimiter } from '../../../lib/rate-limit';
import { siteUrl } from '../../../lib/site';
import { formatReach } from '../../../lib/worth/worth';
import '../../ui/creator.css';

export const dynamic = 'force-dynamic';

const CLAIM = '/x/start?next=/claim';
const CARD = { width: 1200, height: 630 };
// A non-member page may cost an X read, so crawlers can't drain the budget.
const allow = makeLimiter(20, 60_000);

type Unclaimed = Extract<OfferTarget, { kind: 'unclaimed' }>;
type Resolved =
  | { kind: 'member'; creator: CreatorPage }
  | { kind: 'unclaimed'; target: Unclaimed }
  | { kind: 'message'; handle: string; text: string };

/**
 * Once per request (metadata and page share it). Members come from the DB only; never X. Anyone else is the
 * offer target (v7.3): a public X account not on EarnKit is unclaimed; private, busy and paused are a message;
 * invalid and unknown are a 404 (the /creators box words them).
 */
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
  if (member) return { kind: 'member', creator: offered(member, !introsOn()) };
  const busy: Resolved = { kind: 'message', handle, text: REFUSAL.busy(handle) };
  if (member === undefined) return busy;

  const ip = clientIp(await headers());
  if (!allow(ip)) return busy;
  // Cached answers are free; a cold miss spends one of the IP's daily lookups (shared with the /creators box).
  const t = await offerTarget(handle, { allowCold: () => allowColdLookup(ip) }).catch((e) => {
    console.error(`creator page: ${e instanceof Error ? e.message : 'offer target failed'}`);
    return null;
  });
  if (!t) return busy;
  if (t.kind === 'unclaimed') return { kind: 'unclaimed', target: t };
  if (t.kind === 'live') {
    // Went live a moment ago: read it the member way.
    const c = await liveCreatorByHandle(handle).catch(() => null);
    return c ? { kind: 'member', creator: offered(c, !introsOn()) } : busy;
  }
  if (t.reason === 'invalid' || t.reason === 'not_found') return null;
  return { kind: 'message', handle, text: t.message };
});

type Props = { params: Promise<{ handle: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };


export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle } = await params;
  const r = await resolve(handle);
  if (!r) return { title: "This page isn't here", robots: { index: false } };
  if (r.kind === 'member') {
    const c = r.creator;
    const path = `/@${c.handle}`;
    const title = `${c.name} (@${c.handle}) on EarnKit`;
    const kind = pageKind(c);
    const description =
      kind === 'calls'
        ? `Ask ${c.name} for a 15 minute video call. Free to ask. Pay if they say yes.`
        : kind === 'calls_off'
          ? `${c.name} isn't taking calls right now.`
          : c.reach != null
            ? `${formatReach(c.reach)} people see a typical post. Book a ${SOLD_WORDS}.`
            : `Book a ${SOLD_WORDS}.`;
    const alt = kind === 'calls' ? `Book a call with @${c.handle} on EarnKit` : kind === 'calls_off' ? `@${c.handle} on EarnKit` : `@${c.handle} is open for paid posts on EarnKit`;
    // X keeps a card by its address: someone who adds calls gets a new one, so the card with paid posts isn't shown again.
    const images = [{ url: `${path}/opengraph-image${kind === 'posts' ? '' : `?${kind}`}`, ...CARD, alt }];
    return {
      title: { absolute: title },
      description,
      alternates: { canonical: path },
      openGraph: { type: 'profile', siteName: 'EarnKit', url: path, title, description, images },
      twitter: { card: 'summary_large_image', site: '@EarnKitAI', title, description, images },
    };
  }
  if (r.kind === 'unclaimed') {
    const h = r.target.handle;
    return {
      title: { absolute: `Make an offer to @${h} on EarnKit` },
      description: `@${h} isn't on EarnKit yet. Make an offer anyway. You pay only if they say yes.`,
      alternates: { canonical: `/@${h}` },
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
  const asked = r.kind === 'message' ? null : bookFormat(sp.book);
  // Only formats the creator has on are offered; an offer to someone not on EarnKit is a post by default, and never a podcast.
  const book =
    r.kind === 'member' ? (asked && r.creator.formats.includes(asked) ? asked : null) : r.kind === 'unclaimed' ? (asked && UNCLAIMED_FORMATS.includes(asked) ? asked : 'post') : null;
  const briefCode = typeof sp.brief === 'string' ? sp.brief : null;
  const viewer =
    book && r.kind === 'member'
      ? await bookViewer({ handle: r.creator.handle, rule: r.creator.rule }, book, briefCode)
      : book && r.kind === 'unclaimed'
        ? await bookViewer({ handle: r.target.handle, rule: null, xUserId: r.target.xUserId }, book, briefCode)
        : null;

  const kind = r.kind === 'member' ? pageKind(r.creator) : null;
  const self = r.kind === 'member' && signedIn?.handle.toLowerCase() === r.creator.handle.toLowerCase();

  return (
    <div className={`sky page cp ${kind && kind !== 'posts' ? 'kc' : ''}`}>
      <Nav signedIn={signedIn} />
      <main className={kind === 'calls' ? 'kpage' : undefined}>
        {r.kind === 'member' && <Member self={self} creator={r.creator} site={site} book={book} viewer={viewer} briefCode={briefCode} />}
        {r.kind === 'unclaimed' && book && <Unclaimed target={r.target} book={book} viewer={viewer} briefCode={briefCode} />}
        {r.kind === 'message' && (
          <>
            <div className="cphead">
              <h1>@{r.handle}</h1>
            </div>
            <div className="cpmsg result g msg">
              <p>{r.text}</p>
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
  /** Lock it on yes (v7.3): a live creator with a saved payout wallet, so the founder may sign at request time. */
  lockable: boolean;
  ruleError: string | null;
  mustTag: string;
  dates: { start: string; min: string; max: string };
  /** Request again: the brief, must-haves and target post of the founder's own released booking (else null). */
  prefill: Prefill | null;
};

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The signed-in person requesting. firstFree: no booking of theirs ever reached funded (decided again at pay time).
 * The rule check here only decides what to show; createRequest checks it again on the server. rule null: someone
 * not on EarnKit (no rule); self is then also their X id.
 */
async function bookViewer(
  creator: { handle: string; rule: CreatorPage['rule'] | null; xUserId?: string },
  format: SaleFormat,
  briefCode: string | null,
): Promise<Viewer | null> {
  const s = await getSession();
  if (!s) return null;
  const now = clockNow();
  const day = 24 * 3600_000;
  // Exactly the days createRequest accepts (a picked day is the end of that day in UTC).
  const dates = { start: ymd(new Date(now.getTime() + DUE_DAYS[format] * day)), ...dueDayBounds(now) };
  try {
    const [me] = await sql`select handle_lc, email, x_followers, x_verified from kit.creators where x_user_id = ${s.xUserId}`;
    const self = me?.handle_lc === creator.handle.toLowerCase() || s.xUserId === creator.xUserId;
    const check =
      creator.rule === null
        ? null
        : canRequest(
            {
              followers: me?.x_followers == null ? null : Number(me.x_followers),
              verified: me?.x_verified == null ? null : me.x_verified === true,
            },
            creator.rule,
            creator.handle,
          );
    // Only the founder's own released booking with this creator and format prefills; anything else is an empty sheet.
    const prefill = !self && briefCode ? await requestAgain(briefCode, s.xUserId, creator.handle, format) : null;
    // Never for someone not on EarnKit (rule null): an offer to them can't be locked (lock.ts prepareLock decides again).
    const [lk] =
      creator.rule === null || self
        ? []
        : await sql`select 1 from kit.creators where handle_lc = ${creator.handle.toLowerCase()} and live = true and payout_address is not null limit 1`;
    return {
      prefill,
      self,
      email: (me?.email as string | null) ?? null,
      firstFree: await firstBookingFree(s.xUserId),
      lockable: !!lk,
      ruleError: check && 'error' in check ? check.error : null,
      mustTag: s.handle,
      dates,
    };
  } catch {
    return {
      self: s.handle.toLowerCase() === creator.handle.toLowerCase() || s.xUserId === creator.xUserId,
      email: null,
      firstFree: false,
      lockable: false,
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
  self,
}: {
  creator: CreatorPage;
  self: boolean;
  site: string;
  book: ReturnType<typeof bookFormat>;
  viewer: Viewer | null;
  briefCode: string | null;
}) {
  const kind = pageKind(c);
  const sheet = book && <BookSheet creator={c} format={book} viewer={viewer} briefCode={briefCode} />;
  if (kind !== 'posts') {
    return (
      <>
        <JsonLd data={creatorJsonLd(c, site)} />
        {c.call ? <CallProfile creator={c} call={c.call} site={site} self={self} /> : <CallsOffProfile creator={c} self={self && !introsOn()} />}
        {sheet}
      </>
    );
  }
  const bio = bioLine(c.bio);
  const eng = formatEngagement(c.engagement);
  return (
    <>
      <JsonLd data={creatorJsonLd(c, site)} />
      {c.call ? (
        <Head c={c} />
      ) : (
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
      )}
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
          <OfferRow key={f.key} format={f.key} price={c.prices[f.key]!} href={`/@${c.handle}?book=${f.key}`} />
        ))}
        {c.call && <CallRow handle={c.handle} price={c.call.price} />}
      </div>
      {c.call && <CallFor call={c.call} />}
      {(c.wontDo || ruleLine(c.rule)) && (
        <p className="mut cpnote">
          {ruleLine(c.rule)}
          {c.wontDo && ruleLine(c.rule) ? ' · ' : ''}
          {c.wontDo && <>I don&apos;t do: {c.wontDo}</>}
        </p>
      )}
      {c.callsOff && <p className="mut cpnote kcallsoff">Not taking calls right now.</p>}
      {self && <CopyButton text={`${site}/@${c.handle}`} label="Copy my link" className="btn ghost cpcopy" />}
      {sheet}
    </>
  );
}

/** Someone not on EarnKit (v7.3): the founder makes their own offer, anything but a podcast. */
function Unclaimed({ target: t, book, viewer, briefCode }: { target: Unclaimed; book: SaleFormat; viewer: Viewer | null; briefCode: string | null }) {
  return (
    <>
      <div className="cphead">
        <CreatorAvatar name={t.name} handle={t.handle} url={t.avatarUrl} size={80} />
        <div>
          <h1>{t.name}</h1>
          <div className="mut cpsub">@{t.handle}</div>
        </div>
      </div>
      <p className="cpofr">@{t.handle} isn&apos;t on EarnKit yet. Make an offer anyway.</p>
      <BookSheet
        creator={{ handle: t.handle, name: t.name, avatarUrl: t.avatarUrl, prices: null, formats: [...UNCLAIMED_FORMATS], wontDo: null }}
        format={book}
        viewer={viewer}
        briefCode={briefCode}
      />
      <p className="mut cpclaim">
        Is this you? <Link href={CLAIM}>Claim it with X</Link>
      </p>
    </>
  );
}

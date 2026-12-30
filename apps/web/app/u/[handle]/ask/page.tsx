import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Nav } from '../../../ui/Nav';
import { CopyButton } from '../../../ui/CopyButton';
import { CreatorAvatar } from '../../../ui/CreatorAvatar';
import { firstName, money } from '../../../ui/booking/format';
import { getSession, getSignedInNav } from '../../../../lib/auth/session';
import { feeCents } from '../../../../lib/booking/rules';
import { notForLine } from '../../../../lib/calls/choices';
import { liveCreatorByHandle } from '../../../../lib/creator';
import { sql } from '../../../../lib/db';
import { normaliseHandle } from '../../../../lib/handle';
import { introsOn } from '../../../../lib/intros/base';
import { canRequest } from '../../../../lib/request-rules';
import { siteUrl } from '../../../../lib/site';
import { AskForm } from './AskForm';
import '../../../ui/calls/calls.css';

export const metadata: Metadata = { title: 'Ask for a call', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/**
 * /@handle/ask: the short request. Nothing is saved or read from X by opening it. What stops someone (their own page,
 * calls off, who may ask) is said here; askForCall checks it all again, with the daily limits. While intros are on nobody asks for a new call.
 */
export default async function AskPage({ params }: { params: Promise<{ handle: string }> }) {
  let raw = (await params).handle;
  try {
    raw = decodeURIComponent(raw);
  } catch {
    notFound();
  }
  const handle = normaliseHandle(raw);
  const c = handle ? await liveCreatorByHandle(handle) : null;
  if (!c) notFound();
  if (introsOn()) redirect(`/@${c.handle}`);
  const [signedIn, session] = await Promise.all([getSignedInNav(), getSession()]);
  const first = firstName(c.name, c.handle);
  const [me] = session ? await sql`select handle_lc, x_followers, x_verified from creators where x_user_id = ${session.xUserId}` : [];
  const self = me?.handle_lc === c.handle.toLowerCase();
  const rule = me && !self ? canRequest({ followers: me.x_followers == null ? null : Number(me.x_followers), verified: me.x_verified == null ? null : me.x_verified === true }, c.rule, c.handle) : null;
  const { call } = c;

  const head = (title: string, line: string) => (
    <div className="kwho">
      <CreatorAvatar name={c.name} handle={c.handle} url={c.avatarUrl} size={48} />
      <div>
        <h1>{title}</h1>
        <p className="mut">{line}</p>
      </div>
    </div>
  );

  return (
    <div className="sky page kc">
      <Nav signedIn={signedIn} />
      <main className="kmid">
        {!call ? (
          <>
            {head(`${first} isn't taking calls right now`, `@${c.handle}`)}
            <Link href="/people" className="btn kwide">
              Find someone else
            </Link>
          </>
        ) : self ? (
          <>
            {head('This is your page', 'People ask you for a call here.')}
            <CopyButton text={`${siteUrl()}/@${c.handle}`} label="Copy my link" className="btn kwide" plain />
          </>
        ) : rule && 'error' in rule ? (
          <>
            {head(`Ask ${first} for a call`, `${money(call.price * 100)} for 15 minutes`)}
            <div className="kglass">
              <p>{rule.error}</p>
            </div>
            <Link href="/people" className="btn kwide">
              Find someone else
            </Link>
          </>
        ) : (
          <>
            {head(`Ask ${first} for a call`, `${money(call.price * 100)} for 15 minutes`)}
            <AskForm
              handle={c.handle}
              first={first}
              topics={call.for}
              notFor={notForLine(first, call.notFor)}
              total={money(call.price * 100 + feeCents(call.price * 100, false, 'call'))}
              signedIn={!!me}
            />
          </>
        )}
      </main>
    </div>
  );
}

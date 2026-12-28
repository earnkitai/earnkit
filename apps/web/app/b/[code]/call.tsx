import Link from 'next/link';
import { Nav } from '../../ui/Nav';
import { CallBooking } from '../../ui/calls/CallBooking';
import { When } from '../../ui/calls/bits';
import { money } from '../../ui/booking/format';
import type { getSignedInNav } from '../../../lib/auth/session';
import { payQuote } from '../../../lib/booking/quote';
import { statusOf } from '../../../lib/booking/status';
import { finishingLine, type BookingView } from '../../../lib/booking/view';
import { TOPIC_LABEL } from '../../../lib/calls/choices';
import { listCallPeople, type CallPerson } from '../../../lib/calls/list';
import { hasCallLink } from '../../../lib/calls/profile';
import { introsOn } from '../../../lib/intros/base';
import { callView, type CallView } from '../../../lib/calls/view';
import { chainConfig } from '../../../lib/chain/config';
import { sql } from '../../../lib/db';
import { emailState } from '../../../lib/home';
import { shortAddress } from '../../../lib/payout';
import { basescanTx } from '../../../lib/share';
import '../../ui/calls/calls.css';

/**
 * A call, for the founder, the person or the owner. viewFor has settled it and said who is looking. The two sides get
 * callView and the few extras their screen needs, never the booking itself: all of it ends up in the page's HTML.
 */
export async function CallPage({ v, me, now, signedIn, calendar }: { v: BookingView; me: string; now: Date; signedIn: Awaited<ReturnType<typeof getSignedInNav>>; calendar: string | null }) {
  const b = v.booking;
  if (v.role === 'owner') return <Shell signedIn={signedIn}><OwnerCall v={v} /></Shell>;
  const view = callView(v, v.role, now);
  const s = view.screen;
  const founder = v.role === 'founder';
  const newCalls = !introsOn();
  const [link, emails, others, quote] = await Promise.all([
    !founder && s.is === 'request' ? hasCallLink(me) : true,
    emailState(me),
    newCalls && founder && s.is === 'ended' && (s.how === 'paid' || s.how === 'declined') ? alsoTake(view, signedIn?.handle) : [],
    founder && s.is === 'pay' ? payQuote(sql, b, now) : null,
  ]);
  return (
    <Shell signedIn={signedIn}>
      <CallBooking
        v={view}
        calendar={calendar}
        pay={quote && { chainId: chainConfig().chainId, quote }}
        emails={emails}
        needs={{ link: !link, payout: !founder && !v.payoutSaved }}
        others={others}
        newCalls={newCalls}
        paid={!founder && b.state === 'released' ? { via: v.paidVia, to: b.receiver && shortAddress(b.receiver), tx: basescanTx(b.captureTx, chainConfig().chain) } : null}
        finishing={v.finishing ? finishingLine(b.state) : null}
      />
    </Shell>
  );
}

function Shell({ signedIn, children }: { signedIn: Awaited<ReturnType<typeof getSignedInNav>>; children: React.ReactNode }) {
  return (
    <div className="sky page kc">
      <Nav signedIn={signedIn} active="bookings" />
      <main className="kmid">{children}</main>
    </div>
  );
}

/** Up to three others who take calls about the same thing, never this person or the founder. After a call, anyone. */
async function alsoTake(v: CallView, mine: string | undefined): Promise<CallPerson[]> {
  const turnedDown = v.screen.is === 'ended' && v.screen.how === 'declined';
  const not = new Set([v.them.handle.toLowerCase(), mine?.toLowerCase()]);
  return (await listCallPeople()).filter((p) => !not.has(p.handle.toLowerCase()) && (!turnedDown || (v.topic !== null && p.for.includes(v.topic)))).slice(0, 3);
}

/** The owner reads it here and decides in /admin. */
function OwnerCall({ v }: { v: BookingView }) {
  const b = v.booking;
  return (
    <>
      <div className="kwho">
        <div>
          <h1>
            {v.founder.name} asked {v.creator.name} for a call
          </h1>
          <p className="mut">
            @{v.founder.handle} and @{v.creator.handle}
          </p>
        </div>
      </div>
      <div className="kglass klines">
        <div className="cbrowi">
          <span>Status</span>
          <span>{statusOf(b.state, b.format).label}</span>
        </div>
        <div className="cbrowi">
          <span>{v.founder.name} pays</span>
          <span>{money(b.totalCents)}</span>
        </div>
        <div className="cbrowi">
          <span>{v.creator.name} gets</span>
          <span>{money(b.priceCents)}</span>
        </div>
        {b.callAt && (
          <div className="cbrowi">
            <span>Time</span>
            <span>
              <When iso={b.callAt.toISOString()} />
            </span>
          </div>
        )}
      </div>
      <div className="kglass ksaid">
        <b>{b.callTopic ? TOPIC_LABEL[b.callTopic] : 'Their note'}</b>
        <p>{b.brief}</p>
      </div>
      <Link href="/admin" className="btn kwide">
        Open admin
      </Link>
    </>
  );
}

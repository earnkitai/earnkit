'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { MONEY_BACK_SAYS, type MoneyBack } from '../../../../lib/intros/money-back';
import { useEarlyText } from '../../../ui/use-ready';
import type { FounderView } from '../../../../lib/intros/view';
import { cameBack, checkPayment, introduceUs, moneyBack, notThisTime, pay, weMet, type Failed } from '../../actions';
import { ContinueWithX, curly, FAILED, Go, Links, PersonCard, Quiet, Screen, Title, Trouble, useAct } from '../../parts';
import { dollars, kindOf, needLine, oneOf, teamOf } from '../../says';

const Mine = ({ quiet }: { quiet?: boolean }) => <Link href="/intros" className={quiet ? 'ilink' : 'btn wgo inext'}>See your intros</Link>;
const Again = () => <Link href="/intro" className="btn wgo inext">Meet someone else</Link>;
type Say = 'met' | 'not_met' | null;

/** For the founder, from waiting for a yes to having met, or having the money back. */
export function FounderIntro({ v, back, say }: { v: FounderView; back: boolean; say: Say }) {
  if (v.state === 'waiting')
    return (
      <Screen id="waiting">
        <Title hint="We’ll email you when they’d like to meet you.">We’ve asked them.</Title>
        <PersonCard name={oneOf(v.kind)} role="Waiting for their yes" face={false} />
        <Mine />
      </Screen>
    );
  if (v.state === 'over')
    return (
      <Screen id="over">
        <Title hint="We’ll keep looking, and write when we find someone.">This one didn’t work out.</Title>
        <Mine />
      </Screen>
    );
  if (v.state === 'refunding' || v.state === 'refunded') return <Money why={v.refundWhy} back={v.moneyBack} />;
  if (!('team' in v)) return null;
  if (v.state === 'refund_asked')
    return (
      <Screen id="refund_asked">
        <Title hint={v.checking ? `We’re checking with ${v.person!.name}, which takes at most 3 days. You’ll get an email if your money goes back.` : v.refundWhy === 'not_met' ? 'We’re having a look ourselves. You’ll get an email if your money goes back.' : 'We’ll check this one ourselves, then send your money back. You’ll get an email.'}>{v.refundWhy === 'not_met' ? 'Sorry it didn’t happen.' : 'No problem.'}</Title>
        <Again />
      </Screen>
    );
  if (v.state === 'yes') return back ? <Checking code={v.code} /> : <Match v={v} />;
  if (v.state === 'paid') return <Name v={v} back={back} />;
  if (v.state === 'introduced') return <Introduced v={v} say={say} />;
  return (
    <Screen id="met">
      <Title hint="Hope it was a good one.">You two met.</Title>
      <Again />
      <div className="ifoot"><p>Want creators to talk about your product?</p><Link href="/creators" className="btn wgo">Find creators</Link></div>
    </Screen>
  );
}
type Known = Extract<FounderView, { team: unknown }>;

/** Before paying: the kind of person, and nothing that names them. */
function Match({ v }: { v: Known }) {
  const { run, pending, bad } = useAct();
  // Stays busy until Stripe's page is there. Coming back to this one with the browser's Back starts it anew.
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => e.persisted && setLeaving(false);
    addEventListener('pageshow', shown);
    return () => removeEventListener('pageshow', shown);
  }, []);
  const price = dollars(v.priceCents);
  const busy = pending || leaving;
  return (
    <Screen id="yes">
      <Title>They’d like to meet you.</Title>
      <PersonCard name={oneOf(v.kind)} role={teamOf(v.kind, v.team)} face={false}>{v.need && <p>{needLine(v.need, v.timing)}</p>}</PersonCard>
      {v.paymentReturned && <p className="inote">A payment you made before is on its way back to you. You can pay again here.</p>}
      <Trouble bad={bad} />
      <Go busy={busy} onClick={() => run(() => pay(v.code), (r) => { if ('url' in r) { setLeaving(true); location.assign(r.url); } })}>{busy ? 'One moment' : `Meet them for ${price}`}</Go>
      <Quiet busy={busy} onClick={() => run(() => notThisTime(v.code))}>Not this time</Quiet>
      <p className="iterms">You’ll see their name as soon as you pay. If they’re not the right person, you get it all back.</p>
    </Screen>
  );
}

const TRIES = 4;
/** Back from Stripe, whose answer can be a few seconds behind. The address proves nothing: our server asks Stripe. */
function Checking({ code }: { code: string }) {
  const router = useRouter();
  const [stuck, setStuck] = useState<Failed | null>(null);
  const [round, setRound] = useState(0);
  const begun = useRef(-1);
  useEffect(() => {
    if (begun.current === round) return;
    begun.current = round;
    void (async () => {
      for (let i = 0; i < TRIES; i++) {
        if (i) await new Promise((r) => setTimeout(r, 2_000));
        const r = await checkPayment(code).catch((): Failed => ({ error: FAILED }));
        if ('error' in r) return setStuck(r);
        // Still with ?paid=1, which Name takes away: were their cookies gone by now, Returned is what they see.
        if (r.paid) return router.refresh();
      }
      setStuck({ error: 'If you paid, it can take a minute to arrive.' });
    })();
  }, [code, round, router]);
  if (!stuck)
    return (
      <Screen id="yes">
        <Title hint="This takes a few seconds."><span role="status">Getting their name.</span></Title>
        <span className="ispin" aria-hidden="true" />
      </Screen>
    );
  return (
    <Screen id="unpaid">
      <Title hint={curly(stuck.error)}>We don’t see your payment yet.</Title>
      <Go onClick={() => { setStuck(null); setRound(round + 1); }}>Check again</Go>
      <Link href={`/i/${code}`} className="ilink">I didn’t pay</Link>
    </Screen>
  );
}

/** Back from Stripe where we don't know them any more. */
export function Returned({ code }: { code: string }) {
  useEffect(() => void cameBack(code).catch(() => {}), [code]);
  return (
    <Screen id="returned">
      <Title hint="It can take a minute. Then open our newest email to see who it is.">We’re checking your payment.</Title>
      <ContinueWithX next={`/i/${code}?paid=1`} />
    </Screen>
  );
}

const Them = ({ v, line = true }: { v: Known; line?: boolean }) => (
  <PersonCard name={v.person!.name} role={kindOf(v.kind)} photo={v.person!.photoUrl} logo={v.person!.logo ? `/i/${v.code}/logo` : undefined}>
    {line && v.need && <p>{needLine(v.need, v.timing)}</p>}
    <Links of={v.person!} />
  </PersonCard>
);

/** They paid: who it is, and the introduction. */
function Name({ v, back }: { v: Known; back: boolean }) {
  const [book, setBook] = useState('');
  const box = useRef<HTMLInputElement>(null);
  useEarlyText(box, '', setBook);
  const { run, pending, bad, setBad } = useAct();
  useEffect(() => {
    if (back) history.replaceState(null, '', `/i/${v.code}`);
  }, [back, v.code]);
  const no = () => run(() => moneyBack(v.code, 'not_right'));
  if (v.unreachable)
    return (
      <Screen id="paid">
        <Title hint="They’ve stopped our emails since, so we can’t introduce you.">This was {v.person!.name}.</Title>
        <Trouble bad={bad} />
        <Go busy={pending} onClick={no}>Get your {dollars(v.priceCents)} back</Go>
      </Screen>
    );
  return (
    <Screen id="paid">
      <Title>Meet {v.person!.name}.</Title>
      <Them v={v} />
      <form noValidate onSubmit={(e) => { e.preventDefault(); run(() => introduceUs(v.code, book)); }}>
        <p className="ihint">Have a booking link? Add it, and they can pick a time.</p>
        <div className="ifields">
          <input ref={box} aria-label="Your booking link, if you have one" placeholder="calendly.com/you" inputMode="url" autoComplete="off" autoCapitalize="none" maxLength={300} value={book} onChange={(e) => { setBook(e.target.value); setBad(null); }} aria-invalid={bad?.fix === 'link' || undefined} aria-describedby="ierr" />
        </div>
        <Trouble bad={bad} />
        <Go submit busy={pending}>Introduce us</Go>
      </form>
      <Quiet busy={pending} onClick={no}>Not the right person</Quiet>
      <p className="iterms">We’ll email you both right away, and that can’t be taken back.</p>
    </Screen>
  );
}

/** Introduced. say: they came to tell us how it went. */
function Introduced({ v, say }: { v: Known; say: Say }) {
  const { run, pending, bad } = useAct();
  const { name } = v.person!;
  if (!say)
    return (
      <Screen id="introduced">
        <Title hint={`We’ve introduced you both by email.${v.bookingLink ? ` ${name} can pick a time from your link.` : ''}`}>You’re introduced.</Title>
        <Them v={v} line={false} />
        <Mine />
        <Link href={`/i/${v.code}?say=met`} className="ilink">Already met?</Link>
      </Screen>
    );
  const met = () => run(() => weMet(v.code));
  const not = () => run(() => moneyBack(v.code, 'not_met'));
  return (
    <Screen id="how">
      <Title>Did you and {name} meet?</Title>
      <Them v={v} line={false} />
      <Trouble bad={bad} />
      {say === 'met' ? <Go busy={pending} onClick={met}>We met</Go> : <Go busy={pending} onClick={not}>It didn’t happen</Go>}
      {say === 'met' ? <Quiet busy={pending} onClick={not}>It didn’t happen</Quiet> : <Quiet busy={pending} onClick={met}>We met</Quiet>}
      <p className="iterms">If it didn’t happen, you can have your {dollars(v.priceCents)} back. We check with {name} first, which takes at most 3 days. If they say you met, we have a look ourselves. Your answer is final, so take your time.</p>
    </Screen>
  );
}

const TITLE: Record<string, string> = { not_right: 'No problem.', not_met: 'Sorry it didn’t happen.', stopped: 'We couldn’t introduce you.', late: 'This one was already over.' };
function Money({ why, back }: { why: string | null; back: MoneyBack | null }) {
  return (
    <Screen id="money">
      <Title hint={back && `${curly(MONEY_BACK_SAYS[back])}${why === 'not_right' ? ' We’ll keep looking.' : ''}`}>{TITLE[why ?? ''] ?? 'Your money goes back.'}</Title>
      {why === 'not_met' ? <Again /> : <Mine />}
    </Screen>
  );
}

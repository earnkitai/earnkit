'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { PersonView } from '../../../../lib/intros/view';
import { TEAM_LABEL, TIMING_LABEL, type Team, type Timing } from '../../../../lib/intro-terms';
import { no, theyMet, yes } from '../../actions';
import { BackButton, Go, Links, PersonCard, Quiet, Screen, Title, Trouble, useAct } from '../../parts';
import { kindOf, makesLine } from '../../says';

function Pick<T extends string>({ ask, all, on, set }: { ask: string; all: Record<T, string>; on: T | null; set: (v: T) => void }) {
  return (
    <div className="ipick" role="group" aria-label={ask}>
      <p>{ask}</p>
      <div>{(Object.keys(all) as T[]).map((k) => <button key={k} type="button" className="itile" aria-pressed={on === k} onClick={() => set(k)}>{all[k]}</button>)}</div>
    </div>
  );
}

/** For the one we asked: yes or no, two quick things after a yes, and then what comes next. say: which button of "Did you meet?" to put first. */
export function PersonIntro({ v, say }: { v: PersonView; say: 'met' | 'not_met' | null }) {
  const [more, setMore] = useState(false);
  const [team, setTeam] = useState<Team | null>(null);
  const [timing, setTiming] = useState<Timing | null>(null);
  const { run, pending, bad, setBad } = useAct();
  const { name } = v.founder;
  const builds = makesLine(v, v.buildsWords);
  const card = (
    <PersonCard name={name} role={kindOf(v.founderKind)} photo={v.founder.photoUrl} logo={v.founder.logo ? `/i/${v.code}/logo` : undefined}>
      {builds && <p>{builds}</p>}
      <Links of={v.founder} />
    </PersonCard>
  );

  switch (v.state) {
    case 'asked':
      if (!more)
        return (
          <Screen id="asked">
            <Title>Want to meet {name}?</Title>
            {card}
            <Trouble bad={bad} />
            <Go busy={pending} onClick={() => { setBad(null); setMore(true); }}>Yes, I’d like that</Go>
            <Quiet busy={pending} onClick={() => run(() => no(v.code))}>Not this time</Quiet>
            <p className="iterms">It’s free for you. {name} pays for the intro, and sees your name only after that.</p>
          </Screen>
        );
      return (
        <Screen id="more" top={<div className="itop"><BackButton onClick={() => { setBad(null); setMore(false); }} /></div>}>
          <Title hint={`${name} sees this before your name.`}>{v.need ? 'Two quick things' : 'One quick thing'}</Title>
          <Pick ask="How big is your team?" all={{ ...TEAM_LABEL, large: 'More' }} on={team} set={setTeam} />
          {v.need && <Pick ask="When are you choosing?" all={TIMING_LABEL} on={timing} set={setTiming} />}
          <Trouble bad={bad} />
          <Go busy={pending} off={!team || (!!v.need && !timing)} onClick={() => run(() => yes(v.code, { team: team!, timing }))}>Done</Go>
        </Screen>
      );
    case 'yes':
      return (
        <Screen id="yes">
          <Title hint={`If ${name} goes ahead, we’ll introduce you both by email.`}>Lovely.</Title>
          <Link href="/intro" className="btn wgo inext">Who would you love to meet?</Link>
        </Screen>
      );
    case 'no':
      return (
        <Screen id="no">
          <Title hint={`${name} won’t know it was you. We’ll write when someone better comes along.`}>No problem.</Title>
          <Link href="/intros/needs" className="btn wgo inext">Change what I need</Link>
        </Screen>
      );
    case 'introduced':
      return (
        <Screen id="introduced">
          <Title hint="We’ve introduced you both by email.">You’re introduced.</Title>
          {card}
          {v.bookingLink ? <a href={v.bookingLink} target="_blank" rel="noopener noreferrer" className="btn wgo inext">Pick a time</a> : <Link href="/intros" className="btn wgo inext">See your intros</Link>}
          {v.bookingLink && <Link href="/intros" className="ilink">See your intros</Link>}
        </Screen>
      );
    case 'did_you_meet': {
      const met = () => run(() => theyMet(v.code, 'met'));
      const not = () => run(() => theyMet(v.code, 'not_met'));
      return (
        <Screen id="how">
          <Title>Did you and {name} meet?</Title>
          {card}
          <Trouble bad={bad} />
          {say === 'not_met' ? <Go busy={pending} onClick={not}>It didn’t happen</Go> : <Go busy={pending} onClick={met}>We met</Go>}
          {say === 'not_met' ? <Quiet busy={pending} onClick={met}>We met</Quiet> : <Quiet busy={pending} onClick={not}>It didn’t happen</Quiet>}
          <p className="iterms">Your answer is final, so take your time.</p>
        </Screen>
      );
    }
    case 'told':
      return (
        <Screen id="told">
          <Title hint="We’ll write when someone good comes along.">Thanks for telling us.</Title>
          <Link href="/intro" className="btn wgo inext">Who would you love to meet?</Link>
        </Screen>
      );
    case 'over':
      return (
        <Screen id="over">
          <Title hint="We’ll write when someone good comes along.">This one is over.</Title>
          <Link href="/intro" className="btn wgo inext">Who would you love to meet?</Link>
        </Screen>
      );
  }
}

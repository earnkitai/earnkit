'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Tiles } from '../../../ui/front/Tiles';
import { FIELD_LABEL, MAX_PICKS, needTiles, type Field } from '../../../../lib/intro-terms';
import { saveNeeds } from '../../actions';
import { BackButton, Go, Screen, Title, Trouble, useAct } from '../../parts';

export function Needs({ builds, was, words }: { builds: Field; was: Field[]; words: string }) {
  const router = useRouter();
  const [needs, setNeeds] = useState(was);
  const [other, setOther] = useState(words);
  const { run, pending, bad, setBad } = useAct();
  const toggle = (f: Field) => { setBad(null); setNeeds(needs.includes(f) ? needs.filter((x) => x !== f) : [...needs, f].slice(-MAX_PICKS)); };
  return (
    <Screen id="needs" top={<div className="itop"><BackButton onClick={() => router.push('/intros')} /></div>}>
      <Title hint="We can introduce you to someone good. It’s free.">Anything you need right now?</Title>
      <Tiles of="q" tiles={needTiles(builds)} label={FIELD_LABEL} on={(f) => needs.includes(f)} pick={toggle}
        own={{ label: 'Something else', ask: 'What is it?', on: needs.includes('other'), toggle: () => toggle('other'), value: other, set: (v) => { setOther(v); setBad(null); }, bad: bad ? { 'aria-invalid': true, 'aria-describedby': 'ierr' } : {} }} />
      <Trouble bad={bad} />
      <Go busy={pending} off={needs.includes('other') && !other.trim()} onClick={() => run(() => saveNeeds({ needs, other }), () => router.push('/intros'))}>{needs.length ? 'Save' : 'Not right now'}</Go>
    </Screen>
  );
}

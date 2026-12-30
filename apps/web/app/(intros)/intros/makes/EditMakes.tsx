'use client';

import { useRouter } from 'next/navigation';
import { Makes } from '../../Makes';
import { BackButton, Screen, Title } from '../../parts';

/** had: they have a line now, so an empty box takes it away. */
export function EditMakes({ name, was, had }: { name: string; was: string; had: boolean }) {
  const router = useRouter();
  const back = () => router.push('/intros');
  return (
    <Screen id="makes" top={<div className="itop"><BackButton onClick={back} /></div>}>
      <Title>What do you make?</Title>
      <Makes name={name} was={was} yes="Save" empty={had ? 'Leave it out' : undefined} done={back} />
    </Screen>
  );
}

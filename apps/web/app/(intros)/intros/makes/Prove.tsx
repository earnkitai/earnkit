'use client';

import { useRouter } from 'next/navigation';
import { proveMe } from '../../actions';
import { BackButton, Go, Trouble, useAct } from '../../parts';

export function Back() {
  const router = useRouter();
  return <div className="itop"><BackButton onClick={() => router.push('/intros')} /></div>;
}

/** For someone who came by an emailed link and has no X account here: the code shows that they read that mailbox. */
export function Prove() {
  const router = useRouter();
  const { run, pending, bad } = useAct();
  return (
    <>
      <Trouble bad={bad} />
      <Go busy={pending} onClick={() => run(proveMe, () => router.push('/intro?q=code'))}>Send me a code</Go>
    </>
  );
}

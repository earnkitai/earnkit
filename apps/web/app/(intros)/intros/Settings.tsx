'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { emailsOff, emailsOn, showMe } from '../actions';
import { ShowMe, Switch, Trouble, useAct } from '../parts';

/** What they need, whether they are shown, and our emails. */
export function Settings({ needs, photo, shown, email, emailsOff: off }: { needs: string; photo: boolean; shown: boolean; email: string | null; emailsOff: boolean }) {
  const router = useRouter();
  const { run, pending, bad } = useAct();
  return (
    <section className="iset" aria-label="Your settings">
      <Link href="/intros/needs"><span>You need</span><b>{needs}</b></Link>
      {photo && email && <ShowMe on={shown} act={showMe} />}
      {email && (
        <>
          <Switch on={!off} busy={pending} label="Emails from EarnKit" note={off ? 'Off, so we can’t introduce you. To turn them on, type the code we send you.' : `To ${email}. Without them we can’t introduce you.`}
            onChange={(on) => (on ? run(emailsOn, () => router.push('/intro?q=code')) : run(emailsOff))} />
          <Trouble bad={bad} />
        </>
      )}
    </section>
  );
}

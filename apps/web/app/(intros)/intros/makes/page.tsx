import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { mySettings } from '../../../../lib/intros/people';
import { asker } from '../../../../lib/intros/who';
import { onlyWhenOn } from '../../on';
import { ContinueWithX, Screen, Title } from '../../parts';
import { EditMakes } from './EditMakes';
import { Back, Prove } from './Prove';

export const metadata: Metadata = { title: 'What you make', robots: { index: false, follow: false }, referrer: 'same-origin' };
export const dynamic = 'force-dynamic';

/** The line others read about them, or the draft of it that only they see. A link from an email may have been forwarded, so over one it can be read and not changed. */
export default async function MakesPage() {
  await onlyWhenOn();
  const me = await mySettings(await asker());
  if (!me) redirect('/intros');
  if (!me.own)
    return (
      <Screen id="makes" top={<Back />}>
        <Title hint={`People read this about you, so ${me.viaX ? 'continue with X' : 'type a code from your email'} to change it.${me.emailsOff && !me.viaX ? ' That turns our emails on again too.' : ''}`}>{me.makes ? `${me.name} makes ${me.makes}.` : 'What do you make?'}</Title>
        {me.viaX ? <ContinueWithX next="/intros/makes" /> : <Prove />}
      </Screen>
    );
  return <EditMakes name={me.name} was={me.makes ?? me.makesDraft ?? ''} had={!!me.makes} />;
}

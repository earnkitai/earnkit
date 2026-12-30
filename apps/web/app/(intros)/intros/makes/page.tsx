import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { mySettings } from '../../../../lib/intros/people';
import { asker } from '../../../../lib/intros/who';
import { onlyWhenOn } from '../../on';
import { EditMakes } from './EditMakes';

export const metadata: Metadata = { title: 'What you make', robots: { index: false, follow: false }, referrer: 'same-origin' };
export const dynamic = 'force-dynamic';

/** The line others read about them, or the draft of it that only they see. */
export default async function MakesPage() {
  await onlyWhenOn();
  const me = await mySettings(await asker());
  if (!me) redirect('/intros');
  return <EditMakes name={me.name} was={me.makes ?? me.makesDraft ?? ''} had={!!me.makes} />;
}

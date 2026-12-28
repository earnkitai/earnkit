import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { mySettings } from '../../../../lib/intros/people';
import { asker } from '../../../../lib/intros/who';
import { onlyWhenOn } from '../../on';
import { Needs } from './Needs';

export const metadata: Metadata = { title: 'What you need', robots: { index: false, follow: false }, referrer: 'same-origin' };
export const dynamic = 'force-dynamic';

/** The one answer that changes often. */
export default async function NeedsPage() {
  await onlyWhenOn();
  const me = await mySettings(await asker());
  if (!me) redirect('/intros');
  return <Needs builds={me.builds} was={me.needs} words={me.otherNeeds ?? ''} />;
}

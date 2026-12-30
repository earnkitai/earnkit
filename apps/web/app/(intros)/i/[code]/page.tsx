import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getSession } from '../../../../lib/auth/session';
import { viewOrLook } from '../../../../lib/intros/view';
import { asker } from '../../../../lib/intros/who';
import { onlyWhenOn } from '../../on';
import { FounderIntro, Returned } from './FounderIntro';
import { OwnerIntro } from './OwnerIntro';
import { PersonIntro } from './PersonIntro';

export const metadata: Metadata = { title: 'Your intro', robots: { index: false, follow: false }, referrer: 'same-origin' };
export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** One intro, as the one who asks may see it: viewIntro picks every field, and nothing else reaches the browser. say: which button to put first. paid: back from Stripe, which proves nothing. */
export default async function IntroPage({ params, searchParams }: Props) {
  await onlyWhenOn();
  const [{ code }, sp] = await Promise.all([params, searchParams]);
  const v = await viewOrLook(code, await asker(code), (await getSession())?.xUserId);
  // Someone who just paid, in a browser that lost our cookies, is told what to do. The same for any code, so it says nothing about this one.
  if (!v && sp.paid === '1') return <Returned code={code} />;
  if (!v) notFound();
  if (v.side === 'owner') return <OwnerIntro v={v} />;
  const say = sp.say === 'met' || sp.say === 'not_met' ? sp.say : null;
  return v.side === 'person' ? <PersonIntro v={v} say={say} /> : <FounderIntro v={v} back={sp.paid === '1'} say={say} />;
}

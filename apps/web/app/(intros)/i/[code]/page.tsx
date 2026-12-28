import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { viewIntro } from '../../../../lib/intros/view';
import { asker } from '../../../../lib/intros/who';
import { FounderIntro } from './FounderIntro';
import { PersonIntro } from './PersonIntro';

export const metadata: Metadata = { title: 'Your intro', robots: { index: false, follow: false }, referrer: 'no-referrer' };
export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** One intro, as the one who asks may see it: viewIntro picks every field, and nothing else reaches the browser. say: which button to put first. paid: back from Stripe, which proves nothing. */
export default async function IntroPage({ params, searchParams }: Props) {
  const [{ code }, sp, who] = await Promise.all([params, searchParams, asker()]);
  const v = await viewIntro(code, who);
  // The owner looks at intros in /admin.
  if (!v || v.side === 'owner') notFound();
  return v.side === 'person' ? <PersonIntro v={v} /> : <FounderIntro v={v} back={sp.paid === '1'} say={sp.say === 'met' || sp.say === 'not_met' ? sp.say : null} />;
}

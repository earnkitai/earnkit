import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { linkPath, lookAtLink } from '../../../../lib/intros/who';
import { Forgets } from '../../../ui/Forgets';
import { continueAs } from '../../actions';
import { onlyWhenOn } from '../../on';
import { Screen, Title } from '../../parts';
import { CleanAddress } from './CleanAddress';

export const metadata: Metadata = { title: 'Whose link is this?', robots: { index: false, follow: false }, referrer: 'same-origin' };
export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** A link for one person, opened where somebody else is. Nothing changes until they press. */
export default async function SwitchPage({ searchParams }: Props) {
  await onlyWhenOn();
  const sp = await searchParams;
  const token = typeof sp.l === 'string' ? sp.l : '';
  if (!token) redirect('/intros');
  const it = await lookAtLink(token);
  if (!it) redirect('/intros?link=old');
  if (!it.from) redirect(linkPath(it.link, sp.say));
  return (
    <Screen id="switch">
      <CleanAddress />
      <Title hint={`You’re here as ${it.from}.`}>This link is for {it.name}.</Title>
      <Forgets action={continueAs}>
        <input type="hidden" name="l" value={token} />
        <input type="hidden" name="say" value={typeof sp.say === 'string' ? sp.say : ''} />
        <button type="submit" className="btn wgo inext">Continue as {it.name}</button>
      </Forgets>
      <Link href="/intros" className="ilink">Stay as {it.from}</Link>
    </Screen>
  );
}

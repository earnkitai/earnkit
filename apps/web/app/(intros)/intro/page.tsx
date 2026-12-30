import type { Metadata } from 'next';
import { introsMeta } from '../../../lib/front/meta';
import { filledIn } from '../../../lib/intro-link';
import { mySettings, myAnswers } from '../../../lib/intros/people';
import { asker, signedInAs, waiter } from '../../../lib/intros/who';
import { onlyWhenOn } from '../on';
import { IntroSteps } from './IntroSteps';

export const metadata: Metadata = {
  title: 'Get an intro',
  description: "Say who you'd love to meet. Asking is free.",
  alternates: { canonical: '/intro' },
  openGraph: introsMeta().openGraph,
  twitter: introsMeta().twitter,
};

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** One question at a time; which one is in the address (?q=). meet, you, build and need: answers a link has filled in (lib/intro-link.ts), which may come from anyone. */
export default async function IntroPage({ searchParams }: Props) {
  await onlyWhenOn();
  const [sp, x, who, waiting] = await Promise.all([searchParams, signedInAs(), asker(), waiter()]);
  const [answers, me] = await Promise.all([myAnswers(x.xUserId ? x : who), sp.q === 'in' ? mySettings(who) : null]);
  const { waits, ...mine } = answers ?? { waits: false };
  return (
    <IntroSteps
      link={filledIn(sp)}
      signedIn={!!x.xUserId}
      signinFailed={sp.signin === 'failed'}
      mine={answers ? { ...mine, site: answers.site.replace(/^https:\/\//, '') } : mine}
      waiting={waits || !!waiting.link}
      codeElsewhere={!!x.xUserId && !!waiting.link}
      me={me && { name: me.name, makes: me.makes, own: me.own, shown: me.shown, photo: me.photo }}
    />
  );
}

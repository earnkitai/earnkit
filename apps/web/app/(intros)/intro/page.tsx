import type { Metadata } from 'next';
import { getSession } from '../../../lib/auth/session';
import { introsMeta } from '../../../lib/front/meta';
import { isMeet } from '../../../lib/intro-terms';
import { mySettings, myAnswers } from '../../../lib/intros/people';
import { asker, waiter } from '../../../lib/intros/who';
import { IntroSteps } from './IntroSteps';

export const metadata: Metadata = {
  title: 'Get an intro',
  description: "Say who you'd love to meet. Asking is free.",
  alternates: { canonical: '/intro' },
  openGraph: introsMeta().openGraph,
  twitter: introsMeta().twitter,
};

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** One question at a time; which one is in the address (?q=). meet: the pill they tapped at the end of the home page. */
export default async function IntroPage({ searchParams }: Props) {
  const [sp, session, who, waiting] = await Promise.all([searchParams, getSession(), asker(), waiter()]);
  const [answers, me] = await Promise.all([myAnswers(who), sp.q === 'in' ? mySettings(who) : null]);
  const { waits, ...mine } = answers ?? { waits: false };
  return (
    <IntroSteps
      first={isMeet(sp.meet) ? sp.meet : null}
      signedIn={!!session}
      signinFailed={sp.signin === 'failed'}
      mine={answers ? { ...mine, site: answers.site.replace(/^https:\/\//, '') } : mine}
      waiting={waits || !!waiting.link}
      me={me && { shown: me.shown, photo: me.photo }}
    />
  );
}

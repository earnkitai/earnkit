import Link from 'next/link';
import type { IntroState } from '../../../../lib/intros/intro';
import type { OwnerView } from '../../../../lib/intros/view';
import { Links, PersonCard, Screen, Title } from '../../parts';
import { dollars, kindOf, makesLine, needLine, needsList, teamOf } from '../../says';

const NOW: Record<IntroState, string> = {
  found: 'Waits for your yes', asked: 'We asked, no answer yet', yes: 'They said yes, not paid yet', paid: 'Paid, not introduced yet', introduced: 'Introduced', met: 'They met',
  dropped: 'Dropped', no: 'They said no', expired: 'Ran out of time', passed: 'The founder passed', refund_asked: 'A refund waits for your yes', refunding: 'The money is going back', refunded: 'The money went back',
};

/** The owner looks, and changes nothing here: that is on /admin. */
export function OwnerIntro({ v }: { v: OwnerView }) {
  const card = (p: OwnerView['founder'], needs: boolean) => (
    <PersonCard name={p.name} role={kindOf(p.kind)} photo={p.photoUrl} logo={p.logo ? `/admin/logo/${p.id}` : undefined}>
      <p>{makesLine(p, p.other.builds ?? null)}{needs && <> Needs: {needsList(p.needs, p.other.needs ?? null)}.</>}</p>
      <Links of={p} />
    </PersonCard>
  );
  return (
    <Screen id="owner">
      <Title hint={`${v.founder.name} wants to meet ${v.person.name}, for ${dollars(v.priceCents)}.${v.byHand ? ' You paired them.' : ''}`}>{v.refundBy === 'person' ? 'We asked whether they met' : NOW[v.state]}</Title>
      {card(v.founder, false)}
      {card(v.person, true)}
      {v.team && <p className="inote">What {v.person.name} told us: {teamOf(v.person.kind, v.team)}. {needLine(v.need, v.timing)}</p>}
      {v.refundWhy && <p className="inote">{{ not_right: 'The founder said it isn’t the right person.', not_met: 'The founder said they didn’t meet.', stopped: 'The person stopped our emails before we could introduce them.', late: 'The payment came after the intro had ended.' }[v.refundWhy]}{v.personAsked && ` ${v.personSays === 'met' ? `${v.person.name} says they met.` : v.personSays === 'not_met' ? `${v.person.name} says so too.` : v.refundBy === 'person' ? `We asked ${v.person.name}, no answer yet.` : `${v.person.name} didn’t answer.`}`}</p>}
      <Link href="/admin" className="btn wgo inext iowner">Back to your page</Link>
    </Screen>
  );
}

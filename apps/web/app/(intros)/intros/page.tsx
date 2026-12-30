import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { hostOf } from '../../../lib/intro-terms';
import { mySettings } from '../../../lib/intros/people';
import { myIntros, viewIntro, type FounderView, type PersonView } from '../../../lib/intros/view';
import { asker, introsOpened, waiter } from '../../../lib/intros/who';
import { Forgets } from '../../ui/Forgets';
import { onlyWhenOn } from '../on';
import { ContinueWithX, Photo, Screen, Title } from '../parts';
import { needsList, oneOf, roleOf } from '../says';
import { Settings } from './Settings';

export const metadata: Metadata = { title: 'Your intros', robots: { index: false, follow: false }, referrer: 'same-origin' };
export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Everything of one person, and their settings. An intro link shows the one it is for. */
export default async function IntrosPage({ searchParams }: Props) {
  await onlyWhenOn();
  const [sp, who, waiting] = await Promise.all([searchParams, asker(), waiter()]);
  const old = sp.link === 'old';
  const me = await mySettings(who);

  if (!me) {
    const code = waiting.link ? <Link href="/intro?q=code" className="ilink">Type your code</Link> : <Link href="/intro" className="ilink">Get an intro</Link>;
    if (who.xUserId && !old)
      return (
        <Screen id="none">
          <Title hint="Say who you’d love to meet, and they’ll be here.">Your intros</Title>
          <Link href="/intro" className="btn wgo inext">Get an intro</Link>
          <SignOut />
        </Screen>
      );
    return (
      <Screen id="out">
        <Title hint={old ? 'Open the newest email we sent you, or continue with X if that’s how you joined.' : 'Continue with X, or open any email we sent you.'}>{old ? 'That link is too old.' : 'Your intros'}</Title>
        <ContinueWithX next="/intros" />
        {sp.signin === 'failed' && <p className="ierr" role="alert">Sign-in didn’t work. Try again.</p>}
        {code}
      </Screen>
    );
  }

  const mine = await myIntros(who);
  // A person link opens the list, and so does an X session. Without one, the intros whose own links they opened.
  const few = mine.length || who.link?.kind !== 'intro' ? [] : await Promise.all((await introsOpened()).map(async (code) => viewIntro(code, await asker(code))));
  const all = [...mine, ...few.filter((v): v is FounderView | PersonView => !!v && v.side !== 'owner')];
  return (
    <Screen id="mine" wide>
      <Title hint={all.length ? undefined : 'Nothing here yet. We’ll email you when we find someone.'}>Your intros</Title>
      {(old || sp.signin === 'failed') && <p className="inote">{old ? 'That link is too old, but you’re here already.' : 'Sign-in didn’t work. Try again.'}</p>}
      {(all.length > 0 || me.pendingEmail) && (
        <ul className="ilist">
          {me.pendingEmail && <Row name="Check your email" line={me.pendingEmail}><Link href="/intro?q=code" className="btn sm">Type your code</Link></Row>}
          {all.map((v) => <Intro key={v.code} v={v} />)}
        </ul>
      )}
      <Link href="/intro" className="btn wgo inext">{all.length ? 'Meet someone else' : 'Who would you love to meet?'}</Link>
      <Settings makes={me.makes} needs={needsList(me.needs, me.otherNeeds)} photo={me.photo} shown={me.shown} email={me.email} emailsOff={me.emailsOff} />
      <SignOut as={who.link ? undefined : me.name} />
    </Screen>
  );
}

const SignOut = ({ as }: { as?: string }) => (
  <Forgets action="/x/signout" method="post" className="iout">
    {as && <span>You’re {as}</span>}
    <button type="submit" className="ilink">Sign out</button>
  </Forgets>
);

/** face: someone we can name. */
function Row({ name, line, face, children }: { name: string; line: string; face?: { photoUrl: string | null }; children: ReactNode }) {
  return (
    <li className="wgc irow">
      <Photo name={face ? name : ''} url={face?.photoUrl} size={52} />
      <span><b>{name}</b><i>{line}</i></span>
      <div>{children}</div>
    </li>
  );
}
const See = ({ code, children = 'See more' }: { code: string; children?: ReactNode }) => <Link href={`/i/${code}`} className="btn sm">{children}</Link>;
const Says = ({ children }: { children: ReactNode }) => <i className="iwait">{children}</i>;

function Intro({ v }: { v: FounderView | PersonView }) {
  const { code } = v;
  if (v.side === 'person') {
    const line = v.founderKind === 'other' ? hostOf(v.founder.site) : roleOf(v.founderKind, v.founder.site);
    return (
      <Row name={v.founder.name} line={line} face={v.founder}>
        {v.state === 'asked' ? <See code={code}>Would you like to meet?</See> : v.state === 'introduced' ? <See code={code} /> : v.state === 'did_you_meet' ? <See code={code}>Did you meet?</See> : <Says>{v.state === 'told' ? 'Thanks for telling us' : v.state === 'yes' ? 'You said yes' : v.state === 'no' ? 'Not this time' : 'Over'}</Says>}
      </Row>
    );
  }
  if (v.state === 'waiting') return <Row name={oneOf(v.kind)} line="Someone we found for you"><Says>Waiting for their yes</Says></Row>;
  if (v.state === 'over') return null;
  if (!('kind' in v)) return <Row name="A meeting that was already over" line="You get your money back"><See code={code}>Your money</See></Row>;
  if (!v.person) return <Row name={oneOf(v.kind)} line={v.state === 'yes' ? 'They’d like to meet you' : 'You get your money back'}><See code={code}>{v.state === 'yes' ? 'See more' : 'Your money'}</See></Row>;
  return (
    <Row name={v.person.name} line={roleOf(v.kind, v.person.site)} face={v.person}>
      {v.state === 'paid' && <See code={code}>Introduce us</See>}
      {v.state === 'introduced' && <><Link href={`/i/${code}?say=met`} className="btn sm">We met</Link><Link href={`/i/${code}?say=not_met`} className="btn ghost sm">It didn’t happen</Link></>}
      {v.state === 'met' && <Says>You two met</Says>}
      {v.state === 'refund_asked' && <Says>{v.checking ? 'We’re checking with them' : 'We’re checking this one'}</Says>}
    </Row>
  );
}

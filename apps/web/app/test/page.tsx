import { sql } from '../../lib/db';
import { FIELD_LABEL, KIND_LABEL, MEET_LABEL, type Field, type Meet } from '../../lib/intro-terms';
import { be, beNobody, daysLater, match, suggest } from './actions';
import { testOn } from './on';

export const dynamic = 'force-dynamic';

const X = ['maya_builds', 'devtom', 'ana_ships'];

export default async function TestPage() {
  if (!testOn()) return null;
  const people = await sql`select id, name, handle, kind, meets, builds, needs, email from intro_people order by id desc limit 30`;
  const intros = await sql`select i.code, i.state, f.name as founder, p.name as person from intros i join intro_people f on f.id = i.founder_id join intro_people p on p.id = i.person_id order by i.id desc limit 30`;
  return (
    <>
      <h1>Be both people</h1>
      <p>1. Fill in the form as the founder. 2. Start again as nobody and fill it in as the person they meet. 3. Find matches. 4. Open the emails.</p>
      <p>Two people match when one would love to meet what the other is, and that other needs what the first one builds.</p>
      <nav aria-label="Start">
        <form action={beNobody}><button className="tbtn dark">Start again as nobody</button></form>
        {X.map((h) => <a key={h} className="tbtn" href={`/x/test-signin?handle=${h}&next=/intro`}>Sign in as @{h} (pretend X)</a>)}
      </nav>
      <h2>The hour passes</h2>
      <nav aria-label="Time">
        <form action={match}><button className="tbtn dark">Find matches and ask them</button></form>
        <form action={suggest}><button className="tbtn">Look for suggestions</button></form>
        <form action={daysLater}><button className="tbtn">Five days after the introduction</button></form>
      </nav>
      <h2>People</h2>
      {!people.length && <p>Nobody yet.</p>}
      <ul>
        {people.map((p) => (
          <li key={p.id}>
            <span><b>{p.name}</b>{p.handle && ` @${p.handle}`}, {KIND_LABEL[p.kind as Meet]}, builds {FIELD_LABEL[p.builds as Field]}. Wants to meet: {p.meets.map((m: Meet) => MEET_LABEL[m]).join(', ')}. Needs: {p.needs.map((n: Field) => FIELD_LABEL[n]).join(', ') || 'nothing'}.</span>
            {p.email ? <form action={be}><input type="hidden" name="id" value={p.id} /><button className="tbtn">Be this person</button></form> : <i>Code not typed yet</i>}
          </li>
        ))}
      </ul>
      <h2>Intros</h2>
      {!intros.length && <p>None yet.</p>}
      <ul>{intros.map((i) => <li key={i.code}><span>{i.founder} and {i.person}</span><b>{i.state}</b></li>)}</ul>
    </>
  );
}

'use client';

import Link from 'next/link';
import { createContext, useContext, useState, useTransition, type ReactNode } from 'react';
import { hostOf, MEET_LABEL } from '../../lib/intro-terms';
import type { DeskPerson, IntroDesk } from '../../lib/intros/desk';
import { refundWaits } from '../../lib/intros/money-back';
import type { Side } from '../../lib/intros/view';
import { buildsLine, dollars, needsList, oneOf } from '../(intros)/says';
import { Avatar } from '../ui/Avatar';
import { day } from '../ui/booking/format';
import { askSuggestion, askThem, closeByHand, emailsBackOn, giveBack, notAFit, pairThem, sendOnceMore, showThem, skipSuggestion, turnThemAway, type Done } from './intro-actions';

/** Intros on the owner's page: what waits for a yes first, then everyone. Every button takes a second tap, as an email or money can't be taken back. */

const Tell = createContext<(d: Done | null) => void>(() => {});

function Tap({ label, sure, yes, quiet, run }: { label: string; /** What the second tap does. */ sure: string; yes: string; quiet?: boolean; run: () => Promise<Done> }) {
  const tell = useContext(Tell);
  const [armed, setArmed] = useState(false);
  const [busy, start] = useTransition();
  if (!armed) return <button type="button" className={`btn sm${quiet ? ' ghost' : ''}`} onClick={() => { tell(null); setArmed(true); }}>{label}</button>;
  return (
    <div className="dsure" role="group" aria-label={sure}>
      <p>{sure}</p>
      <div className="adbtns">
        <button type="button" className="btn sm" autoFocus disabled={busy} onClick={() => start(async () => {
          tell(await run().catch(() => ({ error: 'Something went wrong. Try again.' })));
          setArmed(false);
        })}>{busy ? 'One moment' : yes}</button>
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setArmed(false)}>Cancel</button>
      </div>
    </div>
  );
}

/** Someone as the other side sees them, and their address. needs: with what they need. */
function Who({ p, title, needs }: { p: Side; title?: string; needs?: boolean }) {
  const builds = buildsLine(p.builds, p.other.builds ?? null);
  return (
    <div className="dwho">
      {title && <h3>{title}</h3>}
      <div className="dtop">
        <Avatar url={p.photoUrl} label={p.name} size={44} />
        <div><b>{p.name}</b><span className="mut">{p.kind === 'other' ? `Something else${p.other.kind ? `: ${p.other.kind}` : ''}` : oneOf(p.kind)}</span></div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {p.logo && <img src={`/admin/logo/${p.id}`} alt="" width={36} height={36} />}
      </div>
      {p.makes && <p>Makes {p.makes}.</p>}
      {builds && <p>{builds}</p>}
      {needs && <p>Needs: {needsList(p.needs, p.other.needs ?? null)}</p>}
      <p className="dlinks">
        <a href={p.site} target="_blank" rel="noopener noreferrer">{hostOf(p.site)}</a>
        {p.handle && <a href={`https://x.com/${p.handle}`} target="_blank" rel="noopener noreferrer">@{p.handle}</a>}
        <a href={`mailto:${p.email}`}>{p.email}</a>
      </p>
    </div>
  );
}
const OnHome = ({ person, founder }: { person: Side; founder: Side }) => <p className="dnote">{person.name} is on the home page right now, so {founder.name} could guess who it is.</p>;
const At = ({ code }: { code: string }) => <Link href={`/i/${code}`}>{code}</Link>;
const Away = ({ p, label = 'Turn away' }: { p: Side; label?: string }) => (
  <Tap quiet label={label} sure={`No new intros for ${p.name}, and what nobody was asked about yet is dropped for good. They aren’t told.`} yes="Turn away" run={() => turnThemAway(p.id, true)} />
);

function Part({ title, note, all, children }: { title: string; note?: string; all: unknown[]; children: ReactNode }) {
  if (!all.length) return null;
  return (
    <section className="dpart">
      <h2>{title}{all.length > 1 && <span className="mut"> {all.length}</span>}</h2>
      {note && <p className="mut">{note}</p>}
      <ul>{children}</ul>
    </section>
  );
}

/** looks: each founder as lookOf writes them, made where the page is. */
export function IntroDeskView({ desk: d, looks }: { desk: IntroDesk; looks: Record<number, string> }) {
  const [told, tell] = useState<Done | null>(null);
  const here = d.people.filter((p) => !p.away && !p.stopped);
  const free = here.filter((p) => !p.open.length);
  const matched = here.filter((p) => p.open.length);
  // Not d.checking: that solves itself.
  const waits = d.ideas.length + d.matches.length + d.faces.length + d.refunds.length + d.stuck.length + d.unsent.length + d.unused.length;
  return (
    <Tell value={tell}>
      <div className="desk">
        {!waits && <p className="mut">No intro needs you right now.</p>}

        <Part title={d.ideas.length === 1 ? 'A suggestion' : 'Suggestions'} note="Our AI thinks these two may like to meet. Nobody is asked until you say so." all={d.ideas}>
          {d.ideas.map((s) => (
            <li key={s.id} className="drow">
              <div className="dtwo">
                <Who p={s.founder} title="Would pay to meet" />
                <Who p={s.person} title="We’d ask" needs />
              </div>
              <Meets p={s.founder} />
              <p>Why: {s.why}</p>
              {d.front.includes(s.person.id) && <OnHome person={s.person} founder={s.founder} />}
              <div className="adbtns">
                <Tap label="Ask them" sure={`We email ${s.person.name} and ask if they’d like to meet ${s.founder.name}.`} yes="Ask them" run={() => askSuggestion(s.id, looks[s.founder.id])} />
                <Tap quiet label="Skip" sure="These two are never suggested again. You can still pair them yourself." yes="Skip" run={() => skipSuggestion(s.id)} />
              </div>
            </li>
          ))}
        </Part>

        <Part title={d.matches.length === 1 ? 'A match to check' : 'Matches to check'} note="Nobody is asked until you say so." all={d.matches}>
          {d.matches.map((m) => (
            <li key={m.code} className="drow">
              <div className="dtwo">
                <Who p={m.founder} title="Wants to meet" />
                <Who p={m.person} title={m.need ? 'Needs it' : 'You picked them'} needs />
              </div>
              {d.front.includes(m.person.id) && <OnHome person={m.person} founder={m.founder} />}
              <div className="adbtns">
                <Tap label="Ask them" sure={`We email ${m.person.name} and ask if they’d like to meet ${m.founder.name}.`} yes="Ask them" run={() => askThem(m.code, looks[m.founder.id])} />
                <Tap quiet label="Not a fit" sure="These two are never paired again." yes="Drop it" run={() => notAFit(m.code)} />
                <Away p={m.founder} label="Turn the founder away" />
              </div>
            </li>
          ))}
        </Part>

        <Part title="Asked to be on the home page" note="Nobody is shown until you say so. This is all that people see of them." all={d.faces}>
          {d.faces.map((p) => (
            <li key={p.id} className="drow">
              <div className="dtop">
                <Avatar url={p.photo} label={p.name} size={44} />
                <div><b>{p.name}</b>{p.role && <span className="mut">{p.role}</span>}</div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {p.logo && <img src={`/admin/logo/${p.id}`} alt="Their logo" width={36} height={36} />}
              </div>
              <p className="dlinks"><a href={p.site} target="_blank" rel="noopener noreferrer">{p.company}</a></p>
              {p.guess && <p className="dnote">{p.name} is in an intro right now, so the founder could guess who it is.</p>}
              <div className="adbtns">
                <Tap label="Show them" sure={`Anyone can see ${p.name} on the home page then.`} yes="Show them" run={() => showThem(p.id, p.look, true)} />
                <Tap quiet label="Not now" sure="You’ll see them here again if they change something. They aren’t told." yes="Not now" run={() => showThem(p.id, p.look, false)} />
              </div>
            </li>
          ))}
        </Part>

        <Part title={d.refunds.length === 1 ? 'A refund to approve' : 'Refunds to approve'} note="Nothing goes back until you say so." all={d.refunds}>
          {d.refunds.map((r) => (
            <li key={r.code} className="drow">
              <p><b>{r.founder.name}</b> asked for {dollars(r.priceCents)} back. {r.refundWhy === 'not_met' ? `They say they didn’t meet ${r.person.name}.` : `They say ${r.person.name} isn’t the right person.`} {refundWaits({ refundWhy: r.refundWhy, personSays: r.personSays, asked: r.personAsked }, r.person.name)}</p>
              <p className="mut">Intro <At code={r.code} /> · <a href={`mailto:${r.founder.email}`}>{r.founder.email}</a></p>
              <Tap label={`Send ${dollars(r.priceCents)} back`} sure={`${dollars(r.priceCents)} goes back to ${r.founder.name}’s card. This can’t be undone.`} yes="Send it back" run={() => giveBack(r.code)} />
            </li>
          ))}
        </Part>

        <Part title={d.checking.length === 1 ? 'A refund we’re checking' : 'Refunds we’re checking'} note="We asked the other person whether they met. After 3 days a first refund goes back by itself. You don’t have to do anything." all={d.checking}>
          {d.checking.map((r) => (
            <li key={r.code} className="drow">
              <p><b>{r.founder.name}</b> says they didn’t meet {r.person.name}. No answer from {r.person.name} yet.</p>
              <p className="mut">Intro <At code={r.code} /></p>
              <Tap quiet label={`Send ${dollars(r.priceCents)} back now`} sure={`${dollars(r.priceCents)} goes back to ${r.founder.name}’s card. This can’t be undone.`} yes="Send it back" run={() => giveBack(r.code)} />
            </li>
          ))}
        </Part>

        <Part title="Money that’s stuck" all={d.stuck}>
          {d.stuck.map((s) => (
            <li key={JSON.stringify(s.what)} className="drow">
              <p><b>{s.founder}</b> · {dollars(s.cents)} · since {day(s.since)}</p>
              <p>{s.says}</p>
              <p className="mut">Intro <At code={s.code} />{s.payment && <> · in Stripe: {s.payment}</>}</p>
              {s.byHand && <Tap quiet label="Close it here" sure={`Only if ${s.founder} has the money back already, from you or from their bank. We check with Stripe first.`} yes="They have it, close it" run={() => closeByHand(s.what)} />}
            </li>
          ))}
        </Part>

        <Part title="Emails that didn’t arrive" all={d.unsent}>
          {d.unsent.map((e) => (
            <li key={e.key} className="drow">
              <p>To <b>{e.to}</b>: {e.what}</p>
              <p className="mut">{e.code ? <>Intro <At code={e.code} /> · </> : null}since {day(e.since)} · {e.why}</p>
              {e.again
                ? <Tap label="Send again" sure={e.maybe ? 'An earlier try may have arrived, so they could get it twice.' : `We send it to ${e.to} once more.`} yes="Send it" run={() => sendOnceMore(e.key)} />
                : <p>This code no longer works. They have to ask for a new one.</p>}
            </li>
          ))}
        </Part>

        <Part title="Paid, and not introduced yet" note="They paid a week ago or more. A short email to them may help." all={d.unused}>
          {d.unused.map((i) => (
            <li key={i.code} className="drow">
              <p><b>{i.founder.name}</b> paid to meet {i.person.name}.</p>
              <p className="mut">Intro <At code={i.code} /> · <a href={`mailto:${i.founder.email}`}>{i.founder.email}</a></p>
            </li>
          ))}
        </Part>

        <Part title="In no intro right now" all={free}>
          {free.map((p) => <li key={p.id} className="drow"><Who p={p} needs /><Meets p={p} /><Away p={p} /></li>)}
        </Part>
        {here.length > 1 && <Pair here={here} looks={looks} />}
        <Part title="In an intro now" all={matched}>
          {matched.map((p) => (
            <li key={p.id} className="drow">
              <p><b>{p.name}</b> · {p.open.map((c, n) => <span key={c}>{n > 0 && ', '}<At code={c} /></span>)}</p>
              <Away p={p} />
            </li>
          ))}
        </Part>
        <Part title="Turned away" note="Pairs that were dropped stay dropped when you let someone back." all={d.people.filter((p) => p.away)}>
          {d.people.filter((p) => p.away).map((p) => (
            <li key={p.id} className="drow">
              <p><b>{p.name}</b> · {p.email}{p.stopped && ' · stopped our emails too'}</p>
              <Tap quiet label="Let them back" sure={`${p.name} can get new intros again.`} yes="Let them back" run={() => turnThemAway(p.id, false)} />
            </li>
          ))}
        </Part>
        <Part title="Stopped our emails" note="Only turn them on for someone who asked you to." all={d.people.filter((p) => p.stopped && !p.away)}>
          {d.people.filter((p) => p.stopped && !p.away).map((p) => (
            <li key={p.id} className="drow">
              <p><b>{p.name}</b> · {p.email}</p>
              <Tap quiet label="Turn emails on" sure={`Did ${p.name} ask you to? We’ll write to them again.`} yes="Yes, they asked" run={() => emailsBackOn(p.id)} />
            </li>
          ))}
        </Part>
        {d.more > 0 && <p className="mut">{d.more} newer {d.more === 1 ? 'person isn’t' : 'people aren’t'} listed here.</p>}
        <p className="dtold" role={told && 'error' in told ? 'alert' : 'status'} data-bad={told && 'error' in told ? '' : undefined}>{told && ('error' in told ? told.error : told.said)}</p>
      </div>
    </Tell>
  );
}

const Meets = ({ p }: { p: Side }) => <p className="mut">Would love to meet: {p.meets.map((m) => (m === 'other' ? p.other.meets ?? 'someone else' : MEET_LABEL[m].toLowerCase().replace(/^ai/, 'AI'))).join(', ')}</p>;

/** Two of their choice, fitting or not, both shown before the tap. */
function Pair({ here, looks }: { here: DeskPerson[]; looks: Record<number, string> }) {
  const [founder, setFounder] = useState(0);
  const [person, setPerson] = useState(0);
  const [f, p] = [founder, person].map((id) => here.find((x) => x.id === id));
  const pick = (label: string, id: number, set: (id: number) => void, not: number) => (
    <label className="dpick">
      {label}
      <select value={id} onChange={(e) => set(Number(e.target.value))}>
        <option value={0}>Pick someone</option>
        {here.filter((x) => x.id !== not).map((x) => <option key={x.id} value={x.id}>{x.name}, {hostOf(x.site)}</option>)}
      </select>
    </label>
  );
  return (
    <section className="dpart">
      <h2>Pair two yourself</h2>
      <div className="drow">
        <div className="dtwo">
          <div>{pick('Who wants to meet, and pays', founder, setFounder, person)}{f && <Who p={f} />}</div>
          <div>{pick('Who we ask', person, setPerson, founder)}{p && <Who p={p} needs />}</div>
        </div>
        {f && p && <Tap key={`${f.id}:${p.id}`} label="Pair them" sure="It then waits for your yes above. Two people can be paired only once." yes="Pair them" run={async () => {
          const r = await pairThem(f.id, p.id, looks[f.id]);
          if ('said' in r) { setFounder(0); setPerson(0); }
          return r;
        }} />}
      </div>
    </section>
  );
}

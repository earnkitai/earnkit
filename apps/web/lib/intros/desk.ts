import { isOwner } from '../booking/admin'
import { now as clockNow } from '../clock'
import { sql } from '../db'
import { DAY_MS, isStuck, OWNER_SAYS, type Asker, type OwnerWhy } from './base'
import { OPEN } from './match'
import { MAIL, UNUSED_DAYS } from './owner-mail'
import { stoppedOf } from './people'
import { openSuggestions, type Suggestion } from './suggest'
import { askToBeShown, shownNow, type Asks } from './shown'
import { introsForOwner, side, someone, type OwnerView, type Side } from './view'

/**
 * What the owner has to look at on /admin (v8.1): what owner-mail.ts writes them about, and everyone, so that they can pair two or
 * turn someone away. Only reads. What they do about it is in intro.ts, match.ts, pay.ts, people.ts and mail.ts, which check who asks again.
 */

/** A payment only the owner can solve. what: how settleByHand knows it. byHand: whether it may be closed there now. */
export type StuckMoney = { what: { code: string } | { paymentId: string }; code: string; founder: string; cents: number; payment: string | null; says: string; since: Date; byHand: boolean }
export type UnsentEmail = { key: string; code: string | null; what: string; to: string; why: string; since: Date; /** A code is of no use any more: they ask for a new one. */ again: boolean; /** An earlier try may have arrived. */ maybe: boolean }
/** open: their intros that have not ended. */
export type DeskPerson = Side & { stopped: boolean; away: boolean; open: string[] }
export type IntroDesk = { /** Pairs the model thinks of. */ ideas: Suggestion[]; matches: OwnerView[]; /** Who asked to be on the home page. */ faces: Asks[]; /** Ids of who is there now. */ front: number[]; refunds: OwnerView[]; /** Refunds that wait for the person's answer: nothing the owner has to do. */ checking: OwnerView[]; stuck: StuckMoney[]; unsent: UnsentEmail[]; unused: OwnerView[]; people: DeskPerson[]; /** Newer people who are not in the list. */ more: number }

/** More than this many people at once make the page slow on a phone. */
const PEOPLE = 500

/** Null for anyone but the owner. */
export async function introDesk(who: Asker, now: Date = clockNow()): Promise<IntroDesk | null> {
  if (!isOwner(who.xUserId)) return null
  const [ideas, faces, front, matches, refunds, paid, money, mail, rows, [{ n }]] = await Promise.all([
    openSuggestions(),
    askToBeShown(),
    shownNow(),
    introsForOwner(who, 'found'),
    introsForOwner(who, 'refund_asked'),
    sql`select code from intros where state = 'paid' and paid_at <= ${new Date(now.getTime() - UNUSED_DAYS * DAY_MS)}`,
    sql`select i.code, null as back, i.state, i.price_cents as cents, coalesce(i.payment_id, i.checkout_id) as payment, i.owner_why as why, i.owner_since as since, f.name as founder
        from intros i join intro_people f on f.id = i.founder_id where i.owner_why is not null
      union all select i.code, b.payment_id, 'refunding', b.cents, b.payment_id, b.owner_why, b.owner_since, f.name
        from intro_returns b join intros i on i.id = b.intro_id join intro_people f on f.id = i.founder_id where b.owner_why is not null
      order by since`,
    sql`select e.dedupe_key as key, e.kind, e.error, e.gave_up_at, e.maybe_at, i.code, p.name as person, f.name as founder, n.name as newcomer
      from intro_emails e left join intros i on i.id = e.intro_id left join intro_people f on f.id = i.founder_id left join intro_people p on p.id = i.person_id
        left join intro_people n on n.id = e.person_id
      where e.gave_up_at is not null and e.kind <> 'owner' order by e.gave_up_at`,
    sql`select ${sql.unsafe(someone('p'))} as p, p.turned_away_at is not null as away,
        array(select i.code from intros i where (i.founder_id = p.id or i.person_id = p.id) and i.state in ${sql(OPEN)} order by i.id) as open
      from intro_people p where p.email is not null order by p.created_at, p.id limit ${PEOPLE}`,
    sql`select count(*)::int as n from intro_people where email is not null`,
  ])
  const stopped = await stoppedOf(rows.map((r) => r.p.email))
  const waiting = new Set(paid.map((r) => r.code))
  return {
    ideas, faces, front, matches, refunds: refunds.filter((r) => r.refundBy === 'owner'), checking: refunds.filter((r) => r.refundBy === 'person'),
    unused: waiting.size ? (await introsForOwner(who, 'paid')).filter((i) => waiting.has(i.code)) : [],
    stuck: money.map((r) => ({
      what: r.back ? { paymentId: r.back } : { code: r.code }, code: r.code, founder: r.founder, cents: r.cents, payment: r.payment, says: OWNER_SAYS[r.why as OwnerWhy], since: r.since,
      byHand: r.state === 'refunding' && isStuck(r.why),
    })),
    unsent: mail.map((r) => ({
      key: r.key, code: r.code, what: MAIL[r.kind], why: r.error ?? 'no answer', since: r.gave_up_at, maybe: r.maybe_at !== null, again: r.kind !== 'confirm',
      to: r.newcomer ?? (r.kind === 'ask' || r.kind === 'did_you_too' ? r.person : r.kind === 'meet' ? `${r.founder} and ${r.person}` : r.founder),
    })),
    people: rows.map((r) => ({ ...side(r.p), stopped: stopped.has(r.p.email.toLowerCase()), away: r.away, open: r.open })),
    more: Math.max(0, n - rows.length),
  }
}

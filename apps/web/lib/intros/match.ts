import { newCode } from '../booking/code'
import { isOwner } from '../booking/admin'
import { now as clockNow } from '../clock'
import { INTRO_PRICE, type Field, type Meet } from '../intro-terms'
import { DAY_MS, due, inTx, NOT_YOU, oneAtATime, type Asker, type DueEmail, type Tx } from './base'
import { addressKey } from './links'
import { stoppedOf } from './people'

/**
 * Who should meet whom (v8.1). fits is the rule, findMatches applies it to everyone within the limits, and the owner can pair
 * any two by hand. A pair is made once, ever, whichever of the two is the founder (a unique index holds it).
 */

/** A founder has at most this many intros open: found, asked, said yes, or paid and not introduced yet. */
export const FOUNDER_OPEN = 3
/** A person hears of at most one new founder in this many days. */
export const ASK_EVERY_DAYS = 14
/** Until this many people have been asked, the owner looks at each pair first. */
export const OWNER_CHECKS = 10

export type Fitting = { id: number; kind: Meet; meets: Meet[]; builds: Field; needs: Field[]; email: string }

const samePerson = (a: Fitting, b: Fitting) => a.id === b.id || a.email.toLowerCase() === b.email.toLowerCase()

/** Whether this founder would love to meet this person, who needs what the founder builds. "Something else" never fits by itself. */
export const fits = (founder: Fitting, person: Fitting): boolean =>
  person.kind !== 'other' && founder.builds !== 'other' && founder.meets.includes(person.kind) && person.needs.includes(founder.builds) && !samePerson(founder, person)

export const toFitting = (r: Record<string, any>): Fitting => ({ id: Number(r.id), kind: r.kind, meets: r.meets, builds: r.builds, needs: r.needs, email: r.email })

/** Pairing and asking run one at a time (this lock), as their limits count rows that nothing else holds still. */
export const matchLock = (tx: Tx) => oneAtATime(tx, 'match')

/** Whether this person may hear of a new founder now. Run under matchLock. */
export async function mayAsk(tx: Tx, personId: number, now: Date): Promise<boolean> {
  const busy = await tx`select 1 from intros where person_id = ${personId} and (state = 'asked' or asked_at > ${new Date(now.getTime() - ASK_EVERY_DAYS * DAY_MS)}) limit 1`
  return busy.length === 0
}

const insertPair = async (tx: Tx, founder: Fitting, personId: number, now: Date, how: 'found' | 'asked' | 'by_hand'): Promise<string> => {
  const code = newCode()
  await tx`insert into intros (code, founder_id, person_id, by_hand, state, need, price_cents, found_at, asked_at)
    values (${code}, ${founder.id}, ${personId}, ${how === 'by_hand'}, ${how === 'asked' ? 'asked' : 'found'}, ${founder.builds}, ${INTRO_PRICE * 100}, ${now}, ${how === 'asked' ? now : null})`
  return code
}

/**
 * Makes every pair the limits allow now, among confirmed addresses that take our emails. The first ten wait for the owner (found, then ask in intro.ts); after those the
 * person is asked at once, and that email is due. Whoever waited longest goes first, and founders take turns: the one with the
 * fewest open intros gets the next person.
 */
export async function findMatches(now: Date = clockNow()): Promise<{ made: string[]; emails: DueEmail[] } | { error: string }> {
  return inTx(async (tx) => {
    await matchLock(tx)
    const stopped = new Set((await tx`select address from intro_addresses where stopped_at is not null`).map((r) => r.address))
    const reachable = (p: Fitting) => !stopped.has(addressKey(p.email.toLowerCase()))
    const founders = (await tx`
      select p.*, (select count(*) from intros i where i.founder_id = p.id and i.state in ('found', 'asked', 'yes', 'paid'))::int as open
      from intro_people p where email is not null and builds <> 'other' order by created_at, id`)
      .map((r) => ({ ...toFitting(r), open: Number(r.open) })).filter(reachable)
    // Someone with a pair waiting for the owner is taken too: that is their next question.
    const people = (await tx`
      select p.* from intro_people p where email is not null and kind <> 'other' and cardinality(needs) > 0
        and not exists (select 1 from intros i where i.person_id = p.id
          and (i.state in ('found', 'asked') or i.asked_at > ${new Date(now.getTime() - ASK_EVERY_DAYS * DAY_MS)}))
      order by created_at, id`).map(toFitting).filter(reachable)
    const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`)
    const pairs = new Set((await tx`select founder_id, person_id from intros`).map((r) => key(Number(r.founder_id), Number(r.person_id))))
    const [{ asked }] = await tx`select count(*)::int as asked from intros where asked_at is not null`
    const how = Number(asked) >= OWNER_CHECKS ? 'asked' : 'found'

    const made: string[] = []
    const emails: DueEmail[] = []
    for (const person of people) {
      let next: (typeof founders)[number] | undefined
      for (const f of founders) {
        if (f.open < (next?.open ?? FOUNDER_OPEN) && fits(f, person) && !pairs.has(key(f.id, person.id))) next = f
      }
      if (!next) continue
      const code = await insertPair(tx, next, person.id, now, how)
      next.open++
      pairs.add(key(next.id, person.id))
      made.push(code)
      if (how === 'asked') emails.push(due('ask', code, [person.id]))
    }
    return { made, emails }
  })
}

/** The owner pairs any two, fitting or not. It still waits to be asked (ask), and the limits hold. */
export async function pairByHand(who: Asker, founderId: number, personId: number, now: Date = clockNow()): Promise<{ code: string } | { error: string }> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  if (!Number.isSafeInteger(founderId) || !Number.isSafeInteger(personId)) return { error: 'Pick two people.' }
  return inTx(async (tx) => {
    await matchLock(tx)
    const rows = await tx`select * from intro_people where id in ${tx([founderId, personId])} and email is not null`
    const [f, p] = [founderId, personId].map((id) => rows.find((r) => Number(r.id) === id))
    if (!f || !p || (await stoppedOf([f.email, p.email], tx)).size) return { error: 'One of them has no confirmed address, or stopped our emails.' }
    if (samePerson(toFitting(f), toFitting(p))) return { error: 'That is one person.' }
    const [had] = await tx`select 1 from intros where least(founder_id, person_id) = ${Math.min(founderId, personId)} and greatest(founder_id, person_id) = ${Math.max(founderId, personId)}`
    if (had) return { error: 'These two were paired before.' }
    const [{ open }] = await tx`select count(*)::int as open from intros where founder_id = ${founderId} and state in ('found', 'asked', 'yes', 'paid')`
    if (Number(open) >= FOUNDER_OPEN) return { error: `They have ${FOUNDER_OPEN} intros open already.` }
    return { code: await insertPair(tx, toFitting(f), personId, now, 'by_hand') }
  })
}

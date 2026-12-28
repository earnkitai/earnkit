import { isOwner, NOT_YOU } from '../booking/admin'
import { newCode } from '../booking/code'
import { now as clockNow } from '../clock'
import { INTRO_PRICE, type Field, type Meet } from '../intro-terms'
import { DAY_MS, inTx, oneAtATime, queue, type Asker, type Tx } from './base'
import { stoppedOf } from './people'

/**
 * Who should meet whom (v8.1). fits is the rule, findMatches applies it to everyone within the limits, and the owner can pair
 * any two by hand. A pair is made once, ever, whichever of the two is the founder (a unique index holds it).
 */

/** A founder has at most this many intros open: OPEN. */
export const FOUNDER_OPEN = 3
/** What fills a founder's places: everything before the introduction that has not ended. */
export const OPEN = ['found', 'asked', 'yes', 'paid']
/** A person hears of at most one new founder in this many days. */
export const ASK_EVERY_DAYS = 14
/** Until this many people have been asked, the owner looks at each pair first. */
export const OWNER_CHECKS = 10

/** The columns of intro_people the rule reads. */
export type Fitting = { id: number; kind: Meet; meets: Meet[]; builds: Field; needs: Field[] }
type Row = Record<string, any>
export const toFitting = (r: Row): Fitting => ({ id: Number(r.id), kind: r.kind, meets: r.meets, builds: r.builds, needs: r.needs })

/** Whether this founder would love to meet this person, who needs what the founder builds. "Something else" never fits by itself. */
export const fits = (founder: Fitting, person: Fitting): boolean =>
  founder.id !== person.id && person.kind !== 'other' && founder.builds !== 'other' && founder.meets.includes(person.kind) && person.needs.includes(founder.builds)

/** What the person said they need and this founder builds, or null: we never say someone needs what they did not say. */
export const statedNeed = (founder: Fitting, person: Fitting): Field | null => (founder.builds !== 'other' && person.needs.includes(founder.builds) ? founder.builds : null)

/** Whether a pair nobody was asked about yet can still go on: both take our emails, and unless the owner chose it, it still fits. */
export const stillGood = (i: { byHand: boolean; need: Field | null }, f: Row, p: Row, stopped: Set<string>): boolean =>
  !stopped.has(f.email.toLowerCase()) && !stopped.has(p.email.toLowerCase()) && (i.byHand || (i.need === f.builds && fits(toFitting(f), toFitting(p))))

/** When a person last heard of someone, for the 14 days. */
const askedSince = (now: Date) => new Date(now.getTime() - ASK_EVERY_DAYS * DAY_MS)
/** Whether this person may hear of a new founder now. Run under the people lock. */
export async function mayAsk(tx: Tx, personId: number, now: Date): Promise<boolean> {
  return (await tx`select 1 from intros where person_id = ${personId} and (state = 'asked' or asked_at > ${askedSince(now)}) limit 1`).length === 0
}

async function insertPair(tx: Tx, f: Fitting, p: Fitting, now: Date, how: 'found' | 'asked' | 'by_hand'): Promise<string> {
  const code = newCode()
  const [r] = await tx`insert into intros (code, founder_id, person_id, by_hand, state, need, price_cents, found_at, asked_at)
    values (${code}, ${f.id}, ${p.id}, ${how === 'by_hand'}, ${how === 'asked' ? 'asked' : 'found'}, ${statedNeed(f, p)}, ${INTRO_PRICE * 100}, ${now}, ${how === 'asked' ? now : null}) returning id`
  if (how === 'asked') await queue(tx, 'ask', { id: Number(r.id), code }, now)
  return code
}

/**
 * Drops what the owner no longer has to look at, then makes every pair the limits allow now, among confirmed addresses that take
 * our emails. The first ten wait for the owner (found, then ask in intro.ts); after those the person is asked at once. Whoever
 * waited longest is matched first, and founders take turns: the next person goes to the one with the fewest open intros, and of
 * those to the one matched longest ago, or never.
 */
export async function findMatches(now: Date = clockNow()): Promise<{ made: string[]; dropped: number } | { error: string }> {
  return inTx(async (tx) => {
    await oneAtATime(tx, 'people')
    const all = await tx`select id, kind, meets, builds, needs, email from intro_people where email is not null order by created_at, id`
    const stopped = await stoppedOf(all.map((r) => r.email), tx)
    const byId = new Map(all.map((r) => [Number(r.id), r]))

    const waiting = await tx`select id, founder_id, person_id, by_hand, need from intros where state = 'found' for update`
    const gone = waiting.filter((i) => !stillGood({ byHand: i.by_hand, need: i.need }, byId.get(Number(i.founder_id))!, byId.get(Number(i.person_id))!, stopped)).map((i) => i.id)
    if (gone.length) await tx`update intros set state = 'dropped', ended_at = ${now} where id in ${tx(gone)}`

    const past = await tx`select founder_id, person_id, state, asked_at, found_at from intros`
    const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`)
    const pairs = new Set(past.map((i) => key(Number(i.founder_id), Number(i.person_id))))
    // Someone with a pair waiting for the owner is taken too: that is their next question.
    const taken = new Set(past.filter((i) => i.state === 'found' || i.state === 'asked' || i.asked_at > askedSince(now)).map((i) => Number(i.person_id)))
    const how = past.filter((i) => i.asked_at).length >= OWNER_CHECKS ? 'asked' : 'found'

    const reachable = all.filter((r) => !stopped.has(r.email.toLowerCase())).map(toFitting)
    const founders = reachable.map((f) => {
      const mine = past.filter((i) => Number(i.founder_id) === f.id)
      return { ...f, open: mine.filter((i) => OPEN.includes(i.state)).length, last: Math.max(0, ...mine.map((i) => i.found_at.getTime())) }
    })
    const made: string[] = []
    for (const person of reachable) {
      if (taken.has(person.id)) continue
      const [next] = founders
        .filter((f) => f.open < FOUNDER_OPEN && fits(f, person) && !pairs.has(key(f.id, person.id)))
        .sort((a, b) => a.open - b.open || a.last - b.last)
      if (!next) continue
      made.push(await insertPair(tx, next, person, now, how))
      pairs.add(key(next.id, person.id))
      next.open++
      // After everyone matched before it, also within this run.
      next.last = now.getTime() + made.length
    }
    return { made, dropped: gone.length }
  })
}

/** The owner pairs any two, fitting or not. It still waits to be asked (ask), and the limits hold. */
export async function pairByHand(who: Asker, founderId: number, personId: number, now: Date = clockNow()): Promise<{ code: string } | { error: string }> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  if (!Number.isSafeInteger(founderId) || !Number.isSafeInteger(personId) || founderId === personId) return { error: 'Pick two people.' }
  return inTx(async (tx) => {
    await oneAtATime(tx, 'people')
    const rows = await tx`select id, kind, meets, builds, needs, email from intro_people where id in ${tx([founderId, personId])} and email is not null`
    const [f, p] = [founderId, personId].map((id) => rows.find((r) => Number(r.id) === id))
    if (!f || !p || (await stoppedOf([f.email, p.email], tx)).size) return { error: 'One of them has no confirmed address, or stopped our emails.' }
    const [had] = await tx`select 1 from intros where least(founder_id, person_id) = ${Math.min(founderId, personId)} and greatest(founder_id, person_id) = ${Math.max(founderId, personId)}`
    if (had) return { error: 'These two were paired before.' }
    const [{ open }] = await tx`select count(*)::int as open from intros where founder_id = ${founderId} and state in ${tx(OPEN)}`
    if (open >= FOUNDER_OPEN) return { error: `They have ${FOUNDER_OPEN} intros open already.` }
    return { code: await insertPair(tx, toFitting(f), toFitting(p), now, 'by_hand') }
  })
}

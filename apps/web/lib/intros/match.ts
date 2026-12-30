import { isOwner, NOT_YOU } from '../booking/admin'
import { newCode } from '../booking/code'
import { now as clockNow } from '../clock'
import { INTRO_PRICE, type Field, type Meet } from '../intro-terms'
import { DAY_MS, inTx, oneAtATime, queue, type Asker, type Tx } from './base'
import { shownNow } from './shown'
import { hasBrand, isApproved, lookOfRow, stoppedOf } from './people'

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
/** Until this many people have been asked, the owner looks at each pair first. After that only at those of a founder they have not approved as they look now (known). */
export const OWNER_CHECKS = 10

/** Whether a match of this founder needs no look of the owner. With our name in the handle it always does. */
const known = (f: Row): boolean => isApproved(f) && (!hasBrand(f.handle ?? '') || isOwner(f.x_user_id))
export const LOOKS_DIFFERENT = 'They changed their profile. Have a look again.'
/** The owner lets this founder go out as they saw them (seen: lookOf), if that is how they are now. Run with their row locked. */
export async function approve(tx: Tx, f: Row, seen: string): Promise<boolean> {
  if (seen !== lookOfRow(f)) return false
  await tx`update intro_people set approved = ${seen}, look_again = false where id = ${f.id}`
  return true
}

/** The columns of intro_people the rule reads. */
export type Fitting = { id: number; kind: Meet; meets: Meet[]; builds: Field; needs: Field[] }
type Row = Record<string, any>
export const toFitting = (r: Row): Fitting => ({ id: Number(r.id), kind: r.kind, meets: r.meets, builds: r.builds, needs: r.needs })

/** Whether this founder would love to meet this person, who needs what the founder builds. "Something else" never fits by itself. */
export const fits = (founder: Fitting, person: Fitting): boolean =>
  founder.id !== person.id && person.kind !== 'other' && founder.builds !== 'other' && founder.meets.includes(person.kind) && person.needs.includes(founder.builds)

/** What the person said they need and this founder builds, or null: we never say someone needs what they did not say. */
export const statedNeed = (founder: Fitting, person: Fitting): Field | null => (founder.builds !== 'other' && person.needs.includes(founder.builds) ? founder.builds : null)

/** Whether a pair nobody was asked about yet can still go on: both take our emails, neither was turned away, and unless the owner chose it, it still fits. */
export const stillGood = (i: { byHand: boolean; need: Field | null }, f: Row, p: Row, stopped: Set<string>): boolean =>
  !f.turned_away_at && !p.turned_away_at && !stopped.has(f.email.toLowerCase()) && !stopped.has(p.email.toLowerCase()) && (i.byHand || (i.need === f.builds && fits(toFitting(f), toFitting(p))))

/** When a person last heard of someone, for the 14 days. */
const askedSince = (now: Date) => new Date(now.getTime() - ASK_EVERY_DAYS * DAY_MS)
/** Whether this person may hear of a new founder now. Run under the people lock. */
export async function mayAsk(tx: Tx, personId: number, now: Date): Promise<boolean> {
  return (await tx`select 1 from intros where person_id = ${personId} and (state = 'asked' or asked_at > ${askedSince(now)}) limit 1`).length === 0
}

type Pair = { code: string; f: Fitting; p: Fitting }
/** asked: the person is asked at once, and that email is due. */
async function insertPairs(tx: Tx, pairs: Pair[], now: Date, how: { asked?: boolean; byHand?: boolean }): Promise<void> {
  for (let i = 0; i < pairs.length; i += 1000) {
    const some = pairs.slice(i, i + 1000)
    const rows = await tx`insert into intros ${tx(some.map(({ code, f, p }) => ({
      code, founder_id: f.id, person_id: p.id, by_hand: how.byHand === true, state: how.asked ? 'asked' : 'found', need: statedNeed(f, p), price_cents: INTRO_PRICE * 100, found_at: now, asked_at: how.asked ? now : null,
    })))} returning id, code`
    if (how.asked) await queue(tx, 'ask', rows.map((r) => ({ id: Number(r.id), code: r.code })), now)
  }
}

/** Other requests get their turn at least this often while matching runs. */
const WORK_MS = 40

/**
 * Drops what the owner no longer has to look at, then makes every pair the limits allow now, among confirmed addresses that take
 * our emails. The first ten wait for the owner (found, then ask in intro.ts), and so do those of a founder the owner has not approved, and of a person who is
 * on the home page right now, as the founder could guess who it is (/admin says so); otherwise the person is asked at once. Whoever
 * waited longest is matched first, and founders take turns: the next person goes to the one with the fewest open intros, and of
 * those to the one matched longest ago, or never. ms: when they are up, the people not looked at yet wait for the next run.
 */
export async function findMatches(now: Date = clockNow(), ms = Infinity): Promise<{ made: string[]; dropped: number } | { error: string }> {
  const end = performance.now() + ms
  return inTx(async (tx) => {
    let since = performance.now()
    const breathe = async () => {
      if (performance.now() - since < WORK_MS) return
      await new Promise((r) => setImmediate(r))
      since = performance.now()
    }
    await oneAtATime(tx, 'people')
    const all = await tx`select id, kind, meets, builds, needs, other, email, name, photo_url, site, makes, handle, x_user_id, approved, look_again, turned_away_at from intro_people where email is not null order by created_at, id`
    const stopped = await stoppedOf(all.map((r) => r.email), tx)
    const byId = new Map(all.map((r) => [Number(r.id), r]))

    const waiting = await tx`select id, founder_id, person_id, by_hand, need from intros where state = 'found' for update`
    const gone = waiting.filter((i) => !stillGood({ byHand: i.by_hand, need: i.need }, byId.get(Number(i.founder_id))!, byId.get(Number(i.person_id))!, stopped)).map((i) => i.id)
    if (gone.length) await tx`update intros set state = 'dropped', ended_at = ${now} where id in ${tx(gone)}`
    await breathe()

    // Everything the limits need to know of the past, in one pass.
    const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`)
    const pairs = new Set<string>()
    const open = new Map<number, number>()
    const last = new Map<number, number>()
    const taken = new Set<number>()
    let asked = 0
    for (const i of await tx`select founder_id, person_id, state, asked_at, found_at from intros`) {
      const [f, p] = [Number(i.founder_id), Number(i.person_id)]
      pairs.add(key(f, p))
      if (OPEN.includes(i.state)) open.set(f, (open.get(f) ?? 0) + 1)
      last.set(f, Math.max(last.get(f) ?? 0, i.found_at.getTime()))
      // Someone with a pair waiting for the owner is taken too: that is their next question.
      if (i.state === 'found' || i.state === 'asked' || i.asked_at > askedSince(now)) taken.add(p)
      if (i.asked_at) asked++
    }
    await breathe()

    const reachable = all.filter((r) => !r.turned_away_at && !stopped.has(r.email.toLowerCase())).map(toFitting)
    // By what they build and whom they want to meet, so that each person is held against few founders. fits still decides.
    type Founder = Fitting & { open: number; last: number; joined: number }
    const founders = new Map<string, Founder[]>()
    for (const [joined, p] of reachable.entries()) {
      const f = { ...p, open: open.get(p.id) ?? 0, last: last.get(p.id) ?? 0, joined }
      for (const kind of f.meets) {
        const k = `${f.builds}:${kind}`
        const list = founders.get(k)
        if (list) list.push(f)
        else founders.set(k, [f])
      }
    }
    /** Whose turn it is of the two: below 0, a's. */
    const turn = (a: Founder, b: Founder) => a.open - b.open || a.last - b.last || a.joined - b.joined
    const made: Pair[] = []
    for (const person of reachable) {
      if (performance.now() >= end) break
      if (taken.has(person.id)) continue
      let next: Founder | null = null
      for (const need of person.needs) {
        for (const f of founders.get(`${need}:${person.kind}`) ?? []) {
          if (f.open < FOUNDER_OPEN && (!next || turn(f, next) < 0) && fits(f, person) && !pairs.has(key(f.id, person.id))) next = f
        }
      }
      if (next) {
        made.push({ code: newCode(), f: next, p: person })
        pairs.add(key(next.id, person.id))
        next.open++
        // After everyone matched before it, also within this run.
        next.last = now.getTime() + made.length
      }
      await breathe()
    }
    const front = new Set(await shownNow(tx))
    const atOnce = (m: Pair) => asked >= OWNER_CHECKS && known(byId.get(m.f.id)!) && !front.has(m.p.id)
    await insertPairs(tx, made.filter(atOnce), now, { asked: true })
    await insertPairs(tx, made.filter((m) => !atOnce(m)), now, {})
    return { made: made.map((m) => m.code), dropped: gone.length }
  })
}

/** The owner pairs any two, fitting or not. It still waits to be asked (ask), and the limits hold. seen: the founder as shown to them (lookOf). */
export async function pairByHand(who: Asker, founderId: number, personId: number, seen: string, now: Date = clockNow()): Promise<{ code: string } | { error: string }> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  if (!Number.isSafeInteger(founderId) || !Number.isSafeInteger(personId) || founderId === personId) return { error: 'Pick two people.' }
  return inTx(async (tx) => {
    await oneAtATime(tx, 'people')
    const rows = await tx`select id, kind, meets, builds, needs, other, email, name, photo_url, site, makes, handle, turned_away_at from intro_people where id in ${tx([founderId, personId])} and email is not null for update`
    const [f, p] = [founderId, personId].map((id) => rows.find((r) => Number(r.id) === id))
    if (!f || !p || (await stoppedOf([f.email, p.email], tx)).size) return { error: 'One of them has no confirmed address, or stopped our emails.' }
    if (f.turned_away_at || p.turned_away_at) return { error: 'You turned one of them away.' }
    const [had] = await tx`select 1 from intros where least(founder_id, person_id) = ${Math.min(founderId, personId)} and greatest(founder_id, person_id) = ${Math.max(founderId, personId)}`
    if (had) return { error: 'These two were paired before.' }
    const [{ open }] = await tx`select count(*)::int as open from intros where founder_id = ${founderId} and state in ${tx(OPEN)}`
    if (open >= FOUNDER_OPEN) return { error: `They have ${FOUNDER_OPEN} intros open already.` }
    if (!(await approve(tx, f, seen))) return { error: LOOKS_DIFFERENT }
    const code = newCode()
    await insertPairs(tx, [{ code, f: toFitting(f), p: toFitting(p) }], now, { byHand: true })
    return { code }
  })
}

/**
 * The owner wants no new intros for them, on either side, or takes that back (away: false). Pairs nobody was asked about are
 * dropped, and stay so: a pair is made once, ever. Whoever was asked already, or paid, goes on as before. They leave the
 * home page, and need a new yes to be there again. They are not told.
 */
export async function turnAway(who: Asker, personId: number, away: boolean, now: Date = clockNow()): Promise<{ ok: true } | { error: string }> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  if (!Number.isSafeInteger(personId)) return { error: 'Pick someone.' }
  return inTx(async (tx) => {
    await oneAtATime(tx, 'people')
    // Before their row, as every move of an intro does.
    if (away) await tx`update intros set state = 'dropped', ended_at = ${now} where state = 'found' and (founder_id = ${personId} or person_id = ${personId})`
    const [r] = await tx`update intro_people set turned_away_at = ${away ? now : null}, front_look = null, front_ok = false where id = ${personId} returning 1`
    return r ? { ok: true as const } : { error: 'Pick someone.' }
  })
}

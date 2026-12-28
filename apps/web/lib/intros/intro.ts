import { isOwner } from '../booking/admin'
import { BAD_CALL_LINK, cleanCallLink } from '../calls/profile'
import { now as clockNow } from '../clock'
import { sql } from '../db'
import { isTeam, isTiming, type Field, type Team, type Timing } from '../intro-terms'
import { DAY_MS, due, inTx, NOT_YOU, oneAtATime, type Asker, type DueEmail, type RefundWhy, type Tx } from './base'
import { fits, matchLock, mayAsk, toFitting } from './match'
import { stoppedOf } from './people'

/**
 * One intro (v8.1), and every move it can make. Each move is one function: it locks the row, checks who is asking and where the
 * intro is, and returns the emails that are now due. Nothing here sends an email or talks to Stripe.
 *
 *   found -> asked -> yes -> paid -> introduced -> met
 *   ends: dropped (owner), no (person), passed (founder), expired (7 days without an answer, or without a payment)
 *   money back: paid or introduced -> refunding -> refunded, by way of refund_asked when the owner has to look first
 *
 * Anyone who is not part of it gets NOT_FOUND, the same as for a code that doesn't exist.
 */

export type IntroState = 'found' | 'asked' | 'yes' | 'paid' | 'introduced' | 'met' | 'dropped' | 'no' | 'expired' | 'passed' | 'refund_asked' | 'refunding' | 'refunded'

/** Days to say yes or no, and then days to pay. */
export const ANSWER_DAYS = 7
export const PAY_DAYS = 7

export const NOT_FOUND = "We couldn't find that intro."
export const MOVED_ON = 'This has already moved on. Refresh to see where it is.'
export const TOO_LATE = 'This one has run out of time.'
export const ALREADY_PAID = 'This intro is paid already.'

export type IntroRow = {
  id: number; code: string; founderId: number; personId: number; founderX: string | null; personX: string | null; byHand: boolean; state: IntroState
  need: Field; team: Team | null; timing: Timing | null; priceCents: number; bookingLink: string | null; checkoutId: string | null; paymentId: string | null
  refundId: string | null; refundWhy: RefundWhy | null; askedAt: Date | null; answeredAt: Date | null; introducedAt: Date | null
}
export const toIntro = (r: Record<string, any>): IntroRow => ({
  id: Number(r.id), code: r.code, founderId: Number(r.founder_id), personId: Number(r.person_id), founderX: r.founder_x, personX: r.person_x, byHand: r.by_hand, state: r.state,
  need: r.need, team: r.team, timing: r.timing, priceCents: r.price_cents, bookingLink: r.booking_link, checkoutId: r.checkout_id, paymentId: r.payment_id,
  refundId: r.refund_id, refundWhy: r.refund_why, askedAt: r.asked_at, answeredAt: r.answered_at, introducedAt: r.introduced_at,
})

export const isCode = (v: unknown): v is string => typeof v === 'string' && /^[a-z2-7]{10}$/.test(v)

/** Whether this is them: signed in with that X account, or here through a link for this person (and, for an intro link, this intro). */
function is(who: Asker, i: IntroRow, personId: number, xUserId: string | null): boolean {
  if (who.xUserId && who.xUserId === xUserId) return true
  const l = who.link
  return !!l && l.personId === personId && (l.kind === 'person' || (l.kind === 'intro' && l.code === i.code))
}
export const isFounder = (who: Asker, i: IntroRow) => is(who, i, i.founderId, i.founderX)
export const isPerson = (who: Asker, i: IntroRow) => is(who, i, i.personId, i.personX)

/** Whether the time to answer, or to pay, is over. The sweep (expireDue) says the same in SQL. */
export const overdue = (i: IntroRow, now: Date): boolean =>
  (i.state === 'asked' && now.getTime() >= i.askedAt!.getTime() + ANSWER_DAYS * DAY_MS) || (i.state === 'yes' && now.getTime() >= i.answeredAt!.getTime() + PAY_DAYS * DAY_MS)

/** The intro with its row locked until the transaction ends. Also for the payment steps, which keep their checkout on it. */
export async function lockIntro(tx: Tx, code: string): Promise<IntroRow | null> {
  if (!isCode(code)) return null
  const [r] = await tx`select i.*, f.x_user_id as founder_x, p.x_user_id as person_x
    from intros i join intro_people f on f.id = i.founder_id join intro_people p on p.id = i.person_id where i.code = ${code} for update of i`
  return r ? toIntro(r) : null
}

/** emails is for the server only. */
export type Moved = { state: IntroState; emails: DueEmail[] } | { error: string }
type Change = { to: IntroState; set: Record<string, unknown>; emails?: DueEmail[] } | { error: string }

async function save(tx: Tx, i: IntroRow, c: Change): Promise<Moved> {
  if ('error' in c) return c
  await tx`update intros set ${tx({ state: c.to, ...c.set })} where id = ${i.id}`
  return { state: c.to, emails: c.emails ?? [] }
}

/** A move by a person: who may make it, from which states, and what it changes. One that comes too late ends the intro instead. */
function move(code: string, now: Date, may: (i: IntroRow) => boolean, from: IntroState[], change: (i: IntroRow, tx: Tx) => Change | Promise<Change>, first?: (tx: Tx) => Promise<unknown>): Promise<Moved> {
  return inTx(async (tx): Promise<Moved> => {
    await first?.(tx)
    const i = await lockIntro(tx, code)
    if (!i || !may(i)) return { error: NOT_FOUND }
    if (overdue(i, now)) {
      await save(tx, i, { to: 'expired', set: { ended_at: now } })
      return { error: TOO_LATE }
    }
    if (!from.includes(i.state)) return { error: i.state === 'expired' ? TOO_LATE : MOVED_ON }
    return save(tx, i, await change(i, tx))
  })
}

// ---- the owner ----

/** The owner lets the person be asked. Both must still want it: people change what they need, and stop emails. */
export async function ask(code: string, who: Asker, now: Date = clockNow()): Promise<Moved> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  return move(code, now, () => true, ['found'], async (i, tx) => {
    const rows = await tx`select * from intro_people where id in ${tx([i.founderId, i.personId])}`
    const [f, p] = [i.founderId, i.personId].map((id) => rows.find((r) => Number(r.id) === id))
    if (!f || !p || (await stoppedOf([f.email, p.email], tx)).size) return { error: 'One of them stopped our emails.' }
    // The email says "you need this, they build it": both still have to be true, unless the owner chose the pair.
    if (!i.byHand && (f.builds !== i.need || !fits(toFitting(f), toFitting(p)))) return { error: 'They changed what they build or need, so this no longer fits.' }
    if (!(await mayAsk(tx, i.personId, now))) return { error: 'We asked this person in the last two weeks.' }
    return { to: 'asked', set: { asked_at: now }, emails: [due('ask', code, [i.personId])] }
  }, matchLock)
}

/** The owner drops a pair before anyone hears of it. */
export async function drop(code: string, who: Asker, now: Date = clockNow()): Promise<Moved> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  return move(code, now, () => true, ['found'], () => ({ to: 'dropped', set: { ended_at: now } }))
}

// ---- the person ----

/** Yes, with the two things the founder sees before paying. */
export async function sayYes(code: string, who: Asker, says: { team: Team; timing: Timing }, now: Date = clockNow()): Promise<Moved> {
  return move(code, now, (i) => isPerson(who, i), ['asked'], (i) => {
    if (!isTeam(says?.team)) return { error: 'How big is your team?' }
    if (!isTiming(says?.timing)) return { error: 'When are you choosing?' }
    return { to: 'yes', set: { team: says.team, timing: says.timing, answered_at: now }, emails: [due('yes', code, [i.founderId])] }
  })
}

/** No. Nobody is told who said it. */
export const sayNo = (code: string, who: Asker, now: Date = clockNow()): Promise<Moved> =>
  move(code, now, (i) => isPerson(who, i), ['asked'], () => ({ to: 'no', set: { answered_at: now } }))

// ---- the founder ----

/** "Not this time", before paying. */
export const pass = (code: string, who: Asker, now: Date = clockNow()): Promise<Moved> =>
  move(code, now, (i) => isFounder(who, i), ['yes'], () => ({ to: 'passed', set: { ended_at: now } }))

/** "Introduce us". bookingLink: optional, on one of the calendars we know, as it goes to the other person. */
export async function introduce(code: string, who: Asker, bookingLink: string | null, now: Date = clockNow()): Promise<Moved> {
  return move(code, now, (i) => isFounder(who, i), ['paid'], (i) => {
    const typed = typeof bookingLink === 'string' ? bookingLink.trim() : ''
    const link = typed ? cleanCallLink(typed) : null
    if (typed && !link) return { error: BAD_CALL_LINK }
    return { to: 'introduced', set: { booking_link: link, introduced_at: now }, emails: [due('meet', code, [i.founderId, i.personId])] }
  })
}

/** "We met." */
export const sayMet = (code: string, who: Asker, now: Date = clockNow()): Promise<Moved> =>
  move(code, now, (i) => isFounder(who, i), ['introduced'], () => ({ to: 'met', set: { met_at: now } }))

/**
 * The founder wants the money back: not_right before the introduction, not_met after it. Their first goes straight to
 * refunding; any later one is still promised, but waits for the owner (refund_asked), so nobody can pay, read the name, take
 * the money back and do it again. Money that came too late (refund_why late) was never theirs to ask for, and does not count.
 */
export async function askRefund(code: string, who: Asker, why: 'not_right' | 'not_met', now: Date = clockNow()): Promise<Moved> {
  if (why !== 'not_right' && why !== 'not_met') return { error: MOVED_ON }
  return move(code, now, (i) => isFounder(who, i), [why === 'not_right' ? 'paid' : 'introduced'], async (i, tx) => {
    // Two intros refunded at the same moment must not both be the first.
    await oneAtATime(tx, 'refund')
    // By address too: the same founder may have a row with X and one without.
    const [before] = await tx`select 1 from intros o join intro_people f on f.id = o.founder_id
      where o.id <> ${i.id} and o.refund_why in ('not_right', 'not_met')
        and (f.id = ${i.founderId} or lower(f.email) = (select lower(email) from intro_people where id = ${i.founderId})) limit 1`
    return before ? { to: 'refund_asked', set: { refund_why: why, refund_asked_at: now } } : { to: 'refunding', set: { refund_why: why, refunding_at: now } }
  })
}

/** The owner's tap on a refund that waited. */
export async function approveRefund(code: string, who: Asker, now: Date = clockNow()): Promise<Moved> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  return move(code, now, () => true, ['refund_asked'], () => ({ to: 'refunding', set: { refunding_at: now } }))
}

// ---- the payment steps (called by the server once Stripe has answered, never by a page) ----

/**
 * Stripe says this intro is paid; the caller has checked amount, currency and metadata. After a yes it counts, also in the hour
 * between its last day and the sweep. On an intro that has ended the money goes straight back (state refunding). Twice is fine;
 * a second, different payment is refused with ALREADY_PAID, for the caller to return.
 */
export async function markPaid(code: string, paid: { checkoutId: string; paymentId: string }, now: Date = clockNow()): Promise<Moved> {
  return inTx(async (tx): Promise<Moved> => {
    const i = await lockIntro(tx, code)
    if (!i) return { error: NOT_FOUND }
    if (i.paymentId) return i.paymentId === paid.paymentId ? { state: i.state, emails: [] } : { error: ALREADY_PAID }
    const set = { checkout_id: paid.checkoutId, payment_id: paid.paymentId, paid_at: now }
    if (i.state === 'yes') return save(tx, i, { to: 'paid', set })
    if (i.state === 'expired' || i.state === 'passed') return save(tx, i, { to: 'refunding', set: { ...set, refund_why: 'late', refunding_at: now } })
    return { error: MOVED_ON }
  })
}

/** Stripe took the refund. Twice is fine. The email says the money is on its way, so it is due only now. */
export async function markRefunded(code: string, refundId: string, now: Date = clockNow()): Promise<Moved> {
  return inTx(async (tx): Promise<Moved> => {
    const i = await lockIntro(tx, code)
    if (!i) return { error: NOT_FOUND }
    if (i.state === 'refunded' && i.refundId === refundId) return { state: i.state, emails: [] }
    if (i.state !== 'refunding') return { error: MOVED_ON }
    return save(tx, i, { to: 'refunded', set: { refund_id: refundId, refunded_at: now }, emails: [due('refund', code, [i.founderId], i.refundWhy!)] })
  })
}

// ---- the clock ----

/** Ends every question nobody answered and every yes nobody paid for. Returns how many. A row someone holds is left for the next hour. */
export async function expireDue(now: Date = clockNow()): Promise<number> {
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS)
  const rows = await sql`update intros set state = 'expired', ended_at = ${now} where id in (
    select id from intros where (state = 'asked' and asked_at <= ${before(ANSWER_DAYS)}) or (state = 'yes' and answered_at <= ${before(PAY_DAYS)})
    for update skip locked) returning id`
  return rows.length
}

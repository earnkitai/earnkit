import { isOwner, NOT_YOU } from '../booking/admin'
import { BAD_CALL_LINK, cleanCallLink } from '../calls/profile'
import { now as clockNow } from '../clock'
import { sql } from '../db'
import { isTeam, isTiming, type Field, type Meet, type Team, type Timing } from '../intro-terms'
import { DAY_MS, inTx, oneAtATime, queue, type Asker, type IntroEmailKind, type OwnerWhy, type RefundWhy, type Tx } from './base'
import { addressKey } from './links'
import { mayAsk, statedNeed, stillGood, toFitting } from './match'
import { hasStopped, opens, stoppedOf } from './people'

/**
 * One intro (v8.1), and every move it can make. Each move is one function: it locks the row, checks who is asking and where the
 * intro is, and writes the email that is now due with it (queue). Nothing here sends an email or talks to Stripe.
 *
 *   found -> asked -> yes -> paid -> introduced -> met
 *   ends: dropped (owner, or one of the two stopped our emails), no (person), passed (founder), expired (7 days without an
 *         answer, or without a payment)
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
export const NO_LONGER_FITS = 'This no longer fits, or one of them stopped our emails. We dropped it.'
/** To the owner (settleByHand). */
export const NOTHING_STUCK = 'Nothing here can be settled by hand.'
/** To the person, who said stop and then yes. */
export const EMAILS_OFF = 'You stopped our emails, so we could not introduce you. Turn them on again first.'
/** To the founder, who said stop and then "Introduce us": the introduction is an email to them too. */
export const FOUNDER_EMAILS_OFF = 'The introduction is an email to you both, and you stopped our emails. Turn them on again first.'
/** To the founder: the person can't be reached any more. After paying, the money is theirs to take back (askRefund). */
export const UNREACHABLE = "We can't reach this person any more, so we can't introduce you."

export type IntroRow = {
  id: number; code: string; founderId: number; personId: number; founderX: string | null; personX: string | null; founderEmail: string; personEmail: string
  byHand: boolean; state: IntroState; need: Field | null; kind: Meet | null; team: Team | null; timing: Timing | null; priceCents: number; bookingLink: string | null; checkoutId: string | null; checkoutKey: string | null; paymentId: string | null
  refundId: string | null; refundWhy: RefundWhy | null; askedAt: Date | null; answeredAt: Date | null; introducedAt: Date | null; refundingAt: Date | null; ownerWhy: OwnerWhy | null
}
export const toIntro = (r: Record<string, any>): IntroRow => ({
  id: Number(r.id), code: r.code, founderId: Number(r.founder_id), personId: Number(r.person_id), founderX: r.founder_x, personX: r.person_x, founderEmail: r.founder_email, personEmail: r.person_email,
  byHand: r.by_hand, state: r.state, need: r.need, kind: r.kind, team: r.team, timing: r.timing, priceCents: r.price_cents, bookingLink: r.booking_link, checkoutId: r.checkout_id, checkoutKey: r.checkout_key, paymentId: r.payment_id,
  refundId: r.refund_id, refundWhy: r.refund_why, askedAt: r.asked_at, answeredAt: r.answered_at, introducedAt: r.introduced_at, refundingAt: r.refunding_at, ownerWhy: r.owner_why,
})

export const isCode = (v: unknown): v is string => typeof v === 'string' && /^[a-z2-7]{10}$/.test(v)

/** Whether this is them: signed in with that X account, or here through a link for this person (and, for an intro link, this intro). */
function is(who: Asker, i: IntroRow, id: number, xUserId: string | null, email: string): boolean {
  if (who.xUserId && who.xUserId === xUserId) return true
  const l = who.link
  return !!l && opens(l, { id, email }) && (l.kind === 'person' || (l.kind === 'intro' && l.code === i.code))
}
export const isFounder = (who: Asker, i: IntroRow) => is(who, i, i.founderId, i.founderX, i.founderEmail)
export const isPerson = (who: Asker, i: IntroRow) => is(who, i, i.personId, i.personX, i.personEmail)

/**
 * Whether the time to answer, or to pay, is over: the same for every move, for the pages, and for the sweep (expireDue, in SQL).
 * Not while a Stripe page is open for it (checkout_id): the founder may be paying right now, and that payment counts.
 */
export const overdue = (i: IntroRow, now: Date): boolean =>
  (i.state === 'asked' && now.getTime() >= i.askedAt!.getTime() + ANSWER_DAYS * DAY_MS) ||
  (i.state === 'yes' && !i.checkoutId && now.getTime() >= i.answeredAt!.getTime() + PAY_DAYS * DAY_MS)

/** An intro with who its two people are, for toIntro. */
export const COLUMNS = `i.id, i.code, i.founder_id, i.person_id, i.by_hand, i.state, i.need, i.kind, i.team, i.timing, i.price_cents, i.booking_link, i.checkout_id, i.checkout_key, i.payment_id,
  i.refund_id, i.refund_why, i.asked_at, i.answered_at, i.introduced_at, i.refunding_at, i.owner_why, f.x_user_id as founder_x, p.x_user_id as person_x, f.email as founder_email, p.email as person_email`

/** The intro with its row locked until the transaction ends. Also for the payment steps, which keep their checkout on it. */
export async function lockIntro(tx: Tx, code: string): Promise<IntroRow | null> {
  if (!isCode(code)) return null
  const [r] = await tx`select ${tx.unsafe(COLUMNS)}
    from intros i join intro_people f on f.id = i.founder_id join intro_people p on p.id = i.person_id where i.code = ${code} for update of i`
  return r ? toIntro(r) : null
}

export type Moved = { state: IntroState } | { error: string }
/** says: the answer to whoever pressed, when the intro ended instead of doing what they asked. */
type Change = { to: IntroState; set: Record<string, unknown>; email?: IntroEmailKind; says?: string } | { error: string }

async function save(tx: Tx, i: IntroRow, c: Change, now: Date): Promise<Moved> {
  if ('error' in c) return c
  await tx`update intros set ${tx({ state: c.to, ...c.set })} where id = ${i.id}`
  if (c.email) await queue(tx, c.email, [{ id: i.id, code: i.code }], now)
  return c.says ? { error: c.says } : { state: c.to }
}
/** Nothing left for the owner to solve. */
const SOLVED = { owner_why: null, owner_since: null }
const late = (now: Date): Change => ({ to: 'expired', set: { ended_at: now }, says: TOO_LATE })

/** A move by a person: who may make it, from which states, and what it changes. One that comes too late ends the intro instead. */
function move(code: string, now: Date, may: (i: IntroRow) => boolean, from: IntroState[], change: (i: IntroRow, tx: Tx) => Change | Promise<Change>, lock?: 'people'): Promise<Moved> {
  return inTx(async (tx): Promise<Moved> => {
    if (lock) await oneAtATime(tx, lock)
    const i = await lockIntro(tx, code)
    if (!i || !may(i)) return { error: NOT_FOUND }
    if (overdue(i, now)) return save(tx, i, late(now), now)
    if (!from.includes(i.state)) return { error: i.state === 'expired' ? TOO_LATE : MOVED_ON }
    return save(tx, i, await change(i, tx), now)
  })
}

// ---- the owner ----

/** The owner lets the person be asked. What changed since they were paired ends it here: the email must be true when it goes. */
export async function ask(code: string, who: Asker, now: Date = clockNow()): Promise<Moved> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  return move(code, now, () => true, ['found'], async (i, tx) => {
    const rows = await tx`select id, kind, meets, builds, needs, email from intro_people where id in ${tx([i.founderId, i.personId])}`
    const [f, p] = [i.founderId, i.personId].map((id) => rows.find((r) => Number(r.id) === id)!)
    if (!stillGood(i, f, p, await stoppedOf([f.email, p.email], tx))) return { to: 'dropped', set: { ended_at: now }, says: NO_LONGER_FITS }
    if (!(await mayAsk(tx, i.personId, now))) return { error: 'We asked this person in the last two weeks.' }
    return { to: 'asked', set: { asked_at: now, need: statedNeed(toFitting(f), toFitting(p)) }, email: 'ask' }
  }, 'people')
}

/** The owner drops a pair before anyone hears of it. */
export async function drop(code: string, who: Asker, now: Date = clockNow()): Promise<Moved> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  return move(code, now, () => true, ['found'], () => ({ to: 'dropped', set: { ended_at: now } }))
}

// ---- the person ----

/** Yes, with the two things the founder sees before paying. */
export async function sayYes(code: string, who: Asker, says: { team: Team; timing: Timing }, now: Date = clockNow()): Promise<Moved> {
  return move(code, now, (i) => isPerson(who, i), ['asked'], async (i, tx) => {
    if (!isTeam(says?.team)) return { error: 'How big is your team?' }
    if (!isTiming(says?.timing)) return { error: 'When are you choosing?' }
    if (await hasStopped(i.personEmail, tx)) return { error: EMAILS_OFF }
    const [p] = await tx`select kind from intro_people where id = ${i.personId}`
    return { to: 'yes', set: { kind: p.kind, team: says.team, timing: says.timing, answered_at: now }, email: 'yes' }
  })
}

/** No. Nobody is told who said it. */
export const sayNo = (code: string, who: Asker, now: Date = clockNow()): Promise<Moved> =>
  move(code, now, (i) => isPerson(who, i), ['asked'], () => ({ to: 'no', set: { answered_at: now } }))

// ---- the founder ----

/** "Not this time", before paying. The founder's page calls passAndClose (lib/intros/pay.ts), which also closes an open Stripe page. */
export const pass = (code: string, who: Asker, now: Date = clockNow()): Promise<Moved> =>
  move(code, now, (i) => isFounder(who, i), ['yes'], () => ({ to: 'passed', set: { ended_at: now } }))

/**
 * Whether this founder may go to Stripe now. For the payment step, on a row it has locked (lockIntro), before it makes or reuses
 * a Stripe page. On an error that transaction must still commit, as it may have ended the intro. Someone who stopped our emails can't be introduced, so they can't be sold: that ends the intro.
 */
export async function mayPay(tx: Tx, i: IntroRow, who: Asker, now: Date = clockNow()): Promise<{ ok: true } | { error: string }> {
  if (!isFounder(who, i)) return { error: NOT_FOUND }
  const end = (c: Change) => save(tx, i, c, now) as Promise<{ error: string }>
  if (overdue(i, now)) return end(late(now))
  if (i.state !== 'yes') return { error: i.state === 'expired' ? TOO_LATE : MOVED_ON }
  if (await hasStopped(i.personEmail, tx)) return end({ to: 'dropped', set: { ended_at: now }, says: UNREACHABLE })
  return { ok: true }
}

/**
 * "Introduce us". bookingLink: optional, on one of the calendars we know, as it goes to the other person. Refused when that
 * person stopped our emails after the payment: the founder's page offers the money back instead. Also when the founder did: they
 * paid for that email, and can turn our emails on again.
 */
export async function introduce(code: string, who: Asker, bookingLink: string | null, now: Date = clockNow()): Promise<Moved> {
  return move(code, now, (i) => isFounder(who, i), ['paid'], async (i, tx) => {
    if (await hasStopped(i.personEmail, tx)) return { error: UNREACHABLE }
    if (await hasStopped(i.founderEmail, tx)) return { error: FOUNDER_EMAILS_OFF }
    const typed = typeof bookingLink === 'string' ? bookingLink.trim() : ''
    const link = typed ? cleanCallLink(typed) : null
    if (typed && !link) return { error: BAD_CALL_LINK }
    return { to: 'introduced', set: { booking_link: link, introduced_at: now }, email: 'meet' }
  })
}

/** "We met." */
export const sayMet = (code: string, who: Asker, now: Date = clockNow()): Promise<Moved> =>
  move(code, now, (i) => isFounder(who, i), ['introduced'], () => ({ to: 'met', set: { met_at: now } }))

/**
 * The founder wants the money back: not_right before the introduction, not_met after it. Their first goes straight to
 * refunding; any later one is still promised, but waits for the owner (refund_asked), so nobody can pay, read the name, take
 * the money back and do it again. Earlier ones are found by the founder's row, the address they had when they paid, and the
 * card. When the introduction can't happen because the person stopped our emails, it always goes straight back and counts for
 * nothing; so does money that came too late (markPaid).
 */
export async function askRefund(code: string, who: Asker, why: 'not_right' | 'not_met', now: Date = clockNow()): Promise<Moved> {
  if (why !== 'not_right' && why !== 'not_met') return { error: MOVED_ON }
  return move(code, now, (i) => isFounder(who, i), [why === 'not_right' ? 'paid' : 'introduced'], async (i, tx) => {
    if (i.state === 'paid' && (await hasStopped(i.personEmail, tx))) return { to: 'refunding', set: { refund_why: 'stopped', refunding_at: now } }
    // Two intros refunded at the same moment must not both be the first.
    await oneAtATime(tx, 'refund')
    const [before] = await tx`select 1 from intros o join intros me on me.id = ${i.id}
      where o.id <> me.id and o.refund_why in ('not_right', 'not_met')
        and (o.founder_id = me.founder_id or o.founder_address = me.founder_address or o.card_fingerprint = me.card_fingerprint) limit 1`
    return before ? { to: 'refund_asked', set: { refund_why: why, refund_asked_at: now } } : { to: 'refunding', set: { refund_why: why, refunding_at: now } }
  })
}

/** The owner's tap on a refund that waited. */
export async function approveRefund(code: string, who: Asker, now: Date = clockNow()): Promise<Moved> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  return move(code, now, () => true, ['refund_asked'], () => ({ to: 'refunding', set: { refunding_at: now } }))
}

/**
 * The owner solved it outside Stripe. An intro (code): a refund that Stripe refused, or that failed, is closed as paid back; a page that Stripe
 * doesn't know, or that names another intro, is let go of, so the founder can pay on a new one. A payment we never counted (paymentId): the
 * same as a refund. Not while a refund is on its way at Stripe, or while we can't see what Stripe did: then the money could go
 * back twice. Nobody is mailed.
 */
export async function settleByHand(what: { code: string } | { paymentId: string }, who: Asker, now: Date = clockNow()): Promise<Moved | { ok: true }> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  if ('paymentId' in what) {
    const done = await sql`update intro_returns set done_at = ${now}, by_hand_why = owner_why, by_hand_at = ${now}, owner_why = null, owner_since = null
      where payment_id = ${what.paymentId} and done_at is null and owner_why in ('refused', 'failed') returning 1`
    return done.length ? { ok: true } : { error: NOTHING_STUCK }
  }
  return inTx(async (tx): Promise<Moved> => {
    const i = await lockIntro(tx, what.code)
    if (!i) return { error: NOT_FOUND }
    const byHand = { by_hand_why: i.ownerWhy, by_hand_at: now, ...SOLVED }
    if (i.state === 'refunding' && (i.ownerWhy === 'refused' || i.ownerWhy === 'failed')) return save(tx, i, { to: 'refunded', set: { refunded_at: now, ...byHand } }, now)
    if (!i.paymentId && (i.ownerWhy === 'page_unknown' || i.ownerWhy === 'page_other')) return save(tx, i, { to: i.state, set: { checkout_id: null, ...byHand } }, now)
    return { error: NOTHING_STUCK }
  })
}

// ---- the mailer ----

/**
 * "Introduce us" was pressed, but one of the two stopped our emails before that email went out. The person: the money goes straight
 * back, and it does not count as the founder's first refund. The founder: back to paid and the email is no longer due, so they can
 * turn our emails on and press it again, or take the money back. Refused when the email did go out; and for the founder also when it
 * may have (maybe), as those two may be talking already. From here on that email may not be sent any more: the mailer sends it only while
 * the intro is introduced.
 */
export function notIntroduced(code: string, now: Date = clockNow(), maybe = false): Promise<Moved> {
  return move(code, now, () => true, ['introduced'], async (i, tx) => {
    const key = `meet:${i.code}`
    if ((await tx`select 1 from intro_emails where dedupe_key = ${key} and sent_at is not null`).length) return { error: MOVED_ON }
    if (await hasStopped(i.personEmail, tx)) return { to: 'refunding', set: { refund_why: 'stopped', refunding_at: now } }
    if (maybe || !(await hasStopped(i.founderEmail, tx))) return { error: MOVED_ON }
    await tx`delete from intro_emails where dedupe_key = ${key}`
    return { to: 'paid', set: { introduced_at: null } }
  })
}

// ---- the payment steps (called by the server once Stripe has answered, never by a page) ----

/**
 * Stripe says this intro is paid; the caller has checked amount, currency and metadata. After a yes it counts, however late. On an
 * intro that has ended the money goes straight back (state refunding). card: Stripe's fingerprint of the card, when it gives one.
 * Twice is fine; a second, different payment is refused with ALREADY_PAID, for the caller to return. One that is already on its
 * way back (intro_returns) never counts.
 */
export async function markPaid(code: string, paid: { checkoutId: string; paymentId: string; card?: string | null }, now: Date = clockNow()): Promise<Moved> {
  return inTx(async (tx): Promise<Moved> => {
    const i = await lockIntro(tx, code)
    if (!i) return { error: NOT_FOUND }
    if (i.paymentId) return i.paymentId === paid.paymentId ? { state: i.state } : { error: ALREADY_PAID }
    if ((await tx`select 1 from intro_returns where payment_id = ${paid.paymentId}`).length) return { error: MOVED_ON }
    const set = { checkout_id: paid.checkoutId, payment_id: paid.paymentId, card_fingerprint: paid.card ?? null, founder_address: addressKey(i.founderEmail), paid_at: now, ...SOLVED }
    if (i.state === 'yes') return save(tx, i, { to: 'paid', set }, now)
    if (['expired', 'passed', 'dropped', 'no'].includes(i.state)) return save(tx, i, { to: 'refunding', set: { ...set, refund_why: 'late', refunding_at: now } }, now)
    return { error: MOVED_ON }
  })
}

/** Stripe accepted the refund, but the money is still on its way. The email says just that, so it is due now. Twice is fine. */
export const markRefundSent = (code: string, refundId: string, now: Date = clockNow()): Promise<Moved> => refundIs(code, refundId, { to: 'refunding', set: {} }, now)
/** Stripe says the refund succeeded. Twice is fine. The email is due now, unless it was when the refund was accepted. */
export const markRefunded = (code: string, refundId: string, now: Date = clockNow()): Promise<Moved> => refundIs(code, refundId, { to: 'refunded', set: { refunded_at: now, ...SOLVED } }, now)

function refundIs(code: string, refundId: string, c: { to: IntroState; set: Record<string, unknown> }, now: Date): Promise<Moved> {
  return inTx(async (tx): Promise<Moved> => {
    const i = await lockIntro(tx, code)
    if (!i) return { error: NOT_FOUND }
    if (i.state === 'refunded' && i.refundId === refundId) return { state: i.state }
    if (i.state !== 'refunding') return { error: MOVED_ON }
    return save(tx, i, { to: c.to, set: { refund_id: refundId, ...c.set }, email: 'refund' }, now)
  })
}

// ---- the clock ----

/** Ends every question nobody answered and every yes nobody is paying for (overdue). Returns how many. A row someone holds is left for the next hour. */
export async function expireDue(now: Date = clockNow()): Promise<number> {
  const before = (days: number) => new Date(now.getTime() - days * DAY_MS)
  const rows = await sql`update intros set state = 'expired', ended_at = ${now} where id in (
    select id from intros where (state = 'asked' and asked_at <= ${before(ANSWER_DAYS)}) or (state = 'yes' and checkout_id is null and answered_at <= ${before(PAY_DAYS)})
    for update skip locked) returning id`
  return rows.length
}

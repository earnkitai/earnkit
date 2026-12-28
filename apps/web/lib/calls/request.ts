import type { TransactionSql } from 'postgres'
import { newCode } from '../booking/code'
import type { Booking, Event, EventInput } from '../booking/machine'
import { answer, bookPerMinute, openRequestsFull, refuseCounter, takeCounter, withdrawRequest } from '../booking/request'
import { openDecision, type Side } from '../booking/call-rules'
import { act, getBooking, insertRequest } from '../booking/store'
import { now as clockNow } from '../clock'
import { liveCreatorByHandle } from '../creator'
import { currentChainId } from '../chain/config'
import { sql } from '../db'
import { MAX_CALL_BRIEF, MIN_CALL_PRICE } from '../formats'
import { normaliseHandle } from '../handle'
import { checkEmail, setEmailFor } from '../home'
import { notifyCall } from '../notify'
import { payoutAllowed, TOO_MANY as PAYOUT_TOO_MANY } from '../payout'
import { MAX_PRICE } from '../prices'
import { makeLimiter } from '../rate-limit'
import { canRequest } from '../request-rules'
import { BAD_CALL_LINK, cleanCallLink, hasCallLink, setCallLink } from './profile'

/**
 * Asking for a call and everything the two people do with it afterwards (v8.0). The web's actions and the assistants (v8.1)
 * only say who is signed in and call these: every rule, limit and "is this theirs" check is here or in lib/booking.
 *
 * Anyone who is not one of the two gets NOT_FOUND, the same as for a code that doesn't exist, before anything settles.
 */

export const NOT_FOUND = 'Booking not found.'
const SIGN_IN = 'Sign in again.'
const TOO_MANY = 'Too many tries. Wait a minute.'
const BAD_EMAIL = "We couldn't read that email address."
const PICK_TIME = 'Pick a time.'
const CODE = /^[a-z2-7]{10}$/

type Result<T = Booking> = Promise<T | { error: string }>

// ---- limits, per person, one store per process even across route bundles ----

type Limiter = ReturnType<typeof makeLimiter>
const g = globalThis as { __kitCallAsks?: Limiter; __kitCallActs?: Limiter }
const askAllowed: Limiter = (k) => (g.__kitCallAsks ??= makeLimiter(bookPerMinute(), 60_000, 10_000, { evict: true }))(k)
const actAllowed: Limiter = (k) => (g.__kitCallActs ??= makeLimiter(3 * bookPerMinute(), 60_000, 10_000, { evict: true }))(k)

/** Asks in 24 hours, counted from the bookings, closed ones too: taking one back and asking again still writes to the person. */
const ASKS_A_DAY_EACH = 3
const ASKS_A_DAY = 10

/** Whether this founder asked often enough for today. Runs under their lock (openRequestsFull), so asks sent at once can't all pass. */
async function askedEnough(tx: TransactionSql, founderId: number, creatorId: number, who: string, now: Date): Promise<{ error: string } | null> {
  const [{ each, all }] = await tx`
    select (count(*) filter (where creator_id = ${creatorId}))::int as each, count(*)::int as all from bookings
    where chain_id = ${currentChainId()} and founder_id = ${founderId} and format = 'call' and created_at > ${new Date(now.getTime() - 24 * 3600_000)}`
  if (each >= ASKS_A_DAY_EACH) return { error: `You asked ${who} ${ASKS_A_DAY_EACH} times in the last day. You can ask again tomorrow.` }
  return all >= ASKS_A_DAY ? { error: `You asked for ${ASKS_A_DAY} calls in the last day. You can ask for more tomorrow.` } : null
}

/** What someone typed, without control characters (Postgres refuses a NUL); line breaks and tabs stay. */
const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/[^\P{Cc}\n\t]/gu, '').trim() : '')

// ---- asking ----

/** As a form or an assistant sends it. topic: one of the person's call_for. The price is never sent: it is read from their row. */
export type AskInput = { handle: string; topic: string; note: string; email?: string }

/** The founder asks for a call. Free: no money moves and nothing is signed. */
export async function askForCall(founderXId: string, input: AskInput, now: Date = clockNow()): Result<{ code: string }> {
  if (!askAllowed(String(founderXId))) return { error: TOO_MANY }
  const i = (input ?? {}) as Partial<AskInput>
  const h = normaliseHandle(typeof i.handle === 'string' ? i.handle : '')
  const page = h ? await liveCreatorByHandle(h) : null
  if (!page?.call) return { error: `${h ? `@${page?.handle ?? h}` : 'This person'} isn't taking calls right now.` }
  const { call } = page
  const topic = call.for.find((t) => t === i.topic)
  if (!topic) return { error: 'Pick what the call is about.' }
  const brief = text(i.note)
  if (!brief) return { error: "Add a line about what you'd like to talk about." }
  if (brief.length > MAX_CALL_BRIEF) return { error: `There's room for ${MAX_CALL_BRIEF} characters here.` }
  const email = text(i.email)
  if (checkEmail(email)) return { error: BAD_EMAIL }

  const [founder] = await sql`select id, x_followers, x_verified from creators where x_user_id = ${founderXId}`
  if (!founder) return { error: SIGN_IN }
  const [person] = await sql`select id from creators where handle_lc = ${h} and live and call_on`
  if (!person) return { error: `@${page.handle} isn't taking calls right now.` }
  if (Number(person.id) === Number(founder.id)) return { error: "You can't book yourself." }
  const ok = canRequest({ followers: founder.x_followers == null ? null : Number(founder.x_followers), verified: founder.x_verified == null ? null : founder.x_verified === true }, page.rule, page.handle)
  if ('error' in ok) return ok

  const made = (await sql.begin(async (tx) => {
    const full = await openRequestsFull(tx as unknown as TransactionSql, Number(founder.id), Number(person.id), `@${page.handle}`)
    if (full) return full
    const enough = await askedEnough(tx as unknown as TransactionSql, Number(founder.id), Number(person.id), `@${page.handle}`, now)
    if (enough) return enough
    return insertRequest(
      { code: newCode(), creatorId: Number(person.id), founderId: Number(founder.id), format: 'call', brief, priceCents: call.price * 100, preferredAt: null, link: null, mustTag: null, callTopic: topic, now },
      tx as unknown as Parameters<typeof insertRequest>[1],
    )
  })) as Booking | { error: string }
  if ('error' in made) return made
  // Before the notices, so a new address already gets the answers.
  if (email && 'error' in (await setEmailFor(founderXId, email))) console.error('calls: email not saved')
  await notifyCall(made, now)
  return { code: made.code }
}

// ---- who is asking ----

/** The call, and which side of it this person is on. Null for anyone else, an unknown code and a booking that is not a call. */
async function mine(code: string, xUserId: string): Promise<{ b: Booking; side: Side } | null> {
  if (typeof code !== 'string' || !CODE.test(code) || typeof xUserId !== 'string') return null
  const b = await getBooking(code)
  if (!b || b.format !== 'call') return null
  const [me] = await sql`select id from creators where x_user_id = ${xUserId}`
  const id = me ? Number(me.id) : null
  return id === b.creatorId ? { b, side: 'creator' } : id === b.founderId ? { b, side: 'founder' } : null
}

/** Every action on a call: the limit, then who is asking, then the action itself. */
async function guarded(code: string, xUserId: string, run: (m: { b: Booking; side: Side }) => Result): Result {
  if (!actAllowed(String(xUserId))) return { error: TOO_MANY }
  const m = await mine(code, xUserId)
  return m ? run(m) : { error: NOT_FOUND }
}
/** One event of the state machine, which says who may do what and when. */
const event = (code: string, xUserId: string, e: Event, input: EventInput, now: Date) =>
  guarded(code, xUserId, async () => {
    const r = await act(code, { xUserId }, e, input, now)
    // act tried to move the money. When it is not there yet, the other side hears now that it is on its way; else the one
    // notice that it arrived says it all.
    if (!('error' in r) && openDecision(r)) await notifyCall(r, now, true)
    return r
  })

// ---- the person answers ----

/** Asked for only when missing: the payout wallet (or a name for it) and the booking link. A new one replaces the saved one. */
export type AnswerInput = { payout?: string; via?: string; link?: string; email?: string }

async function answered(code: string, xUserId: string, e: 'accept' | 'counter', input: AnswerInput, eventInput: EventInput, now: Date): Result {
  return guarded(code, xUserId, async ({ side }) => {
    if (side !== 'creator') return act(code, { xUserId }, e, eventInput, now) // refused by the role check there
    const i = input ?? {}
    const link = text(i.link)
    if (link && !cleanCallLink(link)) return { error: BAD_CALL_LINK }
    if (!link && !(await hasCallLink(xUserId))) return { error: 'Add your booking link, so they can pick a time once they paid.' }
    const email = text(i.email)
    if (checkEmail(email)) return { error: BAD_EMAIL }
    const payout = text(i.payout)
    if (payout && !payoutAllowed(xUserId)) return { error: PAYOUT_TOO_MANY }
    return answer(code, xUserId, e, { payout, via: i.via, email }, now, () => eventInput, link ? { save: () => setCallLink(xUserId, link) } : {})
  })
}

/** Yes. The founder has 48 hours to pay. */
export const acceptCall = (code: string, xUserId: string, input: AnswerInput = {}, now: Date = clockNow()): Result => answered(code, xUserId, 'accept', input, {}, now)

/** One other price, in whole dollars. The wallet and the link are asked for now, because the founder's yes needs nothing more. */
export async function counterCall(code: string, xUserId: string, input: AnswerInput & { price: number; note?: string }, now: Date = clockNow()): Result {
  const price = input?.price
  if (!Number.isInteger(price) || price < MIN_CALL_PRICE || price > MAX_PRICE) {
    // Never before knowing whose booking it is.
    return guarded(code, xUserId, async () => ({ error: `Pick a price from $${MIN_CALL_PRICE} to $${MAX_PRICE.toLocaleString('en-US')}, in whole dollars.` }))
  }
  return answered(code, xUserId, 'counter', input, { priceCents: price * 100, note: text(input.note) }, now)
}

/** Why not, as the founder reads it. note: their own words, at most 500 characters. */
export const DECLINE_REASONS = { not_a_fit: 'Not a fit this time', no_time: 'No time right now' } as const
export type DeclineReason = keyof typeof DECLINE_REASONS | 'note'
export function declineCall(code: string, xUserId: string, input: { reason: DeclineReason; note?: string }, now: Date = clockNow()): Result {
  const k = input?.reason
  const reason = k === 'not_a_fit' || k === 'no_time' ? DECLINE_REASONS[k] : k === 'note' ? text(input.note) : ''
  return event(code, xUserId, 'decline', { reason }, now)
}

// ---- the founder answers, before paying ----

export const takeCallPrice = (code: string, xUserId: string, now: Date = clockNow()): Result => guarded(code, xUserId, () => takeCounter(code, xUserId, now))
export const refuseCallPrice = (code: string, xUserId: string, now: Date = clockNow()): Result => guarded(code, xUserId, () => refuseCounter(code, xUserId, now))
export const withdrawCall = (code: string, xUserId: string, now: Date = clockNow()): Result => guarded(code, xUserId, () => withdrawRequest(code, xUserId, now))

// ---- the time ----

/** A full ISO time with its zone ("2027-01-05T14:00Z", "...+05:30"), to the minute. Undefined for anything else: the machine then asks for one. */
function parseTime(v: unknown): Date | undefined {
  const m = typeof v === 'string' ? /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.exec(v) : null
  if (!m) return undefined
  // 2027-02-31 would roll into March.
  const day = new Date(`${m[1]}T00:00:00Z`)
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== m[1]) return undefined
  const t = new Date(v as string).getTime()
  return Number.isNaN(t) ? undefined : new Date(Math.floor(t / 60_000) * 60_000)
}

/** Enters the time, corrects it or moves it: either side, by the rules in call-rules.ts (setTime). */
export const setCallTime = (code: string, xUserId: string, at: string, now: Date = clockNow()): Result =>
  guarded(code, xUserId, async () => {
    const callAt = parseTime(at)
    return callAt ? act(code, { xUserId }, 'set_time', { callAt }, now) : { error: PICK_TIME }
  })
/** The founder's "That works". at: the time they were shown, so they never agree to one they haven't seen. */
export const agreeCallTime = (code: string, xUserId: string, at: string, now: Date = clockNow()): Result => event(code, xUserId, 'agree_time', { callAt: parseTime(at) }, now)

// ---- calling it off, and how it went ----

/**
 * Either side, once paid. The person's refunds at once, the founder's after the time the person has to answer. shown: the
 * refund time they read (CallCan.off.refunds); when it is no longer true nothing is called off, and the answer is REFUND_CHANGED.
 */
export const callOff = (code: string, xUserId: string, now: Date = clockNow(), shown?: string): Result => event(code, xUserId, 'call_off', shown === undefined ? {} : { refundShown: shown }, now)
/** The person: "We already had the call". */
export const hadCall = (code: string, xUserId: string, input: { note?: string } = {}, now: Date = clockNow()): Result => event(code, xUserId, 'had_call', { note: text(input?.note) }, now)
/** "It went fine": pays at once from the founder, only noted from the person. */
export const callWentFine = (code: string, xUserId: string, now: Date = clockNow()): Result => event(code, xUserId, 'confirm', {}, now)
/** no_show: the other side didn't come (they have 24 hours to answer). other: straight to the owner. */
export const reportCall = (code: string, xUserId: string, input: { what: 'no_show' | 'other'; note?: string }, now: Date = clockNow()): Result =>
  event(code, xUserId, 'report', { report: input?.what, note: text(input?.note) }, now)
/** The other side's answer to a no-show report or to "we already had the call". */
export const answerCallReport = (code: string, xUserId: string, input: { answer: 'agree' | 'disagree'; note?: string }, now: Date = clockNow()): Result =>
  event(code, xUserId, 'answer_report', { answer: input?.answer, note: text(input?.note) }, now)
/** One more note from each side while the owner decides. */
export const addCallNote = (code: string, xUserId: string, note: string, now: Date = clockNow()): Result => event(code, xUserId, 'add_note', { note: text(note) }, now)

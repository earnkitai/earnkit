'use server'

import { creatorByXUserId } from '../../../lib/creator'
import { NEED_EMAIL } from '../../../lib/need-email'
import { headers } from 'next/headers'
import { isAddress, type Address, type Hex } from 'viem'
import { getSession } from '../../../lib/auth/session'
import { preparePayment, submitSignature, usdcBalance, type Prepared } from '../../../lib/booking/pay'
import { prepareLock, submitLock } from '../../../lib/booking/lock'
import { flagBooking } from '../../../lib/booking/flag'
import type { FlagReason } from '../../../lib/booking/machine'
import { viewFor } from '../../../lib/booking/view'
import { pastePost } from '../../../lib/booking/post-check'
import { actsPerMinute, allowColdLookup, clientIp, makeLimiter, pastesPerHour } from '../../../lib/rate-limit'
import { acceptRequest, bookPerMinute, counterRequest, createRequest, declineRequest, refuseCounter, takeCounter, withdrawRequest, type RequestInput } from '../../../lib/booking/request'
import { TOO_MANY as PAYOUT_TOO_MANY, payoutAllowed } from '../../../lib/payout'
import { introsOn } from '../../../lib/intros/base'
import * as calls from '../../../lib/calls/request'
import type { AnswerInput, AskInput, DeclineReason } from '../../../lib/calls/request'

/**
 * The creator's and the founder's actions on /b/<code>. Each one starts with viewFor (which settles first) and goes on only
 * for the booking's creator; act checks the role again under the row lock. Store errors are shown as they are.
 */

type Result = { ok: true } | { error: string }

const SIGN_IN = 'Sign in again.'
const TOO_MANY = 'Too many tries. Wait a minute.'
const WRONG = 'Something went wrong. Try again.'
const NOT_YOURS = "You can't do that on this booking."
const CODE = /^[a-z2-7]{10}$/

const actLimit = makeLimiter(actsPerMinute(), 60_000)
/** Each paste may read X once ($0.005): 10 an hour per creator keeps the $20 cap out of reach. */
const pasteLimit = makeLimiter(pastesPerHour(), 3600_000)

function logged(what: string, e: unknown) {
  console.error(`booking: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
}

const done = (r: object): Result => ('error' in r ? { error: String((r as { error: string }).error) } : { ok: true })

/** A creator's answer (accept, counter, decline): the session, then viewFor (which settles first), then the rule. */
async function asCreator(code: string, input: { payout?: string } | null = null): Promise<{ xUserId: string } | { error: string }> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!actLimit(s.xUserId)) return { error: TOO_MANY }
  // A name lookup costs RPC calls: the same per-minute cap as the payout sheet, charged only when a wallet is given.
  if (typeof input?.payout === 'string' && input.payout.trim() && !payoutAllowed(s.xUserId)) return { error: PAYOUT_TOO_MANY }
  // Same answer for a stranger and an unknown code: nobody learns whether a booking exists.
  if ((await viewFor(String(code), s))?.role !== 'creator') return { error: NOT_YOURS }
  return { xUserId: s.xUserId }
}

type Answer = { payout?: string; via?: string; email?: string }
const text = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : undefined)
const answerOf = (i: Answer) => ({ payout: text(i?.payout, 120), via: text(i?.via, 10), email: text(i?.email, 254) })

export async function acceptAction(code: string, input: { dueAt: string } & Answer): Promise<Result> {
  try {
    const c = await asCreator(code, input)
    if ('error' in c) return c
    return done(await acceptRequest(String(code), c.xUserId, { dueAt: String(input?.dueAt ?? ''), ...answerOf(input) }))
  } catch (e) {
    logged('accept', e)
    return { error: WRONG }
  }
}

export async function counterAction(code: string, input: { priceCents?: number | null; dueAt?: string | null; note?: string } & Answer): Promise<Result> {
  try {
    const c = await asCreator(code, input)
    if ('error' in c) return c
    const price = typeof input?.priceCents === 'number' ? input.priceCents : null
    const dueAt = typeof input?.dueAt === 'string' && input.dueAt ? input.dueAt : null
    return done(await counterRequest(String(code), c.xUserId, { priceCents: price, dueAt, note: text(input?.note), ...answerOf(input) }))
  } catch (e) {
    logged('counter', e)
    return { error: WRONG }
  }
}

export async function declineAction(code: string, input: { reason: 'not_a_fit' | 'too_much' | 'note'; note?: string }): Promise<Result> {
  try {
    const c = await asCreator(code)
    if ('error' in c) return c
    return done(await declineRequest(String(code), c.xUserId, { reason: input?.reason, note: text(input?.note, 600) }))
  } catch (e) {
    logged('decline', e)
    return { error: WRONG }
  }
}

/**
 * The creator pastes the link to their post. At most one X read per paste; 10 pastes an hour. If X can't be
 * checked now the link is kept and the page says "Got it. We'll confirm your post shortly."
 */
export async function liveAction(code: string, url: string): Promise<Result> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!pasteLimit(s.xUserId)) return { error: 'Too many tries. Wait an hour.' }
  try {
    const v = await viewFor(String(code), s)
    if (!v || v.role !== 'creator') return { error: NOT_YOURS }
    if (v.confirming) return { error: 'A payment is still confirming. Try again in a moment.' }
    return done(await pastePost(v.booking, { xUserId: s.xUserId }, String(url ?? '')))
  } catch (e) {
    logged('live', e)
    return { error: WRONG }
  }
}

// ---- the founder ----

async function asFounder(code: string): Promise<{ xUserId: string } | { error: string }> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!CODE.test(String(code))) return { error: NOT_YOURS }
  if (!actLimit(s.xUserId)) return { error: TOO_MANY }
  if ((await viewFor(String(code), s))?.role !== 'founder') return { error: NOT_YOURS }
  return { xUserId: s.xUserId }
}

/**
 * The founder flags an objective miss before the payout time: one of the four reasons, a note optional.
 * asFounder gates first (role on the stored row, then viewFor), so a stranger never settles or reads X.
 */
export async function flagAction(code: string, reason: FlagReason, note?: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return done(await flagBooking(String(code), f.xUserId, reason, typeof note === 'string' ? note.slice(0, 600) : undefined))
  } catch (e) {
    logged('flag', e)
    return { error: WRONG }
  }
}

/** The founder answers a counter or takes the request back. */
export async function takeCounterAction(code: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return done(await takeCounter(String(code), f.xUserId))
  } catch (e) {
    logged('take counter', e)
    return { error: WRONG }
  }
}

export async function refuseCounterAction(code: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return done(await refuseCounter(String(code), f.xUserId))
  } catch (e) {
    logged('refuse counter', e)
    return { error: WRONG }
  }
}

export async function withdrawAction(code: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    return done(await withdrawRequest(String(code), f.xUserId))
  } catch (e) {
    logged('withdraw', e)
    return { error: WRONG }
  }
}

const requestLimit = makeLimiter(bookPerMinute(), 60_000)

/**
 * The founder's request. createRequest checks the format, the creator's rule and the open-request cap again on
 * the server. An offer to a handle not on EarnKit may read X: a cold read spends one of the IP's daily lookups,
 * the same policy as the /@handle pages. Errors are logged by name only: never the session, the brief or the link.
 */
export async function requestAction(input: RequestInput): Promise<{ code: string } | { error: string }> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!requestLimit(s.xUserId)) return { error: TOO_MANY }
  try {
    if (!String(input?.email ?? '').trim() && !(await creatorByXUserId(s.xUserId))?.email) return { error: NEED_EMAIL }
    const ip = clientIp(await headers())
    return await createRequest(s.xUserId, input, undefined, { allowCold: () => allowColdLookup(ip) })
  } catch (e) {
    logged('request', e)
    return { error: WRONG }
  }
}

// ---- the founder pays after the yes (Task 5) ----

const payLimit = makeLimiter(actsPerMinute(), 60_000)
const balanceLimit = makeLimiter(20, 60_000)
const PAY_FAILED = "The payment didn't go through. Try again in a minute."

/** The payment to sign for an accepted request (the same one again while it is signable). */
export async function prepareAction(code: string): Promise<Prepared | { error: string }> {
  try {
    // The founder gate (role on the stored row, then viewFor) runs before anything can settle or read the chain.
    const f = await asFounder(code)
    if ('error' in f) return f
    if (!payLimit(f.xUserId)) return { error: TOO_MANY }
    return await preparePayment(String(code), f.xUserId)
  } catch (e) {
    logged('prepare', e)
    return { error: PAY_FAILED }
  }
}

/** The founder's signature: the server authorizes into escrow and funds the booking (authorizeAndFund). */
export async function payAction(code: string, payer: string, signature: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    if (!payLimit(f.xUserId)) return { error: TOO_MANY }
    return await submitSignature(String(code), f.xUserId, String(payer) as Address, String(signature) as Hex)
  } catch (e) {
    logged('pay', e)
    return { error: PAY_FAILED }
  }
}

// ---- lock it on yes (v7.3 Task 6): the founder signs at request time, nothing moves until the yes ----

/** The lock to sign on a request just sent (the same one again while it still matches). */
export async function prepareLockAction(code: string): Promise<Prepared | { error: string }> {
  try {
    // The founder gate (role on the stored row, then viewFor) runs before anything is built or read on chain.
    const f = await asFounder(code)
    if ('error' in f) return f
    if (!payLimit(f.xUserId)) return { error: TOO_MANY }
    return await prepareLock(String(code), f.xUserId)
  } catch (e) {
    logged('lock prepare', e)
    return { error: WRONG }
  }
}

/** The founder's signature on the lock: checked and kept. Nothing goes on chain until the creator says yes. */
export async function lockAction(code: string, payer: string, signature: string): Promise<Result> {
  try {
    const f = await asFounder(code)
    if ('error' in f) return f
    if (!payLimit(f.xUserId)) return { error: TOO_MANY }
    return await submitLock(String(code), f.xUserId, String(payer) as Address, String(signature) as Hex)
  } catch (e) {
    logged('lock', e)
    return { error: WRONG }
  }
}

/** USDC on the booking chain, base units as a decimal string. Null when Base can't be read. */
export async function balanceAction(address: string): Promise<string | null> {
  const s = await getSession()
  if (!s || !balanceLimit(s.xUserId) || typeof address !== 'string' || !isAddress(address, { strict: false })) return null
  try {
    return (await usdcBalance(address as Address)).toString()
  } catch (e) {
    logged('balance', e)
    return null
  }
}

// ---- calls (v8.0): each one only says who is signed in; the rules, the limits and "not found" are in lib/calls/request.ts ----

async function call(what: string, run: (xUserId: string) => Promise<object>): Promise<Result> {
  try {
    const s = await getSession()
    return s ? done(await run(s.xUserId)) : { error: SIGN_IN }
  } catch (e) {
    logged(what, e)
    return { error: WRONG }
  }
}

/** The founder asks for a call: free. The price is the person's own, read on the server. */
export async function askCallAction(input: AskInput): Promise<{ code: string } | { error: string }> {
  try {
    const s = await getSession()
    if (introsOn()) return { error: 'New calls can’t be booked any more.' }
    return s ? await calls.askForCall(s.xUserId, input) : { error: SIGN_IN }
  } catch (e) {
    logged('ask call', e)
    return { error: WRONG }
  }
}

export async function acceptCallAction(code: string, input: AnswerInput): Promise<Result> {
  return call('accept call', (x) => calls.acceptCall(code, x, input))
}
export async function counterCallAction(code: string, input: AnswerInput & { price: number; note?: string }): Promise<Result> {
  return call('counter call', (x) => calls.counterCall(code, x, input))
}
export async function declineCallAction(code: string, input: { reason: DeclineReason; note?: string }): Promise<Result> {
  return call('decline call', (x) => calls.declineCall(code, x, input))
}
export async function takeCallPriceAction(code: string): Promise<Result> {
  return call('take call price', (x) => calls.takeCallPrice(code, x))
}
export async function refuseCallPriceAction(code: string): Promise<Result> {
  return call('refuse call price', (x) => calls.refuseCallPrice(code, x))
}
export async function withdrawCallAction(code: string): Promise<Result> {
  return call('withdraw call', (x) => calls.withdrawCall(code, x))
}
/** at: a full ISO time with its zone. Enters, corrects or moves the time. */
export async function setCallTimeAction(code: string, at: string): Promise<Result> {
  return call('set call time', (x) => calls.setCallTime(code, x, at))
}
/** "That works". at: the time shown on the page. */
export async function agreeCallTimeAction(code: string, at: string): Promise<Result> {
  return call('agree call time', (x) => calls.agreeCallTime(code, x, at))
}
/** shown: the refund time on their screen. The page always sends it, so an old page can't call off on an old date. */
export async function callOffAction(code: string, shown: string): Promise<Result> {
  return call('call off', (x) => calls.callOff(code, x, undefined, String(shown)))
}
export async function hadCallAction(code: string, note?: string): Promise<Result> {
  return call('had call', (x) => calls.hadCall(code, x, { note }))
}
export async function callWentFineAction(code: string): Promise<Result> {
  return call('call went fine', (x) => calls.callWentFine(code, x))
}
export async function reportCallAction(code: string, input: { what: 'no_show' | 'other'; note?: string }): Promise<Result> {
  return call('report call', (x) => calls.reportCall(code, x, input))
}
export async function answerCallReportAction(code: string, input: { answer: 'agree' | 'disagree'; note?: string }): Promise<Result> {
  return call('answer call report', (x) => calls.answerCallReport(code, x, input))
}
export async function addCallNoteAction(code: string, note: string): Promise<Result> {
  return call('add call note', (x) => calls.addCallNote(code, x, note))
}

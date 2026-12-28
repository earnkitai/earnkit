import { randomUUID } from 'node:crypto'
import { isOwner, NOT_YOU } from '../booking/admin'
import { now as clockNow } from '../clock'
import { sql } from '../db'
import { DAY_MS, inTx, isStuck, queueReturned, type Asker, type OwnerWhy, type Stuck, type Tx } from './base'
import { fakeStripe, fakeStripeOn } from './fake-stripe'
import {
  ALREADY_PAID, isFounder, lockIntro, markPaid, markRefunded, markRefundSent, mayPay, MOVED_ON, NOT_FOUND, pass, type IntroRow, type IntroState, type Moved,
} from './intro'
import { refused, stripeKey, stripeOver, StripeError, type Page, type Refund, type Stripe } from './stripe'

/**
 * Paying for an intro and giving the money back (v8.1). Stripe is never called while we hold a row: a slow answer would block
 * the founder, the sweep and one of our few connections, and a rollback cannot take back what Stripe did. Instead:
 *
 * - Opening a page: its key is stored first, then Stripe makes it, then its id is stored, and only then does anyone get to see its address.
 *   Cut off anywhere before that, at worst a page exists that nobody can open, so nobody can pay it.
 * - A page is let go of (checkout_id cleared) when Stripe says it expired, which is final, or when its payment was written to intro_returns, as a
 *   paid page can't be paid again. Never by hand: a page that a wrong key can't see may be paid. So one intro never has two that can be paid.
 * - A payment is read from Stripe and then counted under the row's lock. Cut off in between, checkout_id is still there and
 *   the sweep reads it again.
 * - Money back: that it is owed is stored first (refunding, or a row in intro_returns), then Stripe is asked, then it is stored as done.
 *   Before asking we look at the refunds the payment has, as Stripe forgets a key after a day.
 * - What does not solve itself is stored for the owner (owner_why), and cleared once it is solved.
 */

export const PAYMENTS_OFF = 'Payments are off right now. Nothing was charged. Please try again later.'
export const NO_PAGE = "We couldn't open the payment page. Please try again in a minute."
export const CHECKING = "We're still checking your payment. Refresh in a minute."
export const SENT_BACK = "We couldn't use that payment, so all of it is on its way back to your card. Banks usually take 5 to 10 business days."

/** Stripe, the fake one outside production (KIT_FAKE_STRIPE=1), or null: payments are off. */
export function getStripe(): Stripe | null {
  if (fakeStripeOn()) return fakeStripe
  const key = stripeKey()
  return key ? stripeOver(key) : null
}

/** To the owner (settleByHand). */
export const NOTHING_STUCK = 'Nothing here can be settled by hand.'
export const STILL_MOVING = 'Stripe still has a refund on its way. Wait for it, or cancel it in Stripe first.'
export const WENT_BACK = 'Stripe shows that all of it went back. This closes by itself within the hour.'
export const STILL_DISPUTED = 'Stripe does not show this dispute as lost for the whole amount. Answer it in Stripe, and do not send money another way.'
export const ASK_AGAIN = "We couldn't check this with Stripe, so nothing was closed. Try again in a minute."

/** What waiting for a page another click is making adds up to: about 10 seconds, as long as Stripe gets to answer. */
const BUSY_MS = [500, 1000, 1500, 2000, 2500, 2500]
/** A payment takes a few days to reach our Stripe balance, and a refund may wait for it. After this many the owner hears of it. */
export const BALANCE_DAYS = 3

const lookAt = (code: string) => inTx(async (tx) => (await lockIntro(tx, code)) ?? { error: NOT_FOUND })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Never more than what kind of call failed, and how. */
function logged(step: string, e: unknown) {
  console.error(`intros: ${step} failed ${e instanceof StripeError ? e.message : e instanceof Error ? e.name : 'unknown'}`)
}
/** Sets, or clears, what the owner has to solve. The same problem keeps the time it began. */
const ownerIs = (why: OwnerWhy | null, now: Date) =>
  sql`owner_since = case when ${why}::text is null then null when owner_why = ${why} then owner_since else ${now}::timestamptz end, owner_why = ${why}`

// ---- paying ----

/** Where the founder pays: the page that is open already, or a new one. state: they have paid it, there is nothing left to pay. */
export async function startPayment(code: string, who: Asker, now: Date = clockNow()): Promise<{ url: string } | Moved> {
  const stripe = getStripe()
  if (!stripe) return { error: PAYMENTS_OFF }
  try {
    for (let round = 0, busy = 0; round < 5 && busy < BUSY_MS.length; ) {
      const at = await inTx(async (tx): Promise<{ i: IntroRow; key: string } | { error: string }> => {
        const i = await lockIntro(tx, code)
        if (!i) return { error: NOT_FOUND }
        const may = await mayPay(tx, i, who, now)
        if ('error' in may) return may
        const key = i.checkoutKey ?? randomUUID()
        if (!i.checkoutId) await tx`update intros set checkout_key = ${key} where id = ${i.id}`
        return { i, key }
      })
      if ('error' in at) return at
      if (at.i.checkoutId) {
        const s = await settleNow(stripe, at.i, now)
        if ('error' in s) return { error: s.error }
        if (s.url) return { url: s.url }
        if (s.state !== 'yes') return { state: s.state }
        round++
        continue // it had expired: a new one
      }
      const page = await newPage(stripe, at.i, at.key, now)
      if (page === 'busy') await wait(BUSY_MS[busy++])
      if (page === 'again') round++
      if (typeof page === 'string') continue
      const kept = await inTx(async (tx): Promise<{ url: string } | { error: string } | 'other'> => {
        const i = (await lockIntro(tx, code))!
        const may = await mayPay(tx, i, who, now)
        if ('error' in may) return may
        // A second click got the same page. Any other page is not ours to give out: this one stays unseen.
        if (i.checkoutId ? i.checkoutId !== page.id : i.checkoutKey !== at.key) return 'other'
        await tx`update intros set checkout_id = ${page.id}, checkout_key = null where id = ${i.id}`
        return { url: page.url! }
      })
      if (kept !== 'other') return kept
      round++
    }
    return { error: NO_PAGE }
  } catch (e) {
    if (!(e instanceof StripeError)) throw e
    logged('open', e)
    return { error: NO_PAGE }
  }
}

/** busy: another click is making it right now. again: this key only leads to an old answer, so the next round takes a new one. */
async function newPage(stripe: Stripe, i: IntroRow, key: string, now: Date): Promise<Page | 'busy' | 'again'> {
  const forget = () => sql`update intros set checkout_key = null where id = ${i.id} and checkout_key = ${key}`
  try {
    const page = await stripe.createPage({ code: i.code, email: i.founderEmail, cents: i.priceCents }, key)
    if (page.url && page.expiresAt > now) return page
    await forget()
    return 'again'
  } catch (e) {
    if (!(e instanceof StripeError)) throw e
    if (e.status === 409) return 'busy'
    // After no answer the same key finds the page Stripe may have made. A refusal, or a failure of theirs, it would only repeat.
    if (e.status !== 0 && e.status !== 429) await forget()
    if (e.code === 'idempotency_error') return 'again' // their address changed since
    throw e
  }
}

/** For the page Stripe sends the founder back to: whether it is paid. Asks Stripe about the page we stored, never one the browser names. */
export async function confirmPayment(code: string, who: Asker, now: Date = clockNow()): Promise<Moved> {
  const i = await lookAt(code)
  if ('error' in i) return i
  if (!isFounder(who, i)) return { error: NOT_FOUND }
  if (i.paymentId || !i.checkoutId) return { state: i.state }
  const stripe = getStripe()
  if (!stripe) return { error: CHECKING }
  try {
    const s = await settleNow(stripe, i, now)
    return 'error' in s ? { error: s.error } : { state: s.state }
  } catch (e) {
    if (!(e instanceof StripeError)) throw e
    logged('confirm', e)
    return { error: CHECKING }
  }
}

/**
 * For whoever comes back from Stripe in a browser we don't know any more: what was paid is counted now, as the sweep would within the
 * hour. It needs no identity, as Stripe says what is true, and it answers nothing about the intro. True: Stripe may still change its answer.
 */
export async function settleReturn(code: string, now: Date = clockNow()): Promise<boolean> {
  const i = await lookAt(code)
  const stripe = getStripe()
  if ('error' in i || i.paymentId || !i.checkoutId || !stripe) return false
  try {
    return 'url' in (await settleNow(stripe, i, now))
  } catch (e) {
    unanswered('return')(e)
    return true
  }
}

/** "Not this time", and the Stripe page that may be open in another tab is closed. If that fails the pass stands, and the sweep closes it. */
export async function passAndClose(code: string, who: Asker, now: Date = clockNow()): Promise<Moved> {
  const moved = await pass(code, who, now)
  if ('error' in moved) return moved
  try {
    const stripe = getStripe()
    const i = await lookAt(code)
    if (stripe && !('error' in i) && i.checkoutId && !i.paymentId) await settleNow(stripe, i, now)
  } catch (e) {
    logged('close', e)
  }
  return moved
}

/** returned: the payment was written to intro_returns. owner: the problem was stored for them. */
type Settled = { state: IntroState; url?: string } | { error: string; returned?: string; owner?: true }

/** settle, and what it found to be owed goes back at once. For a person who waits; the sweep has its own turn for refunds. */
async function settleNow(stripe: Stripe, i: IntroRow, now: Date): Promise<Settled> {
  const s = await settle(stripe, i, now)
  if ('state' in s) return s.state === 'refunding' ? doRefund(i.code, now) : s
  if (s.returned) await finishReturn(stripe, s.returned, now).catch(unanswered('return'))
  return s
}
/** Stripe did not answer, or not now: what is owed is stored, so the sweep tries again. */
const unanswered = (step: string) => (e: unknown) => {
  if (!(e instanceof StripeError)) throw e
  logged(step, e)
}

/** Reads the page an intro is waiting for and stores what follows from it. Twice, or twice at once, ends the same. */
async function settle(stripe: Stripe, i: IntroRow, now: Date): Promise<Settled> {
  const id = i.checkoutId!
  const owner = async (why: OwnerWhy | null) => {
    if (why !== i.ownerWhy) await sql`update intros set ${ownerIs(why, now)} where id = ${i.id} and checkout_id = ${id} and payment_id is null`
    return { error: CHECKING, owner: true } as const
  }
  let page: Page
  try {
    page = await stripe.readPage(id)
  } catch (e) {
    if (refused(e)) return owner(e.status === 404 ? 'page_unknown' : 'unreadable')
    throw e
  }
  // Not a page for this intro. Whose money it is, is not for us to guess.
  if (page.intro !== i.code) return owner('page_other')
  if (page.status === 'open' && i.state !== 'yes') {
    // The intro ended while it was open. If it was paid just now, Stripe refuses, and we read it again.
    page = await stripe.expirePage(id).catch((e) => {
      if (refused(e)) return stripe.readPage(id)
      throw e
    })
    if (page.status === 'open') return owner('page_stuck')
  }
  if (page.paid) return count(i, page, now)
  if (page.status === 'complete') return owner('page_stuck') // cards are paid at once, so this should not happen
  await owner(null)
  if (page.status === 'open') return { state: i.state, url: page.url! }
  await sql`update intros set checkout_id = null where id = ${i.id} and checkout_id = ${id} and payment_id is null`
  return { state: i.state }
}

/** Counts a payment that is exactly what the row says. Any other is written down to go back in full, and so is one the row has no use for. */
async function count(i: IntroRow, page: Page, now: Date): Promise<Settled> {
  const paymentId = page.paymentId!
  let why: 'amount' | 'undone' | 'second' = 'second'
  if (page.amount !== i.priceCents || page.currency !== 'usd') why = 'amount'
  else if (page.undone) why = 'undone'
  else {
    const m = await markPaid(i.code, { checkoutId: page.id, paymentId, card: page.card }, now)
    if ('state' in m) return m
    // Only these two are final. After any other, checkout_id is still there and it is tried again.
    if (m.error !== ALREADY_PAID && m.error !== MOVED_ON) return { error: CHECKING }
  }
  return inTx(async (tx): Promise<Settled> => {
    const at = (await lockIntro(tx, i.code))!
    // Counted by someone else since we read the page: it is the intro's payment now, and only askRefund gives it back.
    if (at.paymentId === paymentId) return { state: at.state }
    const [known] = await tx`select 1 from intro_returns where payment_id = ${paymentId}`
    if (why === 'second' && !at.paymentId && !known) return { error: CHECKING } // second to nothing: never send that back
    if (!known) await tx`insert into intro_returns (payment_id, intro_id, why, cents, created_at) values (${paymentId}, ${i.id}, ${why}, ${page.amount}, ${now})`
    await tx`update intros set checkout_id = null, owner_why = null, owner_since = null where id = ${i.id} and checkout_id = ${page.id} and payment_id is null`
    return { error: SENT_BACK, returned: paymentId }
  })
}

// ---- giving it back ----

/**
 * Sends back the money of an intro in refunding, for whoever moved it there (askRefund, approveRefund, notIntroduced). Still refunding
 * afterwards: it is on its way, or the sweep tries again, or it waits for the owner (owner_why). Never say it has arrived before refunded.
 */
export async function doRefund(code: string, now: Date = clockNow()): Promise<Moved> {
  const stripe = getStripe()
  if (stripe) await refundIntro(stripe, code, now).catch(unanswered('refund'))
  const i = await lookAt(code)
  return 'error' in i ? i : { state: i.state }
}

type Count = 'refunded' | 'waiting' | 'owner' | 'errors'
/** Throws when Stripe gave no usable answer: nothing is known, and the sweep tries again. */
async function refundIntro(stripe: Stripe, code: string, now: Date): Promise<Count | null> {
  const i = await lookAt(code)
  if ('error' in i) return 'errors'
  if (i.state !== 'refunding') return null
  const r = await giveBack(stripe, i.paymentId!, i.priceCents, `refund:${code}`, i.ownerWhy)
  if ('id' in r && 'error' in (await (r.done ? markRefunded : markRefundSent)(code, r.id, now))) return 'errors'
  if ('id' in r && r.done) return 'refunded'
  const why = ownerWhy(r, i.refundingAt!, now)
  await sql`update intros set ${ownerIs(why, now)} where id = ${i.id} and state = 'refunding'`
  return why ? 'owner' : 'waiting'
}

/** One payment we never counted. */
async function finishReturn(stripe: Stripe, paymentId: string, now: Date): Promise<Count | null> {
  const [owed] = await sql`select intro_id, cents, created_at, owner_why from intro_returns where payment_id = ${paymentId} and done_at is null`
  if (!owed) return null
  const r = await giveBack(stripe, paymentId, owed.cents, `return:${paymentId}`, owed.owner_why)
  const done = 'id' in r && r.done
  const why = done ? null : ownerWhy(r, owed.created_at, now)
  await sql.begin(async (tx) => {
    const [mine] = await tx`update intro_returns set ${ownerIs(why, now)} ${'id' in r ? sql`, refund_id = ${r.id}, done_at = ${done ? now : null}` : sql``}
      where payment_id = ${paymentId} and done_at is null returning 1`
    if (mine && 'id' in r) await queueReturned(tx as unknown as Tx, Number(owed.intro_id), paymentId, now)
  })
  return done ? 'refunded' : why ? 'owner' : 'waiting'
}

const sum = (some: { amount: number }[]) => some.reduce((n, x) => n + x.amount, 0)

/** id: Stripe accepted a refund of everything. done: and it succeeded. short: it waits for money in our Stripe balance. */
type Back = { id: string; done: boolean; short: boolean } | { owner: OwnerWhy }
const ownerWhy = (r: Back, since: Date, now: Date): OwnerWhy | null =>
  'owner' in r ? r.owner : r.short && now.getTime() - since.getTime() >= BALANCE_DAYS * DAY_MS ? 'balance' : null

/** cleared: won, or no more than a question. lost: the bank gave the founder all that is still owed. open: anything else, as the bank may still pay, or paid a part. */
async function disputeOf(stripe: Stripe, paymentId: string, owed: number): Promise<'none' | 'cleared' | 'open' | 'lost'> {
  const all = await stripe.disputesOf(paymentId)
  const live = all.filter((d) => d.status !== 'won' && d.status !== 'warning_closed')
  if (!live.length) return all.length ? 'cleared' : 'none'
  return live.every((d) => d.status === 'lost') && sum(live) >= owed ? 'lost' : 'open'
}
/** The reason to store: disputed whenever the bank is in it, whatever went wrong first. Once that is cleared the owner can refund it in Stripe (refused). */
async function orDisputed(stripe: Stripe, paymentId: string, owed: number, as: Stuck, before: OwnerWhy | null): Promise<Stuck> {
  try {
    const dispute = await disputeOf(stripe, paymentId, owed)
    if (dispute === 'open' || dispute === 'lost') return 'disputed'
    return dispute === 'cleared' && as === 'disputed' ? 'refused' : as
  } catch (e) {
    unanswered('dispute')(e)
    return isStuck(before) ? before : as // we can't tell, and settleByHand asks again
  }
}

/** Stripe's codes for a refund it refuses because of a dispute. */
const DISPUTED = ['charge_disputed', 'refund_disputed_payment']

/** All of a payment back, once, whoever else is at it and whatever was refunded by hand. before: what the owner has to solve about it already. */
async function giveBack(stripe: Stripe, paymentId: string, cents: number, key: string, before: OwnerWhy | null): Promise<Back> {
  let made: Refund[]
  try {
    made = await stripe.refundsOf(paymentId)
  } catch (e) {
    if (refused(e)) return { owner: before ?? 'unreadable' } // an earlier refusal must stay known
    throw e
  }
  const done = made.filter((r) => r.status === 'succeeded')
  const pending = made.filter((r) => r.status === 'pending')
  if (done.length && sum(done) >= cents) return { id: done[0].id, done: true, short: false }
  if (pending.length && sum(done) + sum(pending) >= cents) return { id: pending[0].id, done: false, short: pending.some((r) => r.short) }
  // Failed, canceled, or waiting for the founder: a new one would most likely end the same, so the owner decides. Refused: the same.
  const rest = made.filter((r) => r.status !== 'succeeded' && r.status !== 'pending')
  const stuck = async (as: Stuck) => ({ owner: await orDisputed(stripe, paymentId, cents - sum(done), as, before) })
  if (rest.length) return stuck(rest.some((r) => r.disputed) ? 'disputed' : 'failed')
  if (before === 'refused' || before === 'disputed') return stuck(before)
  try {
    const r = await stripe.refund(paymentId, key)
    if (r.status !== 'succeeded' && r.status !== 'pending') return await stuck(r.disputed ? 'disputed' : 'failed')
    return { id: r.id, done: r.status === 'succeeded' && !pending.length, short: r.short || pending.some((x) => x.short) }
  } catch (e) {
    if (refused(e)) return e.status === 401 || e.status === 403 ? { owner: 'unreadable' } : stuck(DISPUTED.includes(e.code!) ? 'disputed' : 'refused')
    throw e
  }
}

/**
 * The owner paid it back outside Stripe, or the bank did (disputed): closes a refund (code) or a return (paymentId) that Stripe refused or that failed,
 * and mails nobody. Stripe is asked first, not the owner: money that is still on its way, or went back already, would go back twice.
 */
export async function settleByHand(what: { code: string } | { paymentId: string }, who: Asker, now: Date = clockNow()): Promise<{ ok: true } | { error: string }> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  const row = async (db: Tx | typeof sql, lock = sql``) =>
    ('code' in what
      ? await db`select payment_id, price_cents as cents, owner_why, owner_since, refund_id from intros where code = ${what.code} and state = 'refunding' ${lock}`
      : await db`select payment_id, cents, owner_why, owner_since, refund_id from intro_returns where payment_id = ${what.paymentId} and done_at is null ${lock}`)[0]
  const seen = await row(sql)
  if (!seen || !isStuck(seen.owner_why)) return { error: NOTHING_STUCK }
  const stripe = getStripe()
  if (!stripe) return { error: ASK_AGAIN }
  let why: Stuck = seen.owner_why
  try {
    const made = await stripe.refundsOf(seen.payment_id)
    const back = sum(made.filter((r) => r.status === 'succeeded'))
    if (made.some((r) => !['succeeded', 'failed', 'canceled'].includes(r.status!))) return { error: STILL_MOVING }
    if (back >= seen.cents) return { error: WENT_BACK }
    const dispute = await disputeOf(stripe, seen.payment_id, seen.cents - back)
    if (dispute === 'open' || (dispute === 'none' && why === 'disputed')) {
      if ('code' in what) await sql`update intros set ${ownerIs('disputed', now)} where code = ${what.code} and state = 'refunding'`
      else await sql`update intro_returns set ${ownerIs('disputed', now)} where payment_id = ${what.paymentId} and done_at is null`
      return { error: STILL_DISPUTED }
    }
    // What the founder's page says goes by this: their bank paid them back, or we did.
    if (dispute === 'lost') why = 'disputed'
    else if (why === 'disputed') why = 'refused'
  } catch (e) {
    if (!(e instanceof StripeError)) throw e
    logged('by hand', e)
    return { error: ASK_AGAIN }
  }
  return inTx(async (tx): Promise<{ ok: true } | { error: string }> => {
    const at = await row(tx, sql`for update`)
    if (!at || at.owner_why !== seen.owner_why || +at.owner_since !== +seen.owner_since || at.refund_id !== seen.refund_id) return { error: MOVED_ON }
    const closed = tx`by_hand_why = ${why}, by_hand_at = ${now}, owner_why = null, owner_since = null`
    if ('code' in what) await tx`update intros set state = 'refunded', refunded_at = ${now}, ${closed} where code = ${what.code}`
    else await tx`update intro_returns set done_at = ${now}, ${closed} where payment_id = ${what.paymentId}`
    return { ok: true }
  })
}

// ---- the clock ----

/** How many of each. waiting: a page still open, or a refund on its way. owner: stored for them (owner_why), and counted every hour until it is solved. */
export type OpenCounts = { /** Payments are off, though something may be waiting. */ off: boolean; paid: number; /** Pages that expired unpaid, or were closed as the intro had ended. */ closed: number } & Record<Count, number>
/** After this many calls in a row without an answer Stripe is down, and the rest of that list waits for the next hour. */
const NO_ANSWERS = 3

/** One after the other, for at most ms. */
async function each<C extends { off: boolean; errors: number }>(c: C, ids: string[], ms: number, run: (id: string) => Promise<Exclude<keyof C, 'off'> | null>): Promise<void> {
  const end = performance.now() + ms
  let silent = 0
  for (const id of ids) {
    if (silent === NO_ANSWERS || performance.now() >= end) break
    try {
      const what = await run(id)
      if (what) (c[what] as number)++
      silent = 0
    } catch (e) {
      c.errors++
      silent = e instanceof StripeError && e.status === 0 ? silent + 1 : 0
      logged('sweep', e)
    }
  }
}

/** The hourly sweep: every open Stripe page, in any state, and every refund that is not finished. Run it before expireDue. ms: about how long it may take. */
export async function settleOpen(now: Date = clockNow(), ms = 60_000): Promise<OpenCounts> {
  const c: OpenCounts = { off: false, paid: 0, closed: 0, refunded: 0, waiting: 0, owner: 0, errors: 0 }
  const stripe = getStripe()
  if (!stripe) return { ...c, off: true }
  // In any order: rows that never get an answer would else use up the three every hour, and hide the ones behind them.
  const pages = await sql`select code from intros where checkout_id is not null and payment_id is null order by random()`
  await each(c, pages.map((r) => r.code), ms / 3, async (code) => {
    const i = await lookAt(code)
    if ('error' in i) return 'errors'
    if (i.paymentId || !i.checkoutId) return null
    const s = await settle(stripe, i, now)
    if ('error' in s) return s.returned ? null : s.owner ? 'owner' : 'errors'
    if (s.url) return 'waiting'
    return s.state === 'paid' ? 'paid' : s.state === 'refunding' ? null : 'closed'
  })
  // Read after the pages, so what they found to be owed goes back now, and is counted here only.
  const refunds = await sql`select code from intros where state = 'refunding' order by random()`
  await each(c, refunds.map((r) => r.code), ms / 3, (code) => refundIntro(stripe, code, now))
  const returns = await sql`select payment_id from intro_returns where done_at is null order by random()`
  await each(c, returns.map((r) => r.payment_id), ms / 3, (id) => finishReturn(stripe, id, now))
  return c
}

/** Days after a refund arrived in which we still look at it. */
export const CHECK_DAYS = 30
export type CheckCounts = { off: boolean; fine: number; /** Failed after all: the owner's now. */ failed: number; errors: number }

/**
 * Once a day each refund that Stripe called succeeded in the last 30 days: a card refund can still fail weeks later. Then it is
 * owed again (refunding, or not done), and the owner has to solve it (failed, or disputed), as with one that failed at once.
 */
export async function checkRefunds(now: Date = clockNow(), ms = 30_000): Promise<CheckCounts> {
  const c: CheckCounts = { off: false, fine: 0, failed: 0, errors: 0 }
  const stripe = getStripe()
  if (!stripe) return { ...c, off: true }
  const [first, dayAgo] = [new Date(now.getTime() - CHECK_DAYS * DAY_MS), new Date(now.getTime() - DAY_MS)]
  // One that the owner paid back outside Stripe has failed at Stripe, and is solved.
  const rows = await sql`select payment_id, price_cents as cents, true as intro, coalesce(refund_checked_at, refunded_at) as at from intros
      where state = 'refunded' and refunded_at > ${first} and coalesce(refund_checked_at, refunded_at) <= ${dayAgo} and by_hand_at is null
    union all select payment_id, cents, false, coalesce(refund_checked_at, done_at) from intro_returns
      where done_at > ${first} and coalesce(refund_checked_at, done_at) <= ${dayAgo} and by_hand_at is null
    order by at, payment_id`
  const byId = new Map(rows.map((r) => [r.payment_id as string, r]))
  await each(c, [...byId.keys()], ms, async (id) => {
    const r = byId.get(id)!
    const made = await stripe.refundsOf(id)
    const done = sum(made.filter((x) => x.status === 'succeeded'))
    const ok = done + sum(made.filter((x) => x.status === 'pending')) >= r.cents
    const failed = ok ? null : sql`, ${ownerIs(await orDisputed(stripe, id, r.cents - done, made.some((x) => x.disputed) ? 'disputed' : 'failed', null), now)}`
    if (r.intro) await sql`update intros set refund_checked_at = ${now} ${failed ? sql`, state = 'refunding', refunded_at = null ${failed}` : sql``} where payment_id = ${id} and state = 'refunded'`
    else await sql`update intro_returns set refund_checked_at = ${now} ${failed ? sql`, done_at = null ${failed}` : sql``} where payment_id = ${id} and done_at is not null`
    return ok ? 'fine' : 'failed'
  })
  return c
}

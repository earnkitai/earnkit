import { randomUUID } from 'node:crypto'
import { now as clockNow } from '../clock'
import { sql } from '../db'
import { inTx, type Asker } from './base'
import { fakeStripe, fakeStripeOn } from './fake-stripe'
import { isFounder, lockIntro, markPaid, markRefunded, mayPay, NOT_FOUND, type IntroRow, type IntroState, type Moved } from './intro'
import { refused, stripeKey, stripeOver, StripeError, type Page, type Stripe } from './stripe'

/**
 * Paying for an intro and giving the money back (v8.1). Stripe is never called while we hold a row: a slow answer would block
 * the founder, the sweep and one of our few connections, and a rollback cannot take back what Stripe did. Instead:
 *
 * - Opening a page: its key is stored first, then Stripe makes it, then its id is stored, and only then does anyone get to see its address.
 *   Cut off anywhere before that, at worst a page exists that nobody can open, so nobody can pay it.
 * - A page is let go of (checkout_id cleared) only when Stripe says it expired, which is final. So one intro never has two that can be paid.
 * - A payment is read from Stripe and then counted under the row's lock. Cut off in between, checkout_id is still there and
 *   the sweep reads it again.
 * - Money back: that it is owed is stored first (refunding, or a row in intro_returns), then Stripe is asked, then it is stored as done.
 *   Before asking we look at the refunds the payment has, as Stripe forgets a key after a day.
 */

export const PAYMENTS_OFF = 'Payments are off right now. Nothing was charged. Please try again later.'
export const NO_PAGE = "We couldn't open the payment page. Please try again in a minute."
export const CHECKING = "We're still checking your payment. Refresh in a minute."
export const SENT_BACK = "We couldn't use that payment, so all of it is going back to your card."

/** Stripe, the fake one outside production (KIT_FAKE_STRIPE=1), or null: payments are off. */
export function getStripe(): Stripe | null {
  if (fakeStripeOn()) return fakeStripe
  const key = stripeKey()
  return key ? stripeOver(key) : null
}

type Row = Record<string, any>
/** owner: it does not solve itself. Someone has to look in Stripe's dashboard. */
type Settled = ({ state: IntroState; url?: string } | { error: string }) & { owner?: true }
const lookAt = (code: string) => inTx(async (tx) => (await lockIntro(tx, code)) ?? { error: NOT_FOUND })
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---- paying ----

/** Where the founder pays: the page that is open already, or a new one. state: they have paid it, there is nothing left to pay. */
export async function startPayment(code: string, who: Asker, now: Date = clockNow()): Promise<{ url: string } | Moved> {
  const stripe = getStripe()
  if (!stripe) return { error: PAYMENTS_OFF }
  try {
    for (let round = 0; round < 5; round++) {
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
        const s = await settle(stripe, at.i, now)
        if ('error' in s) return { error: s.error }
        if (s.url) return { url: s.url }
        if (s.state !== 'yes') return { state: s.state }
        continue // it had expired: a new one
      }
      const page = await newPage(stripe, at.i, at.key, now)
      if (page === 'busy') await wait(200)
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
    const s = await settle(stripe, i, now)
    return 'error' in s ? { error: s.error } : { state: s.state }
  } catch (e) {
    if (!(e instanceof StripeError)) throw e
    logged('confirm', e)
    return { error: CHECKING }
  }
}

/** Reads the page an intro is waiting for and does what follows from it. Twice, or twice at once, ends the same. */
async function settle(stripe: Stripe, i: IntroRow, now: Date): Promise<Settled> {
  let page = await stripe.readPage(i.checkoutId!)
  // The intro ended while it was open. If it was paid just now, Stripe refuses, and we read it again.
  if (page.status === 'open' && i.state !== 'yes') {
    page = await stripe.expirePage(page.id).catch((e) => {
      if (refused(e)) return stripe.readPage(page.id)
      throw e
    })
  }
  // Not a page for this intro. Whose money it is, is not for us to guess.
  if (page.intro !== i.code) return { error: CHECKING, owner: true }
  if (page.paid) return count(stripe, i, page, now)
  if (page.status === 'open') return { state: i.state, url: page.url! }
  if (page.status === 'complete') return { error: CHECKING, owner: true } // cards are paid at once, so this should not happen
  await sql`update intros set checkout_id = null where id = ${i.id} and checkout_id = ${page.id} and payment_id is null`
  return { state: i.state }
}

/** Counts a payment that is exactly what the row says. Any other goes back in full, and so does one the row has no use for. */
async function count(stripe: Stripe, i: IntroRow, page: Page, now: Date): Promise<Settled> {
  let why: 'amount' | 'undone' | 'second' = 'second'
  if (page.amount !== i.priceCents || page.currency !== 'usd') why = 'amount'
  else if (page.undone) why = 'undone'
  else {
    const m = await markPaid(i.code, { checkoutId: page.id, paymentId: page.paymentId!, card: page.card }, now)
    if ('state' in m) return m.state === 'refunding' ? refundIntro(stripe, i.code, now) : m
    const at = await lookAt(i.code)
    if ('error' in at) return at // busy: checkout_id is still there
  }
  const owed = await inTx(async (tx) => {
    const at = (await lockIntro(tx, i.code))!
    // Counted by someone else since we read the page: it is the intro's payment now, and only askRefund gives it back.
    if (at.paymentId === page.paymentId) return { state: at.state }
    await tx`insert into intro_returns (payment_id, intro_id, why, cents, created_at) values (${page.paymentId}, ${i.id}, ${why}, ${page.amount}, ${now}) on conflict do nothing`
    await tx`update intros set checkout_id = null where id = ${i.id} and checkout_id = ${page.id} and payment_id is null`
    return null
  })
  if (owed) return owed
  const r = await finishReturn(stripe, { payment_id: page.paymentId, cents: page.amount }, now)
  return { error: SENT_BACK, ...(r === 'owner' ? { owner: true } : {}) }
}

// ---- giving it back ----

export type Refunded = ({ state: IntroState } | { error: string }) & { owner?: true }

/**
 * Sends back the money of an intro in refunding, for whoever moved it there (askRefund, approveRefund) and for the sweep. Still refunding: it is
 * on its way, and the sweep looks again every hour. owner: Stripe refused it, it failed, or our Stripe balance is too low.
 */
export async function doRefund(code: string, now: Date = clockNow()): Promise<Refunded> {
  const stripe = getStripe()
  if (!stripe) {
    const i = await lookAt(code)
    return 'error' in i ? i : { state: i.state }
  }
  return refundIntro(stripe, code, now)
}

async function refundIntro(stripe: Stripe, code: string, now: Date): Promise<Refunded> {
  const i = await lookAt(code)
  if ('error' in i) return i
  if (i.state !== 'refunding') return { state: i.state }
  let r: Back
  try {
    r = await giveBack(stripe, i.paymentId!, i.priceCents, `refund:${code}`)
  } catch (e) {
    if (!(e instanceof StripeError)) throw e
    logged('refund', e)
    return { state: 'refunding' }
  }
  if (r === 'owner') return { state: 'refunding', owner: true }
  return r === 'waiting' ? { state: 'refunding' } : markRefunded(code, r.id, now)
}

type Back = { id: string } | 'waiting' | 'owner'
/** All of a payment back, once, whoever else is at it and whatever was refunded by hand. Done only when Stripe says succeeded. */
async function giveBack(stripe: Stripe, paymentId: string, cents: number, key: string): Promise<Back> {
  const made = await stripe.refundsOf(paymentId)
  const done = made.filter((r) => r.status === 'succeeded')
  if (done.length && done.reduce((n, r) => n + r.amount, 0) >= cents) return { id: done[0].id }
  if (made.some((r) => r.status === 'pending')) return made.some((r) => r.short) ? 'owner' : 'waiting'
  // Failed, canceled, or waiting for the founder: a new one would most likely end the same, so the owner decides.
  if (made.length > done.length) return 'owner'
  try {
    const r = await stripe.refund(paymentId, key)
    return r.status === 'succeeded' ? { id: r.id } : r.status === 'pending' && !r.short ? 'waiting' : 'owner'
  } catch (e) {
    if (refused(e)) return 'owner'
    throw e
  }
}

/** One payment we never counted. */
async function finishReturn(stripe: Stripe, owed: Row, now: Date): Promise<'done' | 'waiting' | 'owner'> {
  let r: Back
  try {
    r = await giveBack(stripe, owed.payment_id, owed.cents, `return:${owed.payment_id}`)
  } catch (e) {
    if (!(e instanceof StripeError)) throw e
    logged('return', e)
    return 'waiting'
  }
  if (typeof r === 'string') return r
  await sql`update intro_returns set refund_id = ${r.id}, done_at = ${now} where payment_id = ${owed.payment_id} and done_at is null`
  return 'done'
}

// ---- the clock ----

/** Never more than what kind of call failed, and how. */
function logged(step: string, e: unknown) {
  console.error(`intros: ${step} failed ${e instanceof StripeError ? e.message : e instanceof Error ? e.name : 'unknown'}`)
}

export type OpenCounts = {
  /** Payments off, though something may be waiting. */
  off: boolean
  paid: number
  /** Pages that expired unpaid, or were closed as the intro had ended. */
  closed: number
  refunded: number
  /** Still open, or on its way: looked at again next hour. */
  waiting: number
  errors: number
  /** Codes of intros whose money needs the owner to look in Stripe. Again every hour until it is solved. */
  owner: string[]
}

/** The hourly sweep: every open Stripe page, in any state, and every refund that is not finished. Run it before expireDue. */
export async function settleOpen(now: Date = clockNow()): Promise<OpenCounts> {
  const c: OpenCounts = { off: false, paid: 0, closed: 0, refunded: 0, waiting: 0, errors: 0, owner: [] }
  const stripe = getStripe()
  if (!stripe) return { ...c, off: true }
  const each = async (rows: Row[], run: (r: Row) => Promise<Settled | 'done' | 'waiting' | 'owner'>) => {
    for (const r of rows) {
      try {
        const s = await run(r)
        const o = typeof s === 'string' ? { state: s === 'done' ? 'refunded' : 'refunding', owner: s === 'owner' } : s
        if (o.owner) c.owner.push(r.code)
        if ('error' in o) c.errors += o.error === SENT_BACK || o.owner ? 0 : 1
        else if (o.state === 'paid') c.paid++
        else if (o.state === 'refunded') c.refunded++
        else if (o.state === 'refunding' || 'url' in o) c.waiting += o.owner ? 0 : 1
        else c.closed++
      } catch (e) {
        // Refused: Stripe does not know this page, or our key may not read it. That stays so until someone looks.
        if (refused(e)) c.owner.push(r.code)
        else c.errors++
        logged('sweep', e)
      }
    }
  }
  await each(await sql`select code from intros where checkout_id is not null and payment_id is null order by id`, async (r) => {
    const i = await lookAt(r.code)
    if ('error' in i) return i
    return i.paymentId || !i.checkoutId ? { state: i.state } : settle(stripe, i, now)
  })
  // Read after the pages above, so what they sent back and did not finish is tried once more.
  await each(await sql`select code from intros where state = 'refunding' order by id`, (r) => refundIntro(stripe, r.code, now))
  await each(await sql`select r.payment_id, r.cents, i.code from intro_returns r join intros i on i.id = r.intro_id where r.done_at is null order by r.created_at, r.payment_id`, (r) => finishReturn(stripe, r, now))
  return { ...c, owner: [...new Set(c.owner)] }
}

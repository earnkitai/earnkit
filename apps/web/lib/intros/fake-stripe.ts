import { randomBytes } from 'node:crypto'
import { now as clockNow } from '../clock'
import { siteUrl } from '../site'
import { StripeError, type Dispute, type NewPage, type Page, type Refund, type Stripe } from './stripe'

/**
 * A Stripe that lives in this process, for tests and local use (KIT_FAKE_STRIPE=1, never in production). It keeps to Stripe's
 * rules that matter here: one page for one idempotency key, the same key with other words refused, a paid or expired page can't be expired, never
 * more back than was paid, and no refund of a disputed payment. fake is how a test, or a local page, plays the founder and
 * what goes wrong.
 */
export const fakeStripeOn = () => process.env.KIT_FAKE_STRIPE === '1' && process.env.NODE_ENV !== 'production'

type Op = keyof Stripe
type Paid = { amount?: number; currency?: string; intro?: string | null; card?: string | null }
type State = {
  pages: Map<string, Page>
  refunds: Map<string, Refund[]>
  /** What each idempotency key was first used for, and its answer. None while Stripe is still busy with it. */
  keys: Map<string, { asked: string; answer?: unknown }>
  disputes: Map<string, Dispute>
  calls: string[]
  /** Runs before and after Stripe does its work. Throwing noAnswer() is a timeout: before, nothing happened; after, it did. */
  on: (op: Op, when: 'before' | 'after') => unknown
  /** What new refunds answer. */
  refundStatus: string
  short: boolean
  now: () => Date
}
const fresh = (): State => ({ pages: new Map(), refunds: new Map(), keys: new Map(), disputes: new Map(), calls: [], on: () => {}, refundStatus: 'succeeded', short: false, now: clockNow })
// On globalThis: Next loads a module more than once, and every copy must see the same pages.
const held = globalThis as { kitFakeStripe?: State }
const state = () => (held.kitFakeStripe ??= fresh())

const id = (kind: string) => `${kind}_fake_${randomBytes(8).toString('hex')}`
const tick = () => new Promise((r) => setTimeout(r, 1))
export const noAnswer = () => new StripeError(0)

function find(pageId: string): Page {
  const p = state().pages.get(pageId)
  if (!p) throw new StripeError(404, 'resource_missing')
  if (p.status === 'open' && p.expiresAt <= state().now()) Object.assign(p, { status: 'expired', url: null })
  return p
}
const back = (paymentId: string) => (state().refunds.get(paymentId) ?? []).filter((r) => r.status !== 'failed' && r.status !== 'canceled').reduce((n, r) => n + r.amount, 0)
const ofPayment = (paymentId: string) => [...state().pages.values()].find((p) => p.paymentId === paymentId)
const seen = (p: Page): Page => ({ ...p, undone: !!p.paymentId && (back(p.paymentId) > 0 || state().disputes.has(p.paymentId)) })

async function act<T>(op: Op, work: () => T): Promise<T> {
  state().calls.push(op)
  await tick()
  await state().on(op, 'before')
  const out = work()
  await state().on(op, 'after')
  return structuredClone(out)
}
/** The same key gives the same answer, and does the work once. */
async function once<T>(op: Op, key: string, asked: string, work: () => T): Promise<T> {
  const before = state().keys.get(key)
  if (before && before.asked !== asked) throw new StripeError(400, 'idempotency_error')
  if (before && before.answer === undefined) throw new StripeError(409, 'idempotency_key_in_use')
  if (before) return act(op, () => before.answer as T)
  const entry: { asked: string; answer?: unknown } = { asked }
  state().keys.set(key, entry)
  try {
    return await act(op, () => (entry.answer = structuredClone(work())) as T)
  } finally {
    if (entry.answer === undefined) state().keys.delete(key)
  }
}
function newRefund(paymentId: string, amount: number, status: string): Refund {
  const r: Refund = { id: id('re'), status, amount, short: status === 'pending' && state().short, disputed: false }
  state().refunds.set(paymentId, [r, ...(state().refunds.get(paymentId) ?? [])])
  return r
}

export const fakeStripe: Stripe = {
  createPage: (p: NewPage, key) =>
    once('createPage', key, JSON.stringify(p), () => {
      const pageId = id('cs')
      const page: Page = {
        id: pageId, url: `${siteUrl()}/test/pay/${pageId}`, status: 'open', expiresAt: new Date(state().now().getTime() + 86_400_000), paid: false,
        intro: p.code, amount: p.cents, currency: 'usd', paymentId: null, card: null, undone: false,
      }
      state().pages.set(pageId, page)
      return page
    }),
  readPage: (pageId) => act('readPage', () => seen(find(pageId))),
  expirePage: (pageId) =>
    act('expirePage', () => {
      const p = find(pageId)
      if (p.status !== 'open') throw new StripeError(400)
      return Object.assign(p, { status: 'expired', url: null })
    }),
  refundsOf: (paymentId) => act('refundsOf', () => state().refunds.get(paymentId) ?? []),
  disputesOf: (paymentId) => act('disputesOf', () => [state().disputes.get(paymentId)].filter((d) => d !== undefined)),
  refund: (paymentId, key) =>
    once('refund', key, paymentId, () => {
      const left = (ofPayment(paymentId)?.amount ?? 0) - back(paymentId)
      if (state().disputes.has(paymentId) && state().disputes.get(paymentId)!.status !== 'won') throw new StripeError(400, 'charge_disputed')
      if (left <= 0) throw new StripeError(400, 'charge_already_refunded')
      return newRefund(paymentId, left, state().refundStatus)
    }),
}

/** What the founder, their bank or the owner does at Stripe. */
export const fake = {
  get state() { return state() },
  reset: () => void (held.kitFakeStripe = fresh()),
  /** Pays the page, as its founder would, or with something wrong. False when it can't be paid any more. */
  pay(pageId: string, o: Paid = {}): boolean {
    const p = find(pageId)
    if (p.status !== 'open') return false
    Object.assign(p, { card: 'card_fake' }, o, { status: 'complete', url: null, paid: true, paymentId: id('pi') })
    return true
  },
  expire: (pageId: string) => void Object.assign(find(pageId), { status: 'expired', url: null }),
  /** Someone refunds it in Stripe's own dashboard. */
  refundByHand: (paymentId: string, amount: number, status = 'succeeded') => newRefund(paymentId, amount, status),
  dispute: (paymentId: string, status = 'needs_response', amount = 40_000) => void state().disputes.set(paymentId, { status, amount }),
  /** A refund that was on its way arrives, or doesn't. */
  settleRefund: (paymentId: string, status: string, disputed = false) => state().refunds.get(paymentId)!.forEach((r) => Object.assign(r, { status, short: false, disputed })),
}

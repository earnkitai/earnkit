import { siteUrl } from '../site'

/**
 * Stripe over fetch (v8.1): its own payment page, one card payment in dollars, and refunds. Nothing here decides anything or
 * touches our database (lib/intros/pay.ts does). The key, the answers and who anyone is are never logged, and nothing about
 * the person the founder will meet is ever sent: the founder reads Stripe's page and receipt.
 */

/** Pinned: from 2026-09-30.endive on, the kinds of payment are asked for with allowed_payment_method_types. */
export const STRIPE_VERSION = '2026-12-16.endive'
const STRIPE_URL = 'https://api.stripe.com/v1'
const TIMEOUT_MS = 10_000

/** A call that failed. status 0: no usable answer, so Stripe may or may not have done it. code: Stripe's own word for it, or for the kind of error. */
export class StripeError extends Error {
  constructor(readonly status: number, readonly code: string | null = null) {
    super(`Stripe failed: ${status}${code ? ` ${code}` : ''}`)
    this.name = 'StripeError'
  }
}
/** Stripe refused: it did nothing, and asking the same again changes nothing. */
export const refused = (e: unknown): e is StripeError => e instanceof StripeError && e.status >= 400 && e.status < 500 && e.status !== 409 && e.status !== 429

/** A Checkout Session, as far as we use it. */
export type Page = {
  id: string
  /** Only while it is open. */
  url: string | null
  status: 'open' | 'complete' | 'expired'
  expiresAt: Date
  paid: boolean
  /** The intro that both the page and its payment name, for a one-off payment. Null when they don't agree or name none. */
  intro: string | null
  amount: number | null
  currency: string | null
  paymentId: string | null
  card: string | null
  /** Some or all of it was refunded, or the cardholder disputes it. */
  undone: boolean
}
export type Refund = { id: string; status: string | null; amount: number; /** Waits for money in our Stripe balance. */ short: boolean; /** Failed because the cardholder disputed the payment. */ disputed: boolean }
export type Dispute = { status: string; amount: number }
export type NewPage = { code: string; email: string; cents: number }

export type Stripe = {
  createPage(p: NewPage, key: string): Promise<Page>
  readPage(id: string): Promise<Page>
  /** Nobody can pay it any more. Refused when it is paid or expired already. */
  expirePage(id: string): Promise<Page>
  refundsOf(paymentId: string): Promise<Refund[]>
  disputesOf(paymentId: string): Promise<Dispute[]>
  /** Whatever is left of the payment, all of it. */
  refund(paymentId: string, key: string): Promise<Refund>
}

/** Where Stripe sends the founder: our own page of the intro, which opens only for them. */
export const returnUrls = (code: string) => ({ success: `${siteUrl()}/i/${code}?paid=1`, cancel: `${siteUrl()}/i/${code}` })

const pageParams = (p: NewPage): Record<string, string> => ({
  mode: 'payment',
  'line_items[0][quantity]': '1',
  'line_items[0][price_data][currency]': 'usd',
  'line_items[0][price_data][unit_amount]': String(p.cents),
  'line_items[0][price_data][product_data][name]': 'EarnKit intro',
  'line_items[0][price_data][product_data][description]': "All of it back if they're not the right person, or if you don't meet.",
  // Cards only: they are paid, or not, at once, and have the fingerprint that finds an earlier refund.
  'allowed_payment_method_types[0]': 'card',
  'wallet_options[link][display]': 'never',
  'adaptive_pricing[enabled]': 'false',
  customer_email: p.email,
  'metadata[intro]': p.code,
  'payment_intent_data[metadata][intro]': p.code,
  'payment_intent_data[statement_descriptor_suffix]': 'EARNKIT',
  success_url: returnUrls(p.code).success,
  cancel_url: returnUrls(p.code).cancel,
})

type Json = Record<string, any>
function toPage(s: Json): Page {
  const pi: Json | null = s.payment_intent && typeof s.payment_intent === 'object' ? s.payment_intent : null
  const charge: Json | null = pi?.latest_charge && typeof pi.latest_charge === 'object' ? pi.latest_charge : null
  const paid = s.payment_status === 'paid'
  // Half an answer is no answer: a paid page must say which payment, so it can be counted or sent back.
  if (typeof s.id !== 'string' || !['open', 'complete', 'expired'].includes(s.status) || (paid && s.mode === 'payment' && !charge)) throw new StripeError(0)
  const intro = s.metadata?.intro
  return {
    id: s.id, url: s.url ?? null, status: s.status, expiresAt: new Date(s.expires_at * 1000), paid,
    intro: s.mode === 'payment' && typeof intro === 'string' && (!pi || pi.metadata?.intro === intro) ? intro : null,
    amount: s.amount_total ?? null, currency: s.currency ?? null, paymentId: pi?.id ?? null,
    card: charge?.payment_method_details?.card?.fingerprint ?? null, undone: !!charge && (charge.amount_refunded > 0 || charge.disputed === true),
  }
}
const toRefund = (r: Json): Refund => ({ id: r.id, status: r.status ?? null, amount: r.amount, short: r.status === 'pending' && r.pending_reason === 'insufficient_funds', disputed: r.failure_reason === 'charge_for_pending_refund_disputed' })

export function stripeOver(apiKey: string, fetchFn: typeof fetch = fetch): Stripe {
  async function call(method: 'GET' | 'POST', path: string, params: Record<string, string>, key?: string): Promise<Json> {
    const form = new URLSearchParams(params).toString()
    let res: Response
    let body: Json | null
    try {
      res = await fetchFn(`${STRIPE_URL}${path}${method === 'GET' ? `?${form}` : ''}`, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`, 'Stripe-Version': STRIPE_VERSION,
          ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(key ? { 'Idempotency-Key': key } : {}),
        },
        body: method === 'POST' ? form : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
        cache: 'no-store',
      })
      body = await res.json().catch(() => null)
    } catch {
      throw new StripeError(0)
    }
    if (!res.ok) throw new StripeError(res.status, /^[a-z_]{1,60}$/.exec(body?.error?.code ?? body?.error?.type ?? '')?.[0] ?? null)
    if (!body) throw new StripeError(0)
    return body
  }
  async function all(path: string, paymentId: string): Promise<Json[]> {
    const { data } = await call('GET', path, { payment_intent: paymentId, limit: '100' })
    if (!Array.isArray(data)) throw new StripeError(0)
    return data
  }
  const expand = { 'expand[0]': 'payment_intent.latest_charge' }
  const page = (id: string) => `/checkout/sessions/${encodeURIComponent(id)}`
  return {
    createPage: async (p, key) => toPage(await call('POST', '/checkout/sessions', { ...pageParams(p), ...expand }, key)),
    readPage: async (id) => toPage(await call('GET', page(id), expand)),
    expirePage: async (id) => toPage(await call('POST', `${page(id)}/expire`, expand)),
    refundsOf: async (paymentId) => (await all('/refunds', paymentId)).map(toRefund),
    disputesOf: async (paymentId) => (await all('/disputes', paymentId)).map((d) => ({ status: d.status, amount: d.amount })),
    refund: async (paymentId, key) => toRefund(await call('POST', '/refunds', { payment_intent: paymentId }, key)),
  }
}

/** KIT_STRIPE_KEY, or null: a live key only in production, a test key only outside it. Restricted keys (rk_) are fine. */
export function stripeKey(env: Record<string, string | undefined> = process.env): string | null {
  const key = env.KIT_STRIPE_KEY?.trim()
  if (!key) return null
  if ((env.NODE_ENV === 'production' ? /^[sr]k_live_\w+$/ : /^[sr]k_test_\w+$/).test(key)) return key
  console.error(`intros: KIT_STRIPE_KEY is not a ${env.NODE_ENV === 'production' ? 'live' : 'test'} key, so payments are off`)
  return null
}

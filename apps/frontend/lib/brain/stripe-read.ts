/**
 * Brain v1 B1: the brain's only door to Stripe. Three GET reads (a charge, a payment intent, a checkout session)
 * against https://api.stripe.com/v1, through one injectable fetch. There is no write here and none can be added by a
 * caller: the module exports the three reads and nothing that takes a method or a path.
 *
 * - The key is named, never passed: a read takes the NAME of an env var (`^STRIPE_[A-Z0-9_]+$`, as the project row
 *   stores it) and reads its value from the environment at call time. An unset variable is `no_key`, with the name.
 * - An id is checked before any request (`STRIPE_ID`), so a malformed id makes no call and can never change the path.
 * - Each object's `project_tag` is its metadata `earnkit_project` (trimmed, lower-case), or null: money.ts records a
 *   payment as verified only when that tag is the project's payment tag.
 * - A charge carries `captured` and `amount_captured`: money.ts counts only what was captured.
 * - What comes back is a typed result with a few named fields of the object, or a typed reason: `not_found` (404, or
 *   Stripe's `resource_missing`), `key_problem` (401, 403), `unavailable` (a timeout after 10 seconds, a network
 *   error, a 5xx, a rate limit, an answer that is not the JSON object asked for).
 * - The key value, the Authorization header and Stripe's raw body never appear in a result, an error or a log line.
 *   One line is logged per read: the object type and the HTTP status.
 */

export const STRIPE_API = 'https://api.stripe.com/v1';
/** A Stripe id the brain will look up: a charge (`ch_`, `py_`), a payment intent (`pi_`) or a checkout session. */
export const STRIPE_ID = /^(ch|py|pi|cs_test|cs_live)_[A-Za-z0-9_]{6,200}$/;
/** The name of an env var that may hold a Stripe key: the CHECK on brain_projects' two key-name columns. */
export const KEY_NAME = /^STRIPE_[A-Z0-9_]+$/;
export const TIMEOUT_MS = 10_000;

export type StripeKind = 'charge' | 'payment_intent' | 'checkout_session';
/** The kind of object an id names, or null for anything that is no id the brain reads. Pure. */
export function kindOf(id: unknown): StripeKind | null {
  if (typeof id !== 'string' || !STRIPE_ID.test(id)) return null;
  if (id.startsWith('pi_')) return 'payment_intent';
  return id.startsWith('cs_') ? 'checkout_session' : 'charge';
}

export type ReadFailure =
  | { ok: false; reason: 'bad_id' }
  | { ok: false; reason: 'no_key'; key_name: string }
  | { ok: false; reason: 'not_found' | 'key_problem' | 'unavailable' };
export type Charge = {
  id: string;
  paid: boolean;
  status: string;
  refunded: boolean;
  amount: number;
  /** Whether the money was taken. False on an authorisation that was never captured. */
  captured: boolean;
  /** What was taken, in the currency's smallest unit: less than `amount` on a partial capture. */
  amount_captured: number;
  amount_refunded: number;
  currency: string;
  livemode: boolean;
  disputed: boolean;
  payment_intent: string | null;
  project_tag: string | null;
};
export type PaymentIntent = { id: string; status: string; livemode: boolean; latest_charge: string | null; project_tag: string | null };
/** `mode`: `payment`, `subscription` or `setup`. A subscription session has no payment intent of its own. */
export type CheckoutSession = { id: string; mode: string; payment_status: string; livemode: boolean; payment_intent: string | null; project_tag: string | null };
/** The metadata key that says which project a payment is for. */
export const PROJECT_TAG = 'earnkit_project';
export type Read<T> = { ok: true; object: T } | ReadFailure;

export type ReadOptions = {
  /** Default: the global fetch. Tests inject one that serves fixtures. */
  fetch?: typeof fetch;
  /** Default: process.env, read at call time. */
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
};

const PATHS: Record<StripeKind, string> = { charge: 'charges', payment_intent: 'payment_intents', checkout_session: 'checkout/sessions' };
const OBJECT: Record<StripeKind, string> = { charge: 'charge', payment_intent: 'payment_intent', checkout_session: 'checkout.session' };
const UNAVAILABLE: ReadFailure = { ok: false, reason: 'unavailable' };

/** An id field that Stripe gives as a string, or as the object itself when expanded. */
const idOf = (v: unknown): string | null => {
  if (typeof v === 'string' && v !== '') return v;
  const id = v && typeof v === 'object' ? (v as { id?: unknown }).id : null;
  return typeof id === 'string' && id !== '' ? id : null;
};

/** An object's project tag: its metadata `earnkit_project`, trimmed and lower-case; null when it has none. */
const tagOf = (body: Record<string, unknown>): string | null => {
  const meta = body.metadata && typeof body.metadata === 'object' ? (body.metadata as Record<string, unknown>)[PROJECT_TAG] : undefined;
  const tag = typeof meta === 'string' ? meta.trim().toLowerCase() : '';
  return tag === '' || tag.length > 100 ? null : tag;
};

/** One GET. The body it returns is Stripe's parsed object, for the three readers below only; it is never exported. */
async function get(kind: StripeKind, id: string, keyName: string, o: ReadOptions): Promise<{ ok: true; body: Record<string, unknown> } | ReadFailure> {
  if (kindOf(id) !== kind) return { ok: false, reason: 'bad_id' };
  // A name that could be no Stripe key variable is never looked up in the environment.
  if (!KEY_NAME.test(keyName)) return { ok: false, reason: 'no_key', key_name: 'an invalid name' };
  const key = (o.env ?? process.env)[keyName];
  if (typeof key !== 'string' || key.trim() === '') return { ok: false, reason: 'no_key', key_name: keyName };
  const send = o.fetch ?? fetch;
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve('timeout');
    }, o.timeoutMs ?? TIMEOUT_MS);
  });
  let status = 0;
  try {
    const answer = (async () => {
      const res = await send(`${STRIPE_API}/${PATHS[kind]}/${id}`, { method: 'GET', headers: { Authorization: `Bearer ${key}` }, signal: abort.signal, redirect: 'error' });
      status = res.status;
      const text = await res.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      return { status: res.status, body };
    })();
    // A fetch that fails after the timeout has won must not become an unhandled rejection.
    answer.catch(() => undefined);
    const got = await Promise.race([answer, timedOut]);
    if (got === 'timeout') {
      console.log(`[stripe] read ${kind} timeout`);
      return UNAVAILABLE;
    }
    console.log(`[stripe] read ${kind} ${got.status}`);
    const body = got.body && typeof got.body === 'object' && !Array.isArray(got.body) ? (got.body as Record<string, unknown>) : null;
    const code = body && body.error && typeof body.error === 'object' ? (body.error as { code?: unknown }).code : undefined;
    if (got.status === 404 || code === 'resource_missing') return { ok: false, reason: 'not_found' };
    if (got.status === 401 || got.status === 403) return { ok: false, reason: 'key_problem' };
    if (got.status !== 200 || !body || body.object !== OBJECT[kind] || body.id !== id || typeof body.livemode !== 'boolean') return UNAVAILABLE;
    return { ok: true, body };
  } catch {
    // The error is not logged or passed on: a fetch error can carry the request it was for.
    console.log(`[stripe] read ${kind} ${status === 0 ? 'no answer' : status}`);
    return UNAVAILABLE;
  } finally {
    clearTimeout(timer);
  }
}

/** GET /v1/charges/:id with the key the env var `keyName` holds. */
export async function readCharge(id: string, keyName: string, o: ReadOptions = {}): Promise<Read<Charge>> {
  const r = await get('charge', id, keyName, o);
  if (!r.ok) return r;
  const b = r.body;
  if (typeof b.amount !== 'number' || !Number.isSafeInteger(b.amount) || b.amount < 0 || typeof b.currency !== 'string' || typeof b.status !== 'string') return UNAVAILABLE;
  const refundedAmount = typeof b.amount_refunded === 'number' ? b.amount_refunded : 0;
  // A charge that does not say what was captured is read as nothing captured.
  const capturedAmount = typeof b.amount_captured === 'number' && Number.isSafeInteger(b.amount_captured) && b.amount_captured >= 0 ? b.amount_captured : 0;
  return {
    ok: true,
    object: {
      id,
      paid: b.paid === true,
      status: b.status,
      refunded: b.refunded === true,
      amount: b.amount,
      captured: b.captured === true,
      amount_captured: capturedAmount,
      amount_refunded: refundedAmount,
      currency: b.currency,
      livemode: b.livemode as boolean,
      disputed: b.disputed === true || (b.dispute !== null && b.dispute !== undefined),
      payment_intent: kindOf(idOf(b.payment_intent)) === 'payment_intent' ? idOf(b.payment_intent) : null,
      project_tag: tagOf(b),
    },
  };
}

/** GET /v1/payment_intents/:id. */
export async function readPaymentIntent(id: string, keyName: string, o: ReadOptions = {}): Promise<Read<PaymentIntent>> {
  const r = await get('payment_intent', id, keyName, o);
  if (!r.ok) return r;
  const b = r.body;
  if (typeof b.status !== 'string') return UNAVAILABLE;
  const charge = idOf(b.latest_charge);
  return { ok: true, object: { id, status: b.status, livemode: b.livemode as boolean, latest_charge: kindOf(charge) === 'charge' ? charge : null, project_tag: tagOf(b) } };
}

/** GET /v1/checkout/sessions/:id. */
export async function readCheckoutSession(id: string, keyName: string, o: ReadOptions = {}): Promise<Read<CheckoutSession>> {
  const r = await get('checkout_session', id, keyName, o);
  if (!r.ok) return r;
  const b = r.body;
  const intent = idOf(b.payment_intent);
  return {
    ok: true,
    object: { id, mode: typeof b.mode === 'string' ? b.mode : '', payment_status: typeof b.payment_status === 'string' ? b.payment_status : '', livemode: b.livemode as boolean, payment_intent: kindOf(intent) === 'payment_intent' ? intent : null, project_tag: tagOf(b) },
  };
}

/**
 * Brain v1 B1: money. A bot reports a payment through `report` (event `payment_reported`) and the brain decides what
 * it is by looking it up in Stripe itself, read-only (stripe-read.ts). The brain never moves money: there is no
 * charge, refund or transfer anywhere in it.
 *
 * `payment_reported` carries `{ stripe_id?, amount?, currency?, note? }`.
 * - With `stripe_id` (a charge, a payment intent or a checkout session id): the id is resolved to its charge (a
 *   payment intent through `latest_charge`; a checkout session through its payment intent). An id that does not say
 *   its mode is tried with the project's test key, then its live key; `cs_test_` and `cs_live_` pick the key. The
 *   payment must be tagged for the project: the first of the charge, its payment intent and the checkout session
 *   (when one was reported) that carries metadata `earnkit_project` must name the project's slug. Every project's key
 *   names may point at one Stripe account, so without the tag any project could claim any payment on it. No tag, or
 *   a tag for another slug, is rejected with the same words. A payment link's metadata reaches the checkout session
 *   only, so the bot reports the session id. Then the
 *   charge Stripe returns decides, and nothing the bot sent does: paid, status succeeded, not refunded (in whole or in
 *   part) and not disputed, in test mode, is a `brain_money` row `verified_test`; in live mode `verified`, with
 *   `counts_as_proof` true when the amount is above zero. Anything else is rejected with a short reason and no row.
 *   Amount, currency (lower-case) and livemode are Stripe's.
 * - One payment is one row: the row holds the charge id, so the same id again, or the payment intent after its
 *   charge, is `duplicate: true` and writes nothing. A charge already recorded under another project is rejected with
 *   a reason that names no project.
 * - Without `stripe_id`: a `stated` row with the bot's amount (a whole number in the currency's smallest unit) and
 *   currency. It never counts as proof. Only the event's `idempotency_key` keeps it from being recorded twice.
 * - From an untrusted source it is refused like every typed event; but a verified row does not lean on trust at all.
 *
 * B2: `money` is the read-only tool: a project's money rows, newest first (at most 200), the totals by status and
 * currency, and `verified_customers`, the number of rows that count as proof. A row shows the last 4 characters of
 * its Stripe id and never the id. Only the caller's own project is read: another founder's is not found.
 *
 * The Stripe reads never run under a lock: `report` calls `verifyPayment` before its transaction (`keyNames` reads the
 * project's two key names with no lock), then `recordPayment` writes under the project's row lock and checks for a
 * duplicate again there. When Stripe cannot be reached the event is rejected and nothing is stored.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { sql, type Db } from '../v5/db';
import { inputDetail } from '../v5/tool-input';
import { badInput, optionalText, projectRefusal, signInRefusal, type CheckinContext, type CheckinRefusal } from './checkin';
import type { Stage } from './playbook';
import { normalizeCurrency, resolveProject } from './projects';
import { PROJECT_TAG, kindOf, readCharge, readCheckoutSession, readPaymentIntent, type Charge, type ReadFailure, type ReadOptions } from './stripe-read';

export const MONEY_STATUSES = ['verified', 'verified_test', 'stated'] as const;
export type MoneyStatus = (typeof MONEY_STATUSES)[number];
export const PAYMENT_NOTE_MAX = 500;
/** The largest amount a stated row takes: far above any real payment, far below what a bigint column holds. */
export const AMOUNT_MAX = 100_000_000_000;

export const STRIPE_UNREACHABLE = 'Stripe could not be reached; report it again later';
export const ALREADY_RECORDED_PAYMENT = 'that payment is already recorded';
export const NOT_FOUND = 'Stripe has no payment with that id';
export const NOT_SUCCEEDED = 'that payment has not succeeded';
export const REFUNDED = 'that payment was refunded';
export const DISPUTED = 'that payment is disputed';
export const NO_PAYMENT_YET = 'that checkout has no payment yet';
export const BAD_STRIPE_ID = 'payload.stripe_id is not a Stripe charge, payment intent or checkout session id';
/** The same words whether there is no tag or the tag names another project: the other slug is never shown. */
export const notTagged = (slug: string): string =>
  `That payment is not tagged for this project. Add metadata ${PROJECT_TAG}=${slug} to the payment link in Stripe, then report the checkout session id.`;
export const UNTRUSTED_PAYMENT = 'payment_reported cannot come from an untrusted source';
export const STATED_NEEDS = 'payment_reported needs payload.stripe_id, or payload.amount (a whole number in the smallest unit, like 4900 for 49.00) and payload.currency (three letters, like usd)';
const noKey = (name: string): string => `the env var ${name} is not set`;
const KEY_REFUSED = 'Stripe refused the key';

type Payload = Record<string, unknown>;
/** A reported payment as the brain reads it: an id to look up, or a stated amount. */
export type PaymentClaim = { stripe_id: string; note?: string } | { stripe_id?: undefined; amount: number; currency: string; note?: string };

/**
 * A `payment_reported` payload, checked: the claim, or why it cannot be read. With `stripe_id` the bot's amount and
 * currency are dropped (Stripe's are used). Pure.
 */
export function readPayment(p: Payload): { ok: true; claim: PaymentClaim } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (p.note !== undefined && p.note !== null && (typeof p.note !== 'string' || p.note.length > PAYMENT_NOTE_MAX)) return no(`payload.note is at most ${PAYMENT_NOTE_MAX} characters`);
  const note = typeof p.note === 'string' && p.note.trim() !== '' ? { note: p.note } : {};
  if (p.stripe_id !== undefined && p.stripe_id !== null) {
    if (kindOf(p.stripe_id) === null) return no(BAD_STRIPE_ID);
    return { ok: true, claim: { stripe_id: p.stripe_id as string, ...note } };
  }
  const currency = typeof p.currency === 'string' ? normalizeCurrency(p.currency) : null;
  if (typeof p.amount !== 'number' || !Number.isSafeInteger(p.amount) || p.amount < 0 || p.amount > AMOUNT_MAX || currency === null) return no(STATED_NEEDS);
  return { ok: true, claim: { amount: p.amount, currency, ...note } };
}

export type KeyNames = { test: string; live: string };
export type Verification =
  | { ok: true; charge_id: string; status: 'verified' | 'verified_test'; amount: number; currency: string; livemode: boolean; counts_as_proof: boolean }
  | { ok: false; reason: string };

/** What a charge Stripe returned is worth. Pure. */
export function judgeCharge(c: Charge): Verification {
  if (c.disputed) return { ok: false, reason: DISPUTED };
  if (c.refunded || c.amount_refunded > 0) return { ok: false, reason: REFUNDED };
  if (!c.paid || c.status !== 'succeeded') return { ok: false, reason: NOT_SUCCEEDED };
  const currency = normalizeCurrency(c.currency);
  if (currency === null) return { ok: false, reason: STRIPE_UNREACHABLE };
  return c.livemode
    ? { ok: true, charge_id: c.id, status: 'verified', amount: c.amount, currency, livemode: true, counts_as_proof: c.amount > 0 }
    : { ok: true, charge_id: c.id, status: 'verified_test', amount: c.amount, currency, livemode: false, counts_as_proof: false };
}

/** Why no key found the object, in one short line: the strongest of what each key said. Pure. */
export function failureReason(failures: readonly ReadFailure[]): string {
  if (failures.some((f) => f.reason === 'unavailable')) return STRIPE_UNREACHABLE;
  const unset = failures.flatMap((f) => (f.reason === 'no_key' ? [f.key_name] : []));
  if (failures.some((f) => f.reason === 'not_found')) return unset.length > 0 ? `${NOT_FOUND}; ${noKey(unset[0])}` : NOT_FOUND;
  if (failures.some((f) => f.reason === 'key_problem')) return KEY_REFUSED;
  if (unset.length > 0) return unset.map(noKey).join('; ');
  return BAD_STRIPE_ID;
}

type Found = { ok: true; charge: Charge; /** The project tags of the charge, its payment intent and the session, in that order. */ tags: (string | null)[] };
/**
 * The charge an id names, read with one key: the charge itself, a payment intent's latest charge, or a session's;
 * and the project tags of what was read. A charge reported by its own id with no tag gets one more read, its payment
 * intent, for the tag. The checkout session cannot be found from a charge with these three reads.
 */
async function chargeWith(stripeId: string, keyName: string, o: ReadOptions): Promise<Found | { ok: false; failure: ReadFailure } | { ok: false; reason: string }> {
  let id = stripeId;
  let sessionTag: string | null = null;
  let intentTag: string | null = null;
  let intentRead = false;
  if (kindOf(id) === 'checkout_session') {
    const s = await readCheckoutSession(id, keyName, o);
    if (!s.ok) return { ok: false, failure: s };
    if (s.object.payment_intent === null) return { ok: false, reason: NO_PAYMENT_YET };
    sessionTag = s.object.project_tag;
    id = s.object.payment_intent;
  }
  if (kindOf(id) === 'payment_intent') {
    const pi = await readPaymentIntent(id, keyName, o);
    if (!pi.ok) return { ok: false, failure: pi };
    if (pi.object.latest_charge === null) return { ok: false, reason: NOT_SUCCEEDED };
    intentTag = pi.object.project_tag;
    intentRead = true;
    id = pi.object.latest_charge;
  }
  const c = await readCharge(id, keyName, o);
  if (!c.ok) return { ok: false, failure: c };
  if (c.object.project_tag === null && !intentRead && c.object.payment_intent !== null) {
    const pi = await readPaymentIntent(c.object.payment_intent, keyName, o);
    if (!pi.ok && pi.reason === 'unavailable') return { ok: false, failure: pi };
    if (pi.ok) intentTag = pi.object.project_tag;
  }
  return { ok: true, charge: c.object, tags: [c.object.project_tag, intentTag, sessionTag] };
}

/** Whether what Stripe returned is tagged for this project: the first tag found, charge first, must be its slug. Pure. */
export function taggedFor(tags: readonly (string | null)[], slug: string): boolean {
  const first = tags.find((t) => t !== null);
  return first !== undefined && first === slug.trim().toLowerCase();
}

/**
 * Looks a reported id up in Stripe and says what it is worth to the project `slug`. `cs_test_` reads with the test
 * key and `cs_live_` with the live key; any other id is tried with the test key, then the live key. A payment not
 * tagged for the project is rejected before anything else about it is said. Reads only; no database, no lock.
 */
export async function verifyPayment(stripeId: string, keys: KeyNames, slug: string, o: ReadOptions = {}): Promise<Verification> {
  if (kindOf(stripeId) === null) return { ok: false, reason: BAD_STRIPE_ID };
  const order = stripeId.startsWith('cs_test_') ? [keys.test] : stripeId.startsWith('cs_live_') ? [keys.live] : [keys.test, keys.live];
  const failures: ReadFailure[] = [];
  for (const keyName of order) {
    const found = await chargeWith(stripeId, keyName, o);
    if (found.ok) return taggedFor(found.tags, slug) ? judgeCharge(found.charge) : { ok: false, reason: notTagged(slug) };
    if ('reason' in found) return found;
    failures.push(found.failure);
    // Stripe did not answer: the other key would say nothing truer. Report it again later.
    if (found.failure.reason === 'unavailable') break;
  }
  return { ok: false, reason: failureReason(failures) };
}

/** The names of the env vars that hold a project's Stripe keys (never a value). No lock is taken. */
export async function keyNames(projectId: string, db: Db = sql()): Promise<KeyNames | null> {
  const [r] = await db<{ test: string; live: string }[]>`SELECT stripe_test_key_name AS test, stripe_live_key_name AS live FROM brain_projects WHERE id = ${projectId}`;
  return r ? { test: r.test, live: r.live } : null;
}

export type MoneyFacts = { status: MoneyStatus; amount: number; currency: string; livemode: boolean | null; counts_as_proof: boolean };
type MoneyRow = { id: string; project_id: string; status: MoneyStatus; amount: string; currency: string; livemode: boolean | null; counts_as_proof: boolean };
const facts = (r: MoneyRow): MoneyFacts => ({ status: r.status, amount: Number(r.amount), currency: r.currency, livemode: r.livemode, counts_as_proof: r.counts_as_proof });

export type Recorded =
  | { result: 'stored'; money_id: string; money: MoneyFacts }
  | { result: 'duplicate'; money_id: string; money: MoneyFacts }
  | { result: 'rejected'; reason: string };

/**
 * Writes the money row for a reported payment, under the project's row lock (the caller holds it). `verified` is
 * what `verifyPayment` said for a claim with an id (undefined when it was never asked: rejected as unreachable).
 * A charge the project already has is a duplicate; one another project has is rejected without naming it. The
 * insert itself is ON CONFLICT DO NOTHING, so two projects that report one charge at once never raise.
 */
export async function recordPayment(tx: postgres.TransactionSql, projectId: string, claim: PaymentClaim, verified: Verification | undefined, now: Date): Promise<Recorded> {
  const columns = tx`id, project_id, status, amount, currency, livemode, counts_as_proof`;
  if (claim.stripe_id === undefined) {
    const [row] = await tx<MoneyRow[]>`
      INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof, created_at)
      VALUES (${projectId}, NULL, 'payment', ${claim.amount}, ${claim.currency}, NULL, 'stated', false, ${now}) RETURNING ${columns}`;
    return { result: 'stored', money_id: String(row.id), money: facts(row) };
  }
  if (verified === undefined) return { result: 'rejected', reason: STRIPE_UNREACHABLE };
  if (!verified.ok) return { result: 'rejected', reason: verified.reason };
  const [made] = await tx<MoneyRow[]>`
    INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof, created_at)
    VALUES (${projectId}, ${verified.charge_id}, 'payment', ${verified.amount}, ${verified.currency}, ${verified.livemode}, ${verified.status}, ${verified.counts_as_proof}, ${now})
    ON CONFLICT (stripe_object_id) DO NOTHING RETURNING ${columns}`;
  if (made) return { result: 'stored', money_id: String(made.id), money: facts(made) };
  const [taken] = await tx<MoneyRow[]>`SELECT ${columns} FROM brain_money WHERE stripe_object_id = ${verified.charge_id}`;
  if (taken && String(taken.project_id) === String(projectId)) return { result: 'duplicate', money_id: String(taken.id), money: facts(taken) };
  return { result: 'rejected', reason: ALREADY_RECORDED_PAYMENT };
}

export const MONEY_ROWS_MAX = 200;
export const MoneyInput = z.object({ project: optionalText }).strict();
export type MoneyListRow = {
  id: string;
  kind: string;
  status: MoneyStatus;
  amount: number;
  currency: string;
  livemode: boolean | null;
  counts_as_proof: boolean;
  created_at: string;
  /** The last 4 characters of the Stripe charge id; null on a stated row. */
  stripe_id_last4: string | null;
};
export type MoneyTotal = { status: MoneyStatus; currency: string; amount: number; count: number };
export type MoneyReply = {
  project: { slug: string; stage: Stage };
  /** Newest first, at most 200. */
  rows: MoneyListRow[];
  /** Every row of the project, by status and currency; amounts in the currency's smallest unit. */
  totals: MoneyTotal[];
  /** Rows that count as proof: live payments the brain read in Stripe as succeeded, above zero. */
  verified_customers: number;
  /** Only when the project has more rows than `rows` shows. */
  more_rows?: number;
};

/**
 * What a project has earned, as recorded. `args` is the tool's input as the caller sent it. Reads only, and only
 * the caller's own project: another founder's project name gets the same `not_found` as a name nobody has.
 */
export async function money(ctx: CheckinContext, args: unknown, db: Db = sql()): Promise<MoneyReply | CheckinRefusal> {
  const builderId = ctx.builderId;
  if (builderId === null) return signInRefusal(ctx, 'money');
  const parsed = MoneyInput.safeParse(args ?? {});
  if (!parsed.success) return badInput(inputDetail(parsed.error));
  const found = await resolveProject(builderId, parsed.data.project, db);
  if (!found.ok) {
    const refused = projectRefusal(found, 'money');
    return refused === 'sign_in' ? signInRefusal(ctx, 'money') : refused;
  }
  const project = found.project;
  type Row = { id: string; kind: string; status: MoneyStatus; amount: string; currency: string; livemode: boolean | null; counts_as_proof: boolean; created_at: Date; last4: string | null };
  const rows = await db<Row[]>`
    SELECT id, kind, status, amount, currency, livemode, counts_as_proof, created_at, right(stripe_object_id, 4) AS last4
    FROM brain_money WHERE project_id = ${project.id} ORDER BY created_at DESC, id DESC LIMIT ${MONEY_ROWS_MAX}`;
  const totals = await db<{ status: MoneyStatus; currency: string; amount: string; count: number; proof: number }[]>`
    SELECT status, currency, sum(amount)::text AS amount, count(*)::int AS count, (count(*) FILTER (WHERE counts_as_proof))::int AS proof
    FROM brain_money WHERE project_id = ${project.id} GROUP BY status, currency ORDER BY status, currency`;
  const all = totals.reduce((n, t) => n + t.count, 0);
  return {
    project: { slug: project.slug, stage: project.stage },
    rows: rows.map((r) => ({
      id: String(r.id),
      kind: r.kind,
      status: r.status,
      amount: Number(r.amount),
      currency: r.currency,
      livemode: r.livemode,
      counts_as_proof: r.counts_as_proof,
      created_at: r.created_at.toISOString(),
      stripe_id_last4: r.last4,
    })),
    totals: totals.map((t) => ({ status: t.status, currency: t.currency, amount: Number(t.amount), count: t.count })),
    verified_customers: totals.reduce((n, t) => n + t.proof, 0),
    ...(all > rows.length ? { more_rows: all - rows.length } : {}),
  };
}

/**
 * Brain v2.0: `report`. One call carries what happened on a day: a result for each order, the drafts (the day's
 * batch), the founder's taps and any other event. Only Chief calls it. A normal day sends it twice: once with the
 * results and the drafts, once with the taps after the founder answers.
 *
 * Everything is decided in one transaction under the locks every brain write takes (the founder's row, then the
 * project's), so two reports for one project run one after the other and a key is never written twice.
 *
 * `day` names the served day the report is for; with none it is the latest served day. `key` (optional, 1 to 200
 * characters) names the report itself: a second report with the same key gets the first reply with
 * `already_reported: true` and nothing at all is written. `usage_pct` is stored as the day's `usage_end`.
 *
 * The parts are taken in this order: taps, results, events, drafts. So a draft is never tapped in the call that
 * drafts it, and a yes can come with the event it allows.
 * - A result (`order`, `outcome`: done, blocked or failed, `note`) is one row in `brain_runs` per order per day. The
 *   order must be one the day issued. A second result replaces a blocked or failed one and never a done one.
 * - A draft (`key`, `person`, `channel`, `kind`: first, follow_up or reply; no text) becomes a `send` event in state
 *   `intended` that carries the day's date, and adds to the day's `drafts`. It is taken only for the latest day,
 *   before its batch is sent, when the day issued a Sell order for that kind, the legal review is logged, the
 *   person is not marked skip and the batch is within 15 first messages and 10 others, carried drafts counted in.
 * - A tap is the founder's answer: `gate` and `quote` (his words), stored as a `founder_yes`. A tap from an
 *   untrusted source is refused. The gate `batch` also carries `sent` and `skipped`: keys of drafts. Each sent key
 *   must be a draft of the latest served day or of the batch carried into it; it moves to `done` with `done_at`.
 *   A key with no such draft is rejected and the rest stand. A person marked skip and more than 25 first messages in
 *   24 hours are refused whatever the tap says. A skipped key moves to `failed`. With at least one key sent the day's
 *   `batch_sent_at` is set. A tap for any day but the latest is refused: that batch was carried or dropped.
 *
 * The reply is thin: counts of what was stored, each rejection once with the places it applies to, whether the batch
 * needs its yes, the streak, and `come_back_at` once nothing more is owed that day. Events answer as before, one
 * result each, only when the report carried events.
 *
 * Events (at most 50, each payload at most 8,000 bytes):
 * - A side effect (`post`, `refund_request`, `deploy`) must carry `idempotency_key` and `state`. `intended` with a
 *   new key is stored. `intended` with a key the project already has for that type is `duplicate: true` and nothing
 *   is written. `done` or `failed` moves the `intended` row to that state, adds `done_at` or `failed_at` to its
 *   payload and keeps the payload it came with under `result`, each text cut to 500 characters; with no `intended`
 *   row it is rejected. A key used with another type is rejected. A `send` is never an event: it is a draft.
 * - Any other event is stored with state `done`. With a key, a second one with the same key is a duplicate.
 * - `report` and `day` are the brain's own event types and are rejected.
 * - `payment_reported` with a `stripe_id` is looked up in Stripe before the transaction starts (money.ts), so no
 *   lock is held across the network. Only a payment tagged for the project in Stripe is verified. At most 5 such
 *   lookups in one report, and none after the first answer that says Stripe could not be reached.
 * - Before a new event is stored it must pass the rules in guards.ts. A stored `stage_change` moves the project to
 *   its new stage at the report's time.
 * - A stored `offer_set` writes its fields to the project row; its result carries `offer`.
 * One rejected part undoes nothing else.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { inTx, sql, type Db } from '../v5/db';
import { tooDeep } from '../v5/secrets';
import { comeBackAt } from './calendar';
import { DAY_COLUMNS, USAGE_LINE, clockOf, streakOf, type DayRow } from './day';
import { FIRST_MAX, OTHER_MAX } from './orders';
import { readUsage } from './usage';
import { inputDetail, refuse, type Refused } from '../v5/tool-input';
import { badInput, lockedProject, optionalText, signInRefusal, type BrainContext, type BrainRefusal } from './access';
import { CUSTOMERS_FOR_DELIVER, EVENT_STATES, NO_PAYMENT_WARNING, REVIEW_AFTER_MS, fewPaymentsWarning, SEND_NEEDS_BATCH, countsAsFirst, sendProblem, MARKED_SKIP, NO_LEGAL_REVIEW, SEND_KINDS, SIDE_EFFECT_TYPES, SOURCES, excerpt, guard, isSideEffect, prepare, sendFacts, storedSource, type EventState, type GuardEvent, type Source } from './guards';
import { ALREADY_RECORDED_PAYMENT, STRIPE_UNREACHABLE, keyNames, recordPayment, verifyPayment, type MoneyFacts, type PaymentClaim, type Verification } from './money';
import { changedPageFields, offerLine, offerStatus, type OfferFields, type OfferStatus } from './offer';
import type { ReadOptions } from './stripe-read';
import { isOwnerGithubId, resolveProject, type Project, type Stage } from './projects';

export { EVENT_STATES, SIDE_EFFECT_TYPES, SOURCES, isSideEffect, type EventState, type Source };
/** Event types only the brain writes. */
export const OWN_TYPES: readonly string[] = ['checkin', 'report', 'day'];
export const EVENT_TYPE = /^[a-z][a-z0-9_]{1,39}$/;
export const EVENTS_MAX = 50;
export const PAYLOAD_MAX_BYTES = 8_000;
export const PAYLOAD_MAX_DEPTH = 8;
export const KEY_MAX = 200;
/** Payments with a Stripe id looked up for one report, at most: each is up to six reads. */
export const PAYMENT_LOOKUPS_MAX = 5;
export const TOO_MANY_PAYMENTS = `at most ${PAYMENT_LOOKUPS_MAX} payments with a stripe_id in one report: report the rest in another`;

export const ALREADY_RECORDED = 'already recorded; do not act again';
export const INTENDED_FIRST = 'report intended first';
export const NOTHING_TO_REPORT_LINE = 'That report says nothing: send results, drafts, taps or events.';
export const RESULTS_MAX = 20;
export const DRAFTS_MAX = 40;
export const OUTCOMES = ['done', 'blocked', 'failed'] as const;
export const NOT_SERVED = 'day: not a served day of this project; call day first';
export const NOT_ISSUED = 'the day did not issue this order';
export const DONE_STAYS = 'this order already has a done result';
export const BATCH_CLOSED = 'the batch of that day is closed: drafts go to the latest served day, before its batch is sent';
export const NO_SELL_ORDER = 'the day issued no order for this kind of message';
export const TAPS_MAX = 10;
export const OLD_BATCH = 'that day is over: its unsent drafts were carried into the next day or dropped; report the tap for the latest day';
export const NO_DRAFT = 'no draft with this key in the batch';
export const KEYS_NEED_BATCH = 'sent and skipped go with the gate batch';
export const ZONE_NEXT_DAY = 'The new time zone starts with the next day.';
export const NO_POST = 'kind is one of first, follow_up, reply';
export const firstMaxLine = `the batch already holds ${FIRST_MAX} first messages`;
export const otherMaxLine = `the batch already holds ${OTHER_MAX} follow-ups and replies`;

/** NUL, or half of a surrogate pair on its own: text Postgres jsonb refuses. */
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** Whether any string or key in a value could not be stored as jsonb. Pure; call it on values no deeper than `tooDeep` allows. */
export function unstorable(value: unknown): boolean {
  if (typeof value === 'string') return UNSTORABLE.test(value);
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(unstorable);
  return Object.entries(value).some(([k, v]) => UNSTORABLE.test(k) || unstorable(v));
}
const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');

/** A row id as a bot may send it: digits, as a string or a number. */
const rowId = z.union([z.string().regex(/^[1-9][0-9]{0,17}$/), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)]).transform(String);
const optional = <T extends z.ZodType>(t: T) => t.nullish().transform((v) => v ?? undefined);
/** An optional key: null, or text that is empty or only spaces, reads as not sent. */
const optionalId = <T extends z.ZodType>(t: T) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), t.nullish()).transform((v) => v ?? undefined);

const keyText = z.string().min(1).max(KEY_MAX).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored');
export const ReportInput = z
  .object({
    project: optionalText,
    day: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date, like 2026-12-16')),
    key: optionalId(keyText),
    usage_pct: z.unknown().optional(),
    results: optional(z.array(z.unknown()).max(RESULTS_MAX)),
    drafts: optional(z.array(z.unknown()).max(DRAFTS_MAX)),
    taps: optional(z.array(z.unknown()).max(TAPS_MAX)),
    events: optional(z.array(z.unknown()).max(EVENTS_MAX)),
  })
  .strict();
export type ReportInput = z.infer<typeof ReportInput>;
const ResultInput = z.object({ order: z.string().min(1).max(60), outcome: z.enum(OUTCOMES), note: optional(z.string().max(4000)) }).strict();
const keyList = optional(z.array(keyText).max(DRAFTS_MAX));
const TapInput = z.object({ gate: z.string().max(64), quote: z.string().max(4000), sent: keyList, skipped: keyList, source: optional(z.enum(SOURCES)) }).strict();
const DraftInput = z.object({ key: keyText, person: z.string().min(1).max(400), channel: z.string().min(1).max(40), kind: optional(z.string().max(40)) }).strict();

export const EventInput = z
  .object({
    type: z.string().regex(EVENT_TYPE, 'a short lower-case name, like founder_yes'),
    idempotency_key: optional(z.string().min(1).max(KEY_MAX).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored')),
    state: optional(z.enum(EVENT_STATES)),
    source: z.enum(SOURCES).nullish().transform((v) => v ?? ('trusted' as const)),
    channel: optional(z.string().min(1).max(40).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored')),
    basis: optional(rowId),
    payload: z.record(z.string(), z.unknown()).nullish().transform((v) => v ?? {}),
  })
  .strict();
export type EventInput = z.infer<typeof EventInput>;

export type EventResult = {
  index: number;
  /** The type as the caller sent it; '' when it could not be read. */
  type: string;
  result: 'stored' | 'duplicate' | 'rejected';
  /** On every event that was not rejected: true when the key was already recorded. */
  duplicate?: boolean;
  event_id?: string;
  reason?: string;
  /** Only when the brain stored an inbound type as `untrusted` though the bot said otherwise. */
  source?: 'untrusted';
  /** `payment_reported` only: the money row as recorded (Stripe's amount, currency and mode for a verified one). */
  money?: MoneyFacts;
  /** `offer_set` only: what the terms page still needs, and its address once it needs nothing. */
  offer?: OfferStatus;
};
/** `report`'s context: the call's, and (tests) how the Stripe reads are made. */
export type ReportContext = BrainContext & { stripe?: ReadOptions };
export type Part = 'results' | 'drafts' | 'taps';
/** One reason, and the places in the part's list it applies to (and for a tap, the keys). */
export type Rejected = { in: Part; at: number[]; reason: string; keys?: string[] };
export type ReportReply = {
  project: { slug: string; stage: Stage };
  /** The served day the results, drafts and taps were for. */
  day?: string;
  already_reported?: true;
  stored?: { results?: number; drafts?: number; taps?: number; sent?: number; skipped?: number };
  duplicates?: number;
  rejected?: Rejected[];
  /** Only when the report carried events. */
  events?: EventResult[];
  needs_yes?: string[];
  streak?: number;
  come_back_at?: string;
  show_to_builder?: string;
};
export type ReportRefusal = BrainRefusal;
/** The reply of a report that carried events. */
export type EventsReply = ReportReply & { events: EventResult[] };

type EventRow = { id: string; type: string; state: EventState };
/**
 * What an event is stored under: the project (its row is locked; a stored stage change or first send replaces it),
 * the report's time, and the lines the reply shows the founder.
 */
export type Scope = {
  tx: postgres.TransactionSql;
  project: Project;
  now: Date;
  lines: string[];
  /** v1.1 J: warning lines for the reply, after the others. */
  warnings: string[];
  /** Where the terms page stands after the report's last stored `offer_set`. */
  offerLine?: string;
  /** v1.1 A: whether the founder is an EarnKit owner account; read once, when an `offer_set` needs it. */
  owner?: boolean;
  /** What Stripe said for each `payment_reported` with an id, by the event's index; looked up before the transaction. */
  payments: ReadonlyMap<number, Verification>;
};

/** What the day parts of one report are stored under. */
type DayScope = { tx: postgres.TransactionSql; project: Project; now: Date; row: DayRow; latest: boolean; stored: NonNullable<ReportReply['stored']>; duplicates: number; rejected: Rejected[] };
function reject(d: DayScope, part: Part, at: number, reason: string, key?: string): void {
  let r = d.rejected.find((x) => x.in === part && x.reason === reason);
  if (!r) d.rejected.push((r = { in: part, at: [], reason }));
  if (!r.at.includes(at)) r.at.push(at);
  if (key !== undefined) (r.keys ??= []).push(key);
}
const count = (d: DayScope, what: keyof DayScope['stored'], n = 1): void => void (d.stored[what] = (d.stored[what] ?? 0) + n);

/** One order's result: a row in brain_runs for the day. A done result is never replaced. */
async function storeResult(d: DayScope, at: number, raw: unknown): Promise<void> {
  const parsed = ResultInput.safeParse(raw);
  if (!parsed.success) return reject(d, 'results', at, inputDetail(parsed.error));
  const { order, outcome } = parsed.data;
  const issued = d.row.orders.find((o) => o.id === order);
  if (!issued) return reject(d, 'results', at, NOT_ISSUED);
  const note = parsed.data.note === undefined ? null : (excerpt({ note: parsed.data.note }).payload.note as string);
  const status = outcome === 'failed' ? 'failed' : 'done';
  const [prior] = await d.tx<{ id: string; status: string; outcome: string | null }[]>`SELECT id, status, outcome FROM brain_runs WHERE project_id = ${d.project.id} AND day = ${d.row.day}::date AND step_id = ${order}`;
  if (prior && prior.status === 'done' && prior.outcome !== 'blocked') {
    if (outcome === 'done') d.duplicates++;
    else reject(d, 'results', at, DONE_STAYS);
    return;
  }
  if (prior) await d.tx`UPDATE brain_runs SET status = ${status}, outcome = ${outcome}, note = ${note}, finished_at = ${d.now} WHERE id = ${prior.id}`;
  else
    await d.tx`
      INSERT INTO brain_runs (project_id, role, step_id, status, outcome, note, day, finished_at, created_at)
      VALUES (${d.project.id}, ${issued.role}, ${order}, ${status}, ${outcome}, ${note}, ${d.row.day}::date, ${d.now}, ${d.now})`;
  count(d, 'results');
}

/** One tap: the founder's yes to a gate. The gate `batch` marks each sent key done and each skipped key failed. */
async function storeTap(d: DayScope, at: number, raw: unknown): Promise<void> {
  const no = (reason: string, key?: string) => reject(d, 'taps', at, reason, key);
  const parsed = TapInput.safeParse(raw);
  if (!parsed.success) return no(inputDetail(parsed.error));
  const { gate, quote, sent = [], skipped = [] } = parsed.data;
  const shape = prepare({ type: 'founder_yes', state: 'done', source: parsed.data.source ?? 'trusted', payload: { gate, quote } });
  if (!shape.ok) return no(shape.reason);
  const batch: { sent?: number; skipped?: number } = {};
  if (gate !== 'batch' && sent.length + skipped.length > 0) return no(KEYS_NEED_BATCH);
  if (gate === 'batch') {
    if (!d.latest) return no(OLD_BATCH);
    const days = [d.row.day, ...(d.row.carried_from === null ? [] : [d.row.carried_from])];
    const keys = [...new Set([...sent, ...skipped])];
    const rows = keys.length === 0 ? [] : await d.tx<{ id: string; key: string; state: EventState; payload: Record<string, unknown> }[]>`
      SELECT id, idempotency_key AS key, state, payload FROM brain_events
      WHERE project_id = ${d.project.id} AND type = 'send' AND idempotency_key IN ${d.tx(keys)} AND payload->>'day' IN ${d.tx(days)}`;
    const drafts = new Map(rows.map((r) => [r.key, r]));
    for (const key of new Set(sent)) {
      const row = drafts.get(key);
      if (!row) no(NO_DRAFT, key);
      else if (row.state === 'done') d.duplicates++;
      else if (row.state === 'failed') no('already recorded as not sent', key);
      else {
        const facts = await sendFacts(d.tx, d.project.id, row.payload, d.now);
        const problem = sendProblem(row.payload, facts);
        if (problem !== null) { no(problem, key); continue; }
        const stamp = { done_at: d.now.toISOString(), ...(row.payload.kind !== 'first' && countsAsFirst(row.payload, facts) ? { counts_as_first: true } : {}) };
        await d.tx`UPDATE brain_events SET state = 'done', payload = payload || ${d.tx.json(stamp as never)} WHERE id = ${row.id}`;
        row.state = 'done';
        batch.sent = (batch.sent ?? 0) + 1;
        if (d.project.first_send_at === null) {
          const review_at = new Date(d.now.getTime() + REVIEW_AFTER_MS);
          await d.tx`UPDATE brain_projects SET first_send_at = ${d.now}, review_at = ${review_at} WHERE id = ${d.project.id} AND first_send_at IS NULL`;
          d.project = { ...d.project, first_send_at: d.now, review_at };
        }
      }
    }
    for (const key of new Set(skipped)) {
      const row = drafts.get(key);
      if (!row) no(NO_DRAFT, key);
      else if (row.state === 'failed') d.duplicates++;
      else if (row.state === 'done') no('already recorded as sent', key);
      else {
        await d.tx`UPDATE brain_events SET state = 'failed', payload = payload || ${d.tx.json({ failed_at: d.now.toISOString(), skipped: true } as never)} WHERE id = ${row.id}`;
        row.state = 'failed';
        batch.skipped = (batch.skipped ?? 0) + 1;
      }
    }
    if (batch.sent) await d.tx`UPDATE brain_days SET batch_sent_at = COALESCE(batch_sent_at, ${d.now}) WHERE id = ${d.row.id}`;
    if (batch.sent) count(d, 'sent', batch.sent);
    if (batch.skipped) count(d, 'skipped', batch.skipped);
  }
  await d.tx`
    INSERT INTO brain_events (project_id, type, state, source, payload, created_at)
    VALUES (${d.project.id}, 'founder_yes', 'done', 'trusted', ${d.tx.json({ gate, quote, day: d.row.day, ...batch } as never)}, ${d.now})`;
  count(d, 'taps');
}

/** One draft: a send in state `intended` that carries the day's date. The day's batch is its drafts. */
async function storeDraft(d: DayScope, at: number, raw: unknown): Promise<void> {
  const no = (reason: string) => reject(d, 'drafts', at, reason);
  const parsed = DraftInput.safeParse(raw);
  if (!parsed.success) return no(inputDetail(parsed.error));
  const { key, person, channel } = parsed.data;
  const kind = parsed.data.kind ?? 'first';
  if (!(SEND_KINDS as readonly string[]).includes(kind)) return no(NO_POST);
  const shape = prepare({ type: 'send', state: 'intended', source: 'trusted', channel, payload: { recipient: person, kind } });
  if (!shape.ok) return no(shape.reason);
  const [prior] = await d.tx<{ type: string }[]>`SELECT type FROM brain_events WHERE project_id = ${d.project.id} AND idempotency_key = ${key}`;
  if (prior) return prior.type === 'send' ? void d.duplicates++ : no(`this key is already used by a ${prior.type} event`);
  if (!d.latest || d.row.batch_sent_at !== null) return no(BATCH_CLOSED);
  if (!d.row.orders.some((o) => (kind === 'first' ? o.id === 'sell-first' : o.lane === 'sell'))) return no(NO_SELL_ORDER);
  const facts = await sendFacts(d.tx, d.project.id, shape.payload, d.now);
  if (!facts.legalReviewed) return no(NO_LEGAL_REVIEW);
  if (facts.mark === 'skip') return no(MARKED_SKIP);
  const days = [d.row.day, ...(d.row.carried_from === null ? [] : [d.row.carried_from])];
  const [held] = await d.tx<{ first: number; other: number }[]>`
    SELECT (count(*) FILTER (WHERE payload->>'kind' = 'first'))::int AS first, (count(*) FILTER (WHERE payload->>'kind' <> 'first'))::int AS other FROM brain_events
    WHERE project_id = ${d.project.id} AND type = 'send' AND payload->>'day' IN ${d.tx(days)} AND state <> 'failed'`;
  if (kind === 'first' ? held.first >= FIRST_MAX : held.other >= OTHER_MAX) return no(kind === 'first' ? firstMaxLine : otherMaxLine);
  await d.tx`
    INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at)
    VALUES (${d.project.id}, 'send', ${key}, 'intended', 'trusted', ${channel}, ${d.tx.json({ ...shape.payload, day: d.row.day } as never)}, ${d.now})`;
  await d.tx`UPDATE brain_days SET drafts = drafts + 1 WHERE id = ${d.row.id}`;
  d.row = { ...d.row, drafts: d.row.drafts + 1 };
  count(d, 'drafts');
}

/** An event as read from the caller, or why it could not be read. `send_dm` becomes `send` on channel `x_dm`. Pure. */
export function readEvent(raw: unknown): { ok: true; event: EventInput } | { ok: false; type: string; reason: string } {
  const sent = raw && typeof raw === 'object' && typeof (raw as { type?: unknown }).type === 'string' ? (raw as { type: string }).type : '';
  const type = EVENT_TYPE.test(sent) ? sent : '';
  const bad = (reason: string) => ({ ok: false as const, type, reason });
  if (tooDeep(raw, PAYLOAD_MAX_DEPTH + 1)) return bad(`nested too deep: at most ${PAYLOAD_MAX_DEPTH} levels in a payload`);
  const parsed = EventInput.safeParse(raw);
  if (!parsed.success) return bad(inputDetail(parsed.error));
  const e = parsed.data;
  if (unstorable(e.payload)) return bad('the payload holds text that cannot be stored');
  if (bytes(e.payload) > PAYLOAD_MAX_BYTES) return bad(`the payload is over ${PAYLOAD_MAX_BYTES} bytes`);
  if (OWN_TYPES.includes(e.type)) return bad(`${e.type} is the brain's own event type`);
  if (e.type === 'send_dm') return { ok: true, event: { ...e, type: 'send', channel: e.channel ?? 'x_dm' } };
  return { ok: true, event: e };
}

/** One event, decided and written. `index` and `sent` (the type as the caller wrote it) go back in the result. */
async function storeEvent(s: Scope, index: number, raw: unknown): Promise<EventResult> {
  const read = readEvent(raw);
  if (!read.ok) return { index, type: read.type, result: 'rejected', reason: read.reason };
  const e = read.event;
  const type = (raw as { type: string }).type;
  const rejected = (reason: string): EventResult => ({ index, type, result: 'rejected', reason });
  const side = isSideEffect(e.type);
  if (side && (e.idempotency_key === undefined || e.state === undefined)) return rejected(`${e.type} needs idempotency_key and state`);
  const state: EventState = side ? e.state! : 'done';
  const source = storedSource(e.type, e.source);
  const forced = source !== e.source ? { source: 'untrusted' as const } : {};
  const guarded: GuardEvent = { type: e.type, state, source, channel: e.channel, basis: e.basis, payload: e.payload };
  // The checks that need no stored fact come first, so an untrusted side effect is refused whatever its key says.
  if (e.type === 'offer_set' && s.owner === undefined) {
    const [b] = await s.tx<{ github_id: string | null }[]>`SELECT github_id::text AS github_id FROM builders WHERE id = ${s.project.builder_id}`;
    s.owner = isOwnerGithubId(b?.github_id);
  }
  const by = { owner: s.owner === true };
  const shape = prepare(guarded, by);
  if (!shape.ok) return rejected(shape.reason);
  // A send is a draft, then the founder's tap: never an event, in any state.
  if (e.type === 'send') return rejected(SEND_NEEDS_BATCH);

  let prior: EventRow | undefined;
  if (e.idempotency_key !== undefined) {
    [prior] = await s.tx<EventRow[]>`
      SELECT id, type, state FROM brain_events WHERE project_id = ${s.project.id} AND idempotency_key = ${e.idempotency_key}`;
    if (prior && prior.type !== e.type) return rejected(`this idempotency_key is already used by a ${prior.type} event`);
  }
  if (state !== 'intended' && side) {
    if (!prior) return rejected(INTENDED_FIRST);
    if (prior.state === state) return { index, type, result: 'duplicate', duplicate: true, event_id: String(prior.id), reason: ALREADY_RECORDED };
    if (prior.state !== 'intended') return rejected(`already recorded as ${prior.state}`);
    // What came with the outcome (a message id, a post URL) is kept, cut like any other reported text.
    const result = Object.keys(e.payload).length > 0 ? { result: excerpt(e.payload).payload } : {};
    const stamp = { [state === 'done' ? 'done_at' : 'failed_at']: s.now.toISOString(), ...result };
    await s.tx`UPDATE brain_events SET state = ${state}, payload = payload || ${s.tx.json(stamp as never)} WHERE id = ${prior.id}`;
    return { index, type, result: 'stored', duplicate: false, event_id: String(prior.id) };
  }
  if (prior) return { index, type, result: 'duplicate', duplicate: true, event_id: String(prior.id), reason: ALREADY_RECORDED };

  const allowed = await guard(s.tx, s.project, guarded, s.now, by);
  if (!allowed.ok) return rejected(allowed.reason);
  let stored: { payload: Record<string, unknown>; money?: MoneyFacts } = { payload: allowed.payload };
  if (e.type === 'payment_reported') {
    const claim = allowed.payload as PaymentClaim;
    const paid = await recordPayment(s.tx, s.project.id, claim, s.payments.get(index), s.now);
    if (paid.result === 'rejected') return rejected(paid.reason);
    if (paid.result === 'duplicate') return { index, type, result: 'duplicate', duplicate: true, reason: ALREADY_RECORDED_PAYMENT, money: paid.money };
    stored = { payload: { ...claim, money_id: paid.money_id, ...paid.money }, money: paid.money };
  }
  const [row] = await s.tx<{ id: string }[]>`
    INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at)
    VALUES (${s.project.id}, ${e.type}, ${e.idempotency_key ?? null}, ${state}, ${source}, ${e.channel ?? null}, ${s.tx.json(stored.payload as never)}, ${s.now})
    RETURNING id`;
  if (e.type === 'stage_change') {
    const stage = allowed.payload.to as Stage;
    const from = s.project.stage;
    await s.tx`UPDATE brain_projects SET stage = ${stage}, stage_entered_at = ${s.now} WHERE id = ${s.project.id}`;
    // v1.1 J: the exits are the founder's yes alone; a move the playbook's numbers do not back says so in one line.
    if ((from === 'validate' && stage === 'build') || (from === 'sell' && stage === 'deliver')) {
      const [paid] = await s.tx<{ c: number }[]>`SELECT count(*)::int AS c FROM brain_money WHERE project_id = ${s.project.id} AND kind = 'payment' AND counts_as_proof`;
      if (stage === 'build' && paid.c === 0) s.warnings.push(NO_PAYMENT_WARNING);
      if (stage === 'deliver' && paid.c < CUSTOMERS_FOR_DELIVER) s.warnings.push(fewPaymentsWarning(paid.c));
    }
    s.project = { ...s.project, stage, stage_entered_at: s.now };
    s.lines.push(`The project is now in ${stage}.`);
  }
  if (e.type === 'settings') {
    // The named columns only, each already checked. A new time zone waits for the next day (day.ts applies it).
    const p = allowed.payload as { brief_time?: string; usage_share_pct?: number; usage_reset_dow?: number; time_zone?: string };
    const set = { brief_time: p.brief_time ?? s.project.brief_time, usage_share_pct: p.usage_share_pct ?? s.project.usage_share_pct, usage_reset_dow: p.usage_reset_dow ?? s.project.usage_reset_dow };
    await s.tx`UPDATE brain_projects SET brief_time = ${set.brief_time}, usage_share_pct = ${set.usage_share_pct}, usage_reset_dow = ${set.usage_reset_dow} WHERE id = ${s.project.id}`;
    s.project = { ...s.project, ...set };
    if (p.time_zone !== undefined && p.time_zone !== s.project.time_zone) s.lines.push(ZONE_NEXT_DAY);
  }
  let offer: OfferStatus | undefined;
  if (e.type === 'offer_set') {
    // Only the fields readOffer returned: its keys are the offer columns, never a Stripe key-name column.
    const { customer, ...fields } = allowed.payload as OfferFields;
    if (customer !== undefined) {
      const first_offer = { ...(s.project.first_offer && typeof s.project.first_offer === 'object' ? s.project.first_offer : {}), customer };
      await s.tx`UPDATE brain_projects SET first_offer = ${s.tx.json(first_offer as never)} WHERE id = ${s.project.id}`;
      s.project = { ...s.project, first_offer };
    }
    // The page's date moves only when something the page shows changed.
    const offer_set_at = changedPageFields(fields, s.project).length > 0 ? s.now : s.project.offer_set_at;
    if (Object.keys(fields).length > 0) await s.tx`UPDATE brain_projects SET ${s.tx(fields as Record<string, unknown>)}, offer_set_at = ${offer_set_at} WHERE id = ${s.project.id}`;
    s.project = { ...s.project, ...fields, offer_set_at };
    offer = offerStatus(s.project);
    // One line however many parts one report carries: the last says where the page stands.
    s.offerLine = offerLine(offer);
  }
  return { index, type, result: 'stored', duplicate: false, event_id: String(row.id), ...forced, ...(stored.money ? { money: stored.money } : {}), ...(offer ? { offer } : {}) };
}

/**
 * B1: looks up in Stripe every `payment_reported` of a report that carries a `stripe_id` and would otherwise be read
 * (trusted, well formed), before any lock is taken. The project is resolved without a lock, only for its id and its
 * two key names and its payment tag. A report already taken under its `key` looks nothing up. At most
 * PAYMENT_LOOKUPS_MAX ids are looked up, and none after the first answer that says Stripe could not be reached.
 * Returns the project the lookups were for and each verdict by event index.
 */
async function lookUpPayments(builderId: number, input: ReportInput, o: ReadOptions | undefined, db: Db): Promise<{ projectId: string | null; byIndex: Map<number, Verification> }> {
  const byIndex = new Map<number, Verification>();
  const ids: [number, string][] = [];
  for (const [index, raw] of (input.events ?? []).entries()) {
    const read = readEvent(raw);
    if (!read.ok || read.event.type !== 'payment_reported') continue;
    const e = read.event;
    const shape = prepare({ type: e.type, state: 'done', source: storedSource(e.type, e.source), channel: e.channel, basis: e.basis, payload: e.payload });
    if (shape.ok && typeof shape.payload.stripe_id === 'string') ids.push([index, shape.payload.stripe_id]);
  }
  if (ids.length === 0) return { projectId: null, byIndex };
  const found = await resolveProject(builderId, input.project, db);
  if (!found.ok) return { projectId: null, byIndex };
  const projectId = found.project.id;
  if (input.key !== undefined) {
    const taken = await db`SELECT 1 FROM brain_events WHERE project_id = ${projectId} AND idempotency_key = ${input.key} LIMIT 1`;
    if (taken.length > 0) return { projectId, byIndex };
  }
  const keys = await keyNames(projectId, db);
  if (!keys) return { projectId: null, byIndex };
  const seen = new Map<string, Verification>();
  // Once Stripe has not answered, nothing more is asked of it for this report: one timeout, not one per id.
  let down = false;
  for (const [index, id] of ids) {
    if (!seen.has(id)) {
      const verdict: Verification = down ? { ok: false, reason: STRIPE_UNREACHABLE, unavailable: true } : seen.size < PAYMENT_LOOKUPS_MAX ? await verifyPayment(id, keys, found.project.payment_tag, o) : { ok: false, reason: TOO_MANY_PAYMENTS };
      if (!verdict.ok && verdict.unavailable) down = true;
      seen.set(id, verdict);
    }
    byIndex.set(index, seen.get(id)!);
  }
  return { projectId, byIndex };
}

type ReportEventRow = { id: string; type: string; payload: { reply?: ReportReply } };

/** One report. `args` is the tool's input as the caller sent it. */
export async function report(ctx: ReportContext, args: unknown, db: Db = sql()): Promise<ReportReply | ReportRefusal> {
  const builderId = ctx.builderId;
  if (builderId === null) return signInRefusal(ctx, 'report');
  const parsed = ReportInput.safeParse(args);
  if (!parsed.success) return badInput(inputDetail(parsed.error));
  const input = parsed.data;
  const sent = input.usage_pct;
  const usage = sent === undefined || sent === null ? null : readUsage(sent);
  if (sent !== undefined && sent !== null && usage === null) return badInput('usage_pct: a number from 0 to 100, like 41', USAGE_LINE);
  const size = (list?: unknown[]): number => (list ?? []).length;
  const dayParts = size(input.results) + size(input.drafts) + size(input.taps) > 0;
  if (!dayParts && usage === null && size(input.events) === 0) return badInput('a report carries results, drafts, taps or events', NOTHING_TO_REPORT_LINE);
  // The Stripe reads, before the transaction: a slow answer never holds a row lock.
  const looked = await lookUpPayments(builderId, input, ctx.stripe, db);
  const result = await inTx(db, async (tx): Promise<ReportReply | ReportRefusal | 'sign_in'> => {
    const locked = await lockedProject(tx, builderId, 'report', (t) => resolveProject(builderId, input.project, t));
    if (locked === 'sign_in' || 'refused' in locked) return locked;
    const project = locked.project;
    // A report already taken under this key: its stored reply, and nothing is written.
    const [taken] = input.key === undefined ? [] : await tx<ReportEventRow[]>`SELECT id, type, payload FROM brain_events WHERE project_id = ${project.id} AND idempotency_key = ${input.key}`;
    if (taken && (taken.type !== 'report' || !taken.payload.reply)) return badInput('key: already used as the key of a draft or an event');
    if (taken) return { ...taken.payload.reply!, already_reported: true };
    // The day the report is for: the one named, else the latest served.
    const [newest] = await tx<DayRow[]>`SELECT ${DAY_COLUMNS(tx)} FROM brain_days WHERE project_id = ${project.id} ORDER BY day DESC LIMIT 1`;
    const [row] = input.day === undefined || input.day === newest?.day ? [newest] : await tx<DayRow[]>`SELECT ${DAY_COLUMNS(tx)} FROM brain_days WHERE project_id = ${project.id} AND day = ${input.day}::date`;
    if (!row && (dayParts || usage !== null || input.day !== undefined)) return badInput(NOT_SERVED);
    let ownId: string | null = null;
    if (input.key !== undefined) {
      const [own] = await tx<{ id: string }[]>`
        INSERT INTO brain_events (project_id, type, idempotency_key, state, source, payload, created_at)
        VALUES (${project.id}, 'report', ${input.key}, 'done', 'trusted', '{}'::jsonb, ${ctx.now})
        RETURNING id`;
      ownId = own.id;
    }
    // Lookups made for another project than the one now locked (a project made or killed in between) are not used.
    const payments = looked.projectId !== null && String(looked.projectId) === String(project.id) ? looked.byIndex : new Map<number, Verification>();
    const scope: Scope = { tx, project, now: ctx.now, lines: [], warnings: [], payments };
    const d: DayScope | null = row ? { tx, project, now: ctx.now, row, latest: row.day === newest.day, stored: {}, duplicates: 0, rejected: [] } : null;
    if (d && usage !== null) await tx`UPDATE brain_days SET usage_end = ${usage} WHERE id = ${d.row.id}`;
    for (const [at, raw] of (d ? (input.taps ?? []) : []).entries()) await storeTap(d!, at, raw);
    for (const [at, raw] of (d ? (input.results ?? []) : []).entries()) await storeResult(d!, at, raw);
    if (d) scope.project = d.project;
    const events: EventResult[] = [];
    for (const [index, raw] of (input.events ?? []).entries()) events.push(await storeEvent(scope, index, raw));
    if (d) d.project = scope.project;
    for (const [at, raw] of (d ? (input.drafts ?? []) : []).entries()) await storeDraft(d!, at, raw);
    const lines = [...scope.lines, ...(scope.offerLine === undefined ? [] : [scope.offerLine]), ...scope.warnings];
    const reply: ReportReply = { project: { slug: scope.project.slug, stage: scope.project.stage } };
    if (d && dayParts) {
      const [now_] = await tx<DayRow[]>`SELECT ${DAY_COLUMNS(tx)} FROM brain_days WHERE id = ${d.row.id}`;
      const owed = now_.drafts > 0 && now_.batch_sent_at === null;
      const done = await tx<{ step_id: string }[]>`SELECT step_id FROM brain_runs WHERE project_id = ${project.id} AND day = ${now_.day}::date AND status IN ('done', 'failed')`;
      const over = d.latest && !owed && now_.orders.every((o) => done.some((r) => r.step_id === o.id));
      const streak = await streakOf(tx, project.id);
      const { zone, briefTime } = clockOf(project);
      Object.assign(reply, {
        day: now_.day,
        ...(Object.keys(d.stored).length > 0 ? { stored: d.stored } : {}),
        ...(d.duplicates > 0 ? { duplicates: d.duplicates } : {}),
        ...(d.rejected.length > 0 ? { rejected: d.rejected } : {}),
        ...(d.latest && owed ? { needs_yes: ['batch'] } : {}),
        ...(streak === undefined ? {} : { streak }),
        ...(over ? { come_back_at: comeBackAt(now_.day, zone, briefTime) } : {}),
      });
    }
    if (events.length > 0 || !dayParts) reply.events = events;
    if (lines.length > 0) reply.show_to_builder = lines.join(' ');
    if (ownId !== null) await tx`UPDATE brain_events SET payload = ${tx.json({ reply } as never)} WHERE id = ${ownId}`;
    return reply;
  });
  return result === 'sign_in' ? signInRefusal(ctx, 'report') : result;
}

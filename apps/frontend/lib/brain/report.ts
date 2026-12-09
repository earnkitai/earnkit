/**
 * Brain v2.0: `report`, as task 2 leaves it: the events of a report, and nothing of v1's runs. Chief reports what
 * happened; the brain records each event and answers one result per event, in order: `stored`, `duplicate` or
 * `rejected` with a reason. Task 12 adds the order results, the drafts and the usage figure; task 13 the taps.
 *
 * Everything is decided in one transaction under the locks every brain write takes (the founder's row, then the
 * project's), so two reports for one project run one after the other and a key is never written twice.
 *
 * `report_key` (optional, 1 to 200 characters) names the report itself. It is kept as the idempotency key of a
 * `report` event with the reply. A second report with the same key for the project gets that stored reply with
 * `already_reported: true` and nothing at all is written.
 *
 * Events (at most 50, each payload at most 8,000 bytes):
 * - A side effect (`send`, `post`, `refund_request`, `deploy`; `send_dm` reads as `send` on channel `x_dm`) must
 *   carry `idempotency_key` and `state`. `intended` with a new key is stored. `intended` with a key the project
 *   already has for that type is `duplicate: true` and nothing is written. `done` or `failed` moves the `intended`
 *   row to that state, adds `done_at` or `failed_at` to its payload and keeps the payload it came with under
 *   `result`, each text cut to 500 characters; with no `intended` row it is rejected. A key used with another type
 *   is rejected.
 * - Any other event is stored with state `done`. With a key, a second one with the same key is a duplicate.
 * - `report` is the brain's own event type and is rejected.
 * - `payment_reported` with a `stripe_id` is looked up in Stripe before the transaction starts (money.ts), so no
 *   lock is held across the network. Only a payment tagged for the project in Stripe is verified. At most 5 such
 *   lookups in one report, and none after the first answer that says Stripe could not be reached.
 * - Before a new event is stored it must pass the rules in guards.ts. A stored `stage_change` moves the project to
 *   its new stage at the report's time; the first `send` that reaches `done` sets `first_send_at` and `review_at`.
 * - A stored `offer_set` writes its fields to the project row; its result carries `offer`.
 * One rejected event undoes nothing else.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { inTx, sql, type Db } from '../v5/db';
import { tooDeep } from '../v5/secrets';
import { inputDetail, refuse, type Refused } from '../v5/tool-input';
import { badInput, lockedProject, optionalText, signInRefusal, type BrainContext, type BrainRefusal } from './access';
import { CUSTOMERS_FOR_DELIVER, EVENT_STATES, NO_PAYMENT_WARNING, REVIEW_AFTER_MS, fewPaymentsWarning, SIDE_EFFECT_TYPES, SOURCES, excerpt, guard, isSideEffect, prepare, storedSource, type EventState, type GuardEvent, type Source } from './guards';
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
export const NOTHING_TO_REPORT_LINE = 'That report says nothing: send events.';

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

export const ReportInput = z
  .object({
    project: optionalText,
    events: optional(z.array(z.unknown()).max(EVENTS_MAX)),
    report_key: optionalId(z.string().min(1).max(KEY_MAX).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored')),
  })
  .strict();
export type ReportInput = z.infer<typeof ReportInput>;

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
export type ReportReply = {
  project: { slug: string; stage: Stage };
  already_reported?: true;
  events: EventResult[];
  show_to_builder?: string;
};
export type ReportRefusal = BrainRefusal;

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
    if (e.type === 'send' && state === 'done' && s.project.first_send_at === null) {
      const review_at = new Date(s.now.getTime() + REVIEW_AFTER_MS);
      await s.tx`UPDATE brain_projects SET first_send_at = ${s.now}, review_at = ${review_at} WHERE id = ${s.project.id} AND first_send_at IS NULL`;
      s.project = { ...s.project, first_send_at: s.now, review_at };
    }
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
  let offer: OfferStatus | undefined;
  if (e.type === 'offer_set') {
    // Only the fields readOffer returned: its keys are the offer columns, never a Stripe key-name column.
    const fields = allowed.payload as OfferFields;
    // The page's date moves only when something the page shows changed.
    const offer_set_at = changedPageFields(fields, s.project).length > 0 ? s.now : s.project.offer_set_at;
    await s.tx`UPDATE brain_projects SET ${s.tx(fields as Record<string, unknown>)}, offer_set_at = ${offer_set_at} WHERE id = ${s.project.id}`;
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
 * two key names and its payment tag. A report already taken under its `report_key` looks nothing up. At most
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
  if (input.report_key !== undefined) {
    const taken = await db`SELECT 1 FROM brain_events WHERE project_id = ${projectId} AND idempotency_key = ${input.report_key} LIMIT 1`;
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
  if ((input.events ?? []).length === 0) return badInput('events: a report carries at least one event', NOTHING_TO_REPORT_LINE);
  // The Stripe reads, before the transaction: a slow answer never holds a row lock.
  const looked = await lookUpPayments(builderId, input, ctx.stripe, db);
  const result = await inTx(db, async (tx): Promise<ReportReply | ReportRefusal | 'sign_in'> => {
    const locked = await lockedProject(tx, builderId, 'report', (t) => resolveProject(builderId, input.project, t));
    if (locked === 'sign_in' || 'refused' in locked) return locked;
    const project = locked.project;
    // A report already taken under this key: its stored reply, and nothing is written.
    let ownId: string | null = null;
    if (input.report_key !== undefined) {
      const [taken] = await tx<ReportEventRow[]>`SELECT id, type, payload FROM brain_events WHERE project_id = ${project.id} AND idempotency_key = ${input.report_key}`;
      if (taken && (taken.type !== 'report' || !taken.payload.reply)) return badInput('report_key: already used as the idempotency_key of an event');
      if (taken) return { ...taken.payload.reply!, already_reported: true };
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO brain_events (project_id, type, idempotency_key, state, source, payload, created_at)
        VALUES (${project.id}, 'report', ${input.report_key}, 'done', 'trusted', '{}'::jsonb, ${ctx.now})
        RETURNING id`;
      ownId = row.id;
    }
    // Lookups made for another project than the one now locked (a project made or killed in between) are not used.
    const payments = looked.projectId !== null && String(looked.projectId) === String(project.id) ? looked.byIndex : new Map<number, Verification>();
    const scope: Scope = { tx, project, now: ctx.now, lines: [], warnings: [], payments };
    const events: EventResult[] = [];
    for (const [index, raw] of (input.events ?? []).entries()) events.push(await storeEvent(scope, index, raw));
    const lines = [...scope.lines, ...(scope.offerLine === undefined ? [] : [scope.offerLine]), ...scope.warnings];
    const reply: ReportReply = {
      project: { slug: scope.project.slug, stage: scope.project.stage },
      events,
      ...(lines.length > 0 ? { show_to_builder: lines.join(' ') } : {}),
    };
    if (ownId !== null) await tx`UPDATE brain_events SET payload = ${tx.json({ reply } as never)} WHERE id = ${ownId}`;
    return reply;
  });
  return result === 'sign_in' ? signInRefusal(ctx, 'report') : result;
}

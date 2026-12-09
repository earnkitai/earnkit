/**
 * Brain v1 A5 and A6: `report`. A role says how its run went and what happened in it. The brain closes the run and records
 * each event, and answers one result per event, in order: `stored`, `duplicate` or `rejected` with a reason.
 *
 * Everything is decided in one transaction under the same locks `checkin` takes (the founder's row, then the
 * project's), so two reports for one project run one after the other and a key is never written twice.
 *
 * The run (A5 fix round: a report closes a run only when it names one):
 * - `run_id` given: it must be a run of this project and role (and of `step_id`, when that is sent too). Any other
 *   run (another project's, another role's, unknown) is refused with `no_run`.
 * - `step_id` alone: the role's newest `running` run of that step opened in this stage entry; with none open, its
 *   newest closed one; with neither, `no_run`.
 * - neither: the report is outside a step. It opens no run and closes none; its events are stored with no run, and
 *   its outcome, note and cost are kept in the `report` event. `run_id` in the reply is null.
 * - a run still `running` is closed: status `done` for outcome `done`, `failed` for `failed` and for `blocked`;
 *   `outcome`, `finished_at`, `cost` and `next_due` are stored. A `report` event keeps the role, the outcome and the
 *   note. Any other `running` run of the same project, role and step is closed with it (status `failed`, outcome
 *   `superseded`), so a late report never leaves a second run holding a finished step.
 * - a run already closed stays as it is: the events are read as always (a keyed event is recorded once, so a
 *   repeat is a duplicate and `done` after `intended` still lands), and the reply carries `already_reported: true`,
 *   the stored outcome and `next_due`, and the true result of each event.
 * - `report_key` (optional, 1 to 200 characters) names the report itself. It is kept as the idempotency key of the
 *   `report` event with the reply. A second report with the same key for the project gets that stored reply with
 *   `already_reported: true` and nothing at all is written, events without a key of their own included.
 * - `next_due`, decided after the events (so in the stage the project is in then): now, with `more_now: true` and
 *   the line "More is waiting. Check in again now." in `agent_note`, when a checkin for this role would be served
 *   another step at once (not the same step again after a `failed` report); else by the role's cadence
 *   (checkin's `roleCadence`).
 * - `cost.grok_pct_before` and `cost.grok_pct_after`, when sent, are numbers from 0 to 100.
 *
 * Events (at most 50, each payload at most 8,000 bytes):
 * - A side effect (`send`, `post`, `refund_request`, `deploy`; `send_dm` reads as `send` on channel `x_dm`) must
 *   carry `idempotency_key` and `state`. `intended` with a new key is stored. `intended` with a key the project
 *   already has for that type is `duplicate: true` and nothing is written: the bot must not act again. `done` or
 *   `failed` moves the `intended` row to that state, adds `done_at` or `failed_at` to its payload and keeps the
 *   payload it came with (a message id, a post URL) under `result`, each text cut to 500 characters; with no
 *   `intended` row it is rejected. A key used with another type is rejected.
 * - Any other event is stored with state `done`. With a key, a second one with the same key is a duplicate.
 * - `checkin` and `report` are the brain's own event types and are rejected.
 * - B1: `payment_reported` with a `stripe_id` is looked up in Stripe before the transaction starts (money.ts), so no
 *   lock is held across the network; the money row and the event are written under the lock, and the result carries
 *   `money` (status, amount, currency, livemode, counts_as_proof). Only a payment tagged for the project in Stripe
 *   (metadata `earnkit_project` = its slug) is verified. At most 10 such lookups in one report.
 * - A6: before a new event is stored it must pass the rules in guards.ts (approvals never untrusted, the excerpt
 *   cap, the basis rule, gates, the send guard). A stored `stage_change` moves the project to its new stage at the
 *   report's time and closes every `running` run of the stage it left (status `failed`, outcome `superseded`); the
 *   first `send` that reaches `done` sets `first_send_at` and `review_at` (30 days on).
 * - C1: a stored `offer_set` writes its fields to the project row and sets `offer_set_at`; fields it does not name
 *   keep their value, so an offer is reported in parts. Its result carries `offer`: the fields the terms page still
 *   needs (`missing`) and, once it needs none, `terms_url`. The stored payload is the fields that were set.
 * One rejected event undoes nothing else.
 *
 * The reply: `{ project: { slug, stage }, role, run_id, outcome, next_due, events }`, plus `next_due_reason` when
 * there is no next run, `more_now` and `agent_note` when more waits, `already_reported: true` on a repeat and
 * `show_to_builder` after a stage change or an `offer_set`. A refusal is shaped like checkin's, with one more reason, `no_run`.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { inTx, sql, type Db } from '../v5/db';
import { tooDeep } from '../v5/secrets';
import { inputDetail, refuse, type Refused } from '../v5/tool-input';
import { SUPERSEDED, badInput, lockedProject, moreWaits, nextDue, optionalText, signInRefusal, type CheckinContext, type CheckinReason, type CheckinRefusal, type NextDue } from './checkin';
import { EVENT_STATES, REVIEW_AFTER_MS, SIDE_EFFECT_TYPES, SOURCES, excerpt, guard, isSideEffect, prepare, storedSource, type EventState, type GuardEvent, type Source } from './guards';
import { ALREADY_RECORDED_PAYMENT, keyNames, recordPayment, verifyPayment, type MoneyFacts, type PaymentClaim, type Verification } from './money';
import { offerLine, offerStatus, type OfferFields, type OfferStatus } from './offer';
import { ROLES, type Role, type Stage } from './playbook';
import type { ReadOptions } from './stripe-read';
import { resolveProject, type Project } from './projects';

export const OUTCOMES = ['done', 'blocked', 'failed'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export { EVENT_STATES, SIDE_EFFECT_TYPES, SOURCES, isSideEffect, type EventState, type Source };
/** Event types only the brain writes. */
export const OWN_TYPES: readonly string[] = ['checkin', 'report'];
export const EVENT_TYPE = /^[a-z][a-z0-9_]{1,39}$/;
export const EVENTS_MAX = 50;
export const PAYLOAD_MAX_BYTES = 8_000;
export const PAYLOAD_MAX_DEPTH = 8;
export const COST_MAX_BYTES = 2_000;
export const COST_STRING_MAX = 200;
export const NOTE_MAX = 1_000;
export const KEY_MAX = 200;
/** Payments with a Stripe id looked up for one report, at most: each is up to six reads. */
export const PAYMENT_LOOKUPS_MAX = 10;
export const TOO_MANY_PAYMENTS = `at most ${PAYMENT_LOOKUPS_MAX} payments with a stripe_id in one report: report the rest in another`;

export const ALREADY_RECORDED = 'already recorded; do not act again';
export const INTENDED_FIRST = 'report intended first';
export const NO_RUN_LINE = 'I could not find that run.';
export const PERCENT_LINE = 'Send the usage percent as a number from 0 to 100.';
/** The cost fields that hold a percent of the weekly pool. */
export const PERCENT_FIELDS = ['grok_pct_before', 'grok_pct_after'] as const;
const NO_RUN_NOTE = 'Nothing was written. Call checkin for this role and report with the run_id it returns. A report with no run_id and no step_id is outside a step: it closes no run.';
/** A step id as checkin gives it: a playbook step id, or the literal `routine`. NUL and every other odd character are outside it. */
export const STEP_ID = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;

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

const text = optionalText;
/** A row id as a bot may send it: digits, as a string or a number. */
const rowId = z.union([z.string().regex(/^[1-9][0-9]{0,17}$/), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)]).transform(String);
const optional = <T extends z.ZodType>(t: T) => t.nullish().transform((v) => v ?? undefined);

/** What a run cost, as the bot read it: one flat object of plain numbers and short strings. */
export const CostInput = z
  .record(z.string().min(1).max(64), z.union([z.number(), z.string().max(COST_STRING_MAX)]))
  .refine((c) => !unstorable(c), 'holds text that cannot be stored')
  .refine((c) => bytes(c) <= COST_MAX_BYTES, `at most ${COST_MAX_BYTES} bytes`);

export const ReportInput = z
  .object({
    role: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.enum(ROLES)),
    project: text,
    run_id: optional(rowId),
    step_id: optional(z.string().regex(STEP_ID, 'a step id as checkin returned it')),
    outcome: z.enum(OUTCOMES),
    note: optional(z.string().max(NOTE_MAX).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored')),
    events: optional(z.array(z.unknown()).max(EVENTS_MAX)),
    cost: optional(CostInput),
    report_key: optional(z.string().min(1).max(KEY_MAX).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored')),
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
/** `report`'s context: checkin's, and (tests) how the Stripe reads are made. */
export type ReportContext = CheckinContext & { stripe?: ReadOptions };
export type ReportReply = {
  project: { slug: string; stage: Stage };
  role: Role;
  /** Null for a report outside a step. */
  run_id: string | null;
  outcome: string;
  next_due: string | null;
  next_due_reason?: string;
  more_now?: true;
  agent_note?: string;
  already_reported?: true;
  events: EventResult[];
  show_to_builder?: string;
};
export type ReportReason = CheckinReason | 'no_run';
export type ReportRefusal = Refused & { reason: ReportReason; show_to_builder: string; agent_note: string; sign_in?: string; slugs?: string[] };

const noRun = (): ReportRefusal => refuse({ reason: 'no_run' as const, show_to_builder: NO_RUN_LINE, agent_note: NO_RUN_NOTE });

type RunRow = { id: string; role: string; step_id: string | null; status: string; outcome: string | null; next_due: Date | null; finished_at: Date | null };
type EventRow = { id: string; type: string; state: EventState };
/**
 * What an event is stored under: the project (its row is locked; a stored stage change or first send replaces it),
 * the report's run (null outside a step), the report's time, and the lines the reply shows the founder.
 */
export type Scope = {
  tx: postgres.TransactionSql;
  project: Project;
  runId: string | null;
  now: Date;
  lines: string[];
  /** Where the terms page stands after the report's last stored `offer_set`. */
  offerLine?: string;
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
  const shape = prepare(guarded);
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

  const allowed = await guard(s.tx, s.project, guarded, s.now);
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
    INSERT INTO brain_events (project_id, run_id, type, idempotency_key, state, source, channel, payload, created_at)
    VALUES (${s.project.id}, ${s.runId}, ${e.type}, ${e.idempotency_key ?? null}, ${state}, ${source}, ${e.channel ?? null}, ${s.tx.json(stored.payload as never)}, ${s.now})
    RETURNING id`;
  if (e.type === 'stage_change') {
    const stage = allowed.payload.to as Stage;
    await s.tx`UPDATE brain_projects SET stage = ${stage}, stage_entered_at = ${s.now} WHERE id = ${s.project.id}`;
    // The steps of the stage it left are no longer anyone's to finish.
    await s.tx`UPDATE brain_runs SET status = 'failed', outcome = ${SUPERSEDED}, finished_at = ${s.now} WHERE project_id = ${s.project.id} AND status = 'running'`;
    s.project = { ...s.project, stage, stage_entered_at: s.now };
    s.lines.push(`The project is now in ${stage}.`);
  }
  let offer: OfferStatus | undefined;
  if (e.type === 'offer_set') {
    // Only the fields readOffer returned: its keys are the offer columns, never a Stripe key-name column.
    const fields = allowed.payload as OfferFields;
    await s.tx`UPDATE brain_projects SET ${s.tx(fields as Record<string, unknown>)}, offer_set_at = ${s.now} WHERE id = ${s.project.id}`;
    s.project = { ...s.project, ...fields, offer_set_at: s.now };
    offer = offerStatus(s.project);
    // One line however many parts one report carries: the last says where the page stands.
    s.offerLine = offerLine(offer);
  }
  return { index, type, result: 'stored', duplicate: false, event_id: String(row.id), ...forced, ...(stored.money ? { money: stored.money } : {}), ...(offer ? { offer } : {}) };
}

/**
 * B1: looks up in Stripe every `payment_reported` of a report that carries a `stripe_id` and would otherwise be read
 * (trusted, well formed), before any lock is taken. The project is resolved without a lock, only for its id and its
 * two key names. A report already taken under its `report_key` looks nothing up. Returns the project the lookups
 * were for and each verdict by event index.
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
  for (const [index, id] of ids) {
    if (!seen.has(id)) seen.set(id, seen.size < PAYMENT_LOOKUPS_MAX ? await verifyPayment(id, keys, found.project.slug, o) : { ok: false, reason: TOO_MANY_PAYMENTS });
    byIndex.set(index, seen.get(id)!);
  }
  return { projectId, byIndex };
}

/**
 * The run a report names: a refusal, a run already closed, an open run, or none (a report outside a step names
 * neither `run_id` nor `step_id`).
 */
async function findRun(
  tx: postgres.TransactionSql,
  project: Project,
  role: Role,
  input: Pick<ReportInput, 'run_id' | 'step_id'>,
): Promise<{ kind: 'open' | 'closed'; run: RunRow } | { kind: 'none' } | ReportRefusal> {
  const columns = tx`id, role, step_id, status, outcome, next_due, finished_at`;
  if (input.run_id !== undefined) {
    const [run] = await tx<RunRow[]>`SELECT ${columns} FROM brain_runs WHERE id = ${input.run_id} AND project_id = ${project.id} AND role = ${role}`;
    if (!run || (input.step_id !== undefined && run.step_id !== input.step_id)) return noRun();
    // B3: a run marked overdue was opened and never reported: a late report still closes it. A marker has no step.
    if (run.status === 'running' || (run.status === 'overdue' && run.step_id !== null)) return { kind: 'open', run };
    return run.finished_at === null ? noRun() : { kind: 'closed', run };
  }
  if (input.step_id === undefined) return { kind: 'none' };
  const ofStep = (status: postgres.PendingQuery<postgres.Row[]>) => tx<RunRow[]>`
    SELECT ${columns} FROM brain_runs
    WHERE project_id = ${project.id} AND role = ${role} AND step_id = ${input.step_id!} AND created_at >= ${project.stage_entered_at} AND ${status}
    ORDER BY created_at DESC, id DESC LIMIT 1`;
  const [running] = await ofStep(tx`status = 'running'`);
  if (running) return { kind: 'open', run: running };
  const [late] = await ofStep(tx`status = 'overdue' AND finished_at IS NULL`);
  if (late) return { kind: 'open', run: late };
  const [closed] = await ofStep(tx`finished_at IS NOT NULL`);
  return closed ? { kind: 'closed', run: closed } : noRun();
}

type ReportEventRow = { id: string; type: string; payload: { reply?: ReportReply } };

/** One role's report. `args` is the tool's input as the caller sent it. */
export async function report(ctx: ReportContext, args: unknown, db: Db = sql()): Promise<ReportReply | ReportRefusal | CheckinRefusal> {
  const builderId = ctx.builderId;
  if (builderId === null) return signInRefusal(ctx, 'report');
  const parsed = ReportInput.safeParse(args);
  if (!parsed.success) return badInput(inputDetail(parsed.error));
  const input = parsed.data;
  for (const field of PERCENT_FIELDS) {
    const pct = input.cost?.[field];
    if (pct !== undefined && !(typeof pct === 'number' && pct >= 0 && pct <= 100)) return badInput(`cost.${field}: a number from 0 to 100, like 80`, PERCENT_LINE);
  }
  const { role, outcome } = input;
  // The Stripe reads, before the transaction: a slow answer never holds a row lock.
  const looked = await lookUpPayments(builderId, input, ctx.stripe, db);
  const result = await inTx(db, async (tx): Promise<ReportReply | ReportRefusal | CheckinRefusal | 'sign_in'> => {
    const locked = await lockedProject(tx, builderId, 'report', (t) => resolveProject(builderId, input.project, t));
    if (locked === 'sign_in' || 'refused' in locked) return locked;
    const project = locked.project;
    // A report already taken under this key: its stored reply, and nothing is written.
    if (input.report_key !== undefined) {
      const [taken] = await tx<ReportEventRow[]>`SELECT id, type, payload FROM brain_events WHERE project_id = ${project.id} AND idempotency_key = ${input.report_key}`;
      if (taken && (taken.type !== 'report' || !taken.payload.reply)) return badInput('report_key: already used as the idempotency_key of an event');
      if (taken) return { ...taken.payload.reply!, already_reported: true };
    }
    const found = await findRun(tx, project, role, input);
    if ('refused' in found) return found;
    const run = found.kind === 'none' ? null : found.run;
    const open = found.kind === 'open';
    if (run && open) {
      await tx`
        UPDATE brain_runs SET status = ${outcome === 'done' ? 'done' : 'failed'}, outcome = ${outcome}, finished_at = ${ctx.now},
          cost = ${input.cost === undefined ? null : tx.json(input.cost as never)}
        WHERE id = ${run.id}`;
      // A second run opened for the same step after the hold ran out: closed with this one, as neither done nor blocked.
      if (run.step_id !== null)
        await tx`
          UPDATE brain_runs SET status = 'failed', outcome = ${SUPERSEDED}, finished_at = ${ctx.now}
          WHERE project_id = ${project.id} AND role = ${role} AND step_id = ${run.step_id} AND status IN ('running', 'overdue') AND finished_at IS NULL AND id <> ${run.id}`;
    }
    // The report's own event: for a run it closes, for a report outside a step, and whenever it carries a key. A
    // keyless repeat against a closed run adds none, so it changes nothing about the run.
    const own = { role, step_id: run?.step_id ?? null, outcome, ...(input.note === undefined ? {} : { note: input.note }), ...(run && !open ? { run_already_closed: true } : {}), ...(!run && input.cost !== undefined ? { cost: input.cost } : {}) };
    let ownId: string | null = null;
    if (!run || open || input.report_key !== undefined) {
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO brain_events (project_id, run_id, type, idempotency_key, state, source, payload, created_at)
        VALUES (${project.id}, ${run?.id ?? null}, 'report', ${input.report_key ?? null}, 'done', 'trusted', ${tx.json(own as never)}, ${ctx.now})
        RETURNING id`;
      ownId = row.id;
    }
    // Lookups made for another project than the one now locked (a project made or killed in between) are not used.
    const payments = looked.projectId !== null && String(looked.projectId) === String(project.id) ? looked.byIndex : new Map<number, Verification>();
    const scope: Scope = { tx, project, runId: run ? String(run.id) : null, now: ctx.now, lines: [], payments };
    const events: EventResult[] = [];
    for (const [index, raw] of (input.events ?? []).entries()) events.push(await storeEvent(scope, index, raw));
    let due: NextDue;
    if (run && !open) due = { next_due: run.next_due ? run.next_due.toISOString() : null };
    else {
      const more = await moreWaits(tx, scope.project, role, ctx.now, run && outcome === 'failed' ? run.step_id : null);
      due = nextDue(scope.project.stage, role, ctx.now, more);
      if (run) await tx`UPDATE brain_runs SET next_due = ${due.next_due} WHERE id = ${run.id}`;
    }
    const lines = scope.offerLine === undefined ? scope.lines : [...scope.lines, scope.offerLine];
    const reply: ReportReply = {
      project: { slug: scope.project.slug, stage: scope.project.stage },
      role,
      run_id: run ? String(run.id) : null,
      outcome: run && !open ? (run.outcome ?? '') : outcome,
      ...due,
      ...(run && !open ? { already_reported: true as const } : {}),
      events,
      ...(lines.length > 0 ? { show_to_builder: lines.join(' ') } : {}),
    };
    if (input.report_key !== undefined && ownId !== null) await tx`UPDATE brain_events SET payload = payload || ${tx.json({ reply } as never)} WHERE id = ${ownId}`;
    return reply;
  });
  return result === 'sign_in' ? signInRefusal(ctx, 'report') : result;
}

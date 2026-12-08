/**
 * Brain v1 A5 and A6: `report`. A role says how its run went and what happened in it. The brain closes the run and records
 * each event, and answers one result per event, in order: `stored`, `duplicate` or `rejected` with a reason.
 *
 * Everything is decided in one transaction under the same locks `checkin` takes (the founder's row, then the
 * project's), so two reports for one project run one after the other and a key is never written twice.
 *
 * The run:
 * - `run_id` given: it must be a run of this project and role. Still `running`: it is closed. Already closed: the
 *   stored result comes back with `already_reported: true` and nothing is written, so a retry is harmless. Any other
 *   run (another project's, another role's, unknown) is refused with `no_run`.
 * - no `run_id`: the role's newest `running` run opened in this stage entry (the one with `step_id`, when the caller
 *   names one; no such open run is `no_run`). With neither, a new run with no step is made for this report, so an
 *   approval or a one-off event can be reported outside a step.
 * - closing: status `done` for outcome `done`, `failed` for `failed` and for `blocked`; `outcome`, `finished_at`,
 *   `cost` and `next_due` are stored. A `report` event keeps the role, the outcome and the note. Any other `running`
 *   run of the same project, role and step is closed with it (status `failed`, outcome `superseded`), so a late
 *   report never leaves a second run holding a finished step.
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
 *   `failed` moves the `intended` row to that state and adds `done_at` or `failed_at` to its payload; with no
 *   `intended` row it is rejected. A key used with another type is rejected.
 * - Any other event is stored with state `done`. With a key, a second one with the same key is a duplicate.
 * - `checkin` and `report` are the brain's own event types and are rejected.
 * - A6: before a new event is stored it must pass the rules in guards.ts (approvals never untrusted, the excerpt
 *   cap, the basis rule, gates, the send guard). A stored `stage_change` moves the project to its new stage at the
 *   report's time; the first `send` that reaches `done` sets `first_send_at` and `review_at` (30 days on).
 * One rejected event undoes nothing else.
 *
 * The reply: `{ project: { slug, stage }, role, run_id, outcome, next_due, events }`, plus `next_due_reason` when
 * there is no next run, `more_now` and `agent_note` when more waits, `already_reported: true` on a repeat and `show_to_builder` after a stage change. A refusal is shaped like checkin's, with one more
 * reason, `no_run`.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { inTx, sql, type Db } from '../v5/db';
import { tooDeep } from '../v5/secrets';
import { inputDetail, refuse, type Refused } from '../v5/tool-input';
import { SUPERSEDED, badInput, lockedProject, moreWaits, nextDue, optionalText, signInRefusal, type CheckinContext, type CheckinReason, type CheckinRefusal } from './checkin';
import { EVENT_STATES, REVIEW_AFTER_MS, SIDE_EFFECT_TYPES, SOURCES, guard, isSideEffect, prepare, type EventState, type GuardEvent, type Source } from './guards';
import { ROLES, playbookVersion, type Role, type Stage } from './playbook';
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

export const ALREADY_RECORDED = 'already recorded; do not act again';
export const INTENDED_FIRST = 'report intended first';
export const NO_RUN_LINE = 'I could not find that run.';
export const PERCENT_LINE = 'Send the usage percent as a number from 0 to 100.';
/** The cost fields that hold a percent of the weekly pool. */
export const PERCENT_FIELDS = ['grok_pct_before', 'grok_pct_after'] as const;
const NO_RUN_NOTE = 'Nothing was written. Call checkin for this role and report against the run_id it returns, or leave run_id and step_id out to report outside a step.';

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
    step_id: optional(z.string().min(1).max(80)),
    outcome: z.enum(OUTCOMES),
    note: optional(z.string().max(NOTE_MAX).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored')),
    events: optional(z.array(z.unknown()).max(EVENTS_MAX)),
    cost: optional(CostInput),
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
};
export type ReportReply = {
  project: { slug: string; stage: Stage };
  role: Role;
  run_id: string;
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
 * the report's run, the report's time, and the lines the reply shows the founder.
 */
export type Scope = { tx: postgres.TransactionSql; project: Project; runId: string; now: Date; lines: string[] };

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
  const guarded: GuardEvent = { type: e.type, state, source: e.source, channel: e.channel, basis: e.basis, payload: e.payload };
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
    const stamp = { [state === 'done' ? 'done_at' : 'failed_at']: s.now.toISOString() };
    await s.tx`UPDATE brain_events SET state = ${state}, payload = payload || ${s.tx.json(stamp)} WHERE id = ${prior.id}`;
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
  const [row] = await s.tx<{ id: string }[]>`
    INSERT INTO brain_events (project_id, run_id, type, idempotency_key, state, source, channel, payload, created_at)
    VALUES (${s.project.id}, ${s.runId}, ${e.type}, ${e.idempotency_key ?? null}, ${state}, ${e.source}, ${e.channel ?? null}, ${s.tx.json(allowed.payload as never)}, ${s.now})
    RETURNING id`;
  if (e.type === 'stage_change') {
    const stage = allowed.payload.to as Stage;
    await s.tx`UPDATE brain_projects SET stage = ${stage}, stage_entered_at = ${s.now} WHERE id = ${s.project.id}`;
    s.project = { ...s.project, stage, stage_entered_at: s.now };
    s.lines.push(`The project is now in ${stage}.`);
  }
  return { index, type, result: 'stored', duplicate: false, event_id: String(row.id) };
}

/** The run this report closes: a refusal, a run already closed, or an open run (made now when the report has no step). */
async function findRun(
  tx: postgres.TransactionSql,
  project: Project,
  role: Role,
  input: Pick<ReportInput, 'run_id' | 'step_id'>,
  now: Date,
): Promise<{ kind: 'open' | 'closed'; run: RunRow } | ReportRefusal> {
  const columns = tx`id, role, step_id, status, outcome, next_due, finished_at`;
  if (input.run_id !== undefined) {
    const [run] = await tx<RunRow[]>`SELECT ${columns} FROM brain_runs WHERE id = ${input.run_id} AND project_id = ${project.id} AND role = ${role}`;
    if (!run || (input.step_id !== undefined && run.step_id !== input.step_id)) return noRun();
    if (run.status === 'running') return { kind: 'open', run };
    return run.finished_at === null ? noRun() : { kind: 'closed', run };
  }
  const [running] = await tx<RunRow[]>`
    SELECT ${columns} FROM brain_runs
    WHERE project_id = ${project.id} AND role = ${role} AND status = 'running' AND created_at >= ${project.stage_entered_at}
      ${input.step_id === undefined ? tx`` : tx`AND step_id = ${input.step_id}`}
    ORDER BY created_at DESC, id DESC LIMIT 1`;
  if (running) return { kind: 'open', run: running };
  if (input.step_id !== undefined) return noRun();
  const [made] = await tx<RunRow[]>`
    INSERT INTO brain_runs (project_id, role, status, started_at, playbook_version, created_at)
    VALUES (${project.id}, ${role}, 'running', ${now}, ${playbookVersion()}, ${now}) RETURNING ${columns}`;
  return { kind: 'open', run: made };
}

/** The reply for a run closed by an earlier report: what is stored, and nothing written. */
async function storedReply(tx: postgres.TransactionSql, project: Project, role: Role, run: RunRow): Promise<ReportReply> {
  const rows = await tx<{ id: string; type: string }[]>`
    SELECT id, type FROM brain_events WHERE run_id = ${run.id} AND type NOT IN ('checkin', 'report') ORDER BY id`;
  return {
    project: { slug: project.slug, stage: project.stage },
    role,
    run_id: String(run.id),
    outcome: run.outcome ?? '',
    next_due: run.next_due ? run.next_due.toISOString() : null,
    already_reported: true,
    events: rows.map((r, index) => ({ index, type: r.type, result: 'stored' as const, duplicate: false, event_id: String(r.id) })),
  };
}

/** One role's report. `args` is the tool's input as the caller sent it. */
export async function report(ctx: CheckinContext, args: unknown, db: Db = sql()): Promise<ReportReply | ReportRefusal | CheckinRefusal> {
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
  const result = await inTx(db, async (tx): Promise<ReportReply | ReportRefusal | CheckinRefusal | 'sign_in'> => {
    const locked = await lockedProject(tx, builderId, 'report', (t) => resolveProject(builderId, input.project, t));
    if (locked === 'sign_in' || 'refused' in locked) return locked;
    const project = locked.project;
    const found = await findRun(tx, project, role, input, ctx.now);
    if ('refused' in found) return found;
    if (found.kind === 'closed') return storedReply(tx, project, role, found.run);
    const run = found.run;
    await tx`
      UPDATE brain_runs SET status = ${outcome === 'done' ? 'done' : 'failed'}, outcome = ${outcome}, finished_at = ${ctx.now},
        cost = ${input.cost === undefined ? null : tx.json(input.cost as never)}
      WHERE id = ${run.id}`;
    // A second run opened for the same step after the hold ran out: closed with this one, as neither done nor blocked.
    if (run.step_id !== null)
      await tx`
        UPDATE brain_runs SET status = 'failed', outcome = ${SUPERSEDED}, finished_at = ${ctx.now}
        WHERE project_id = ${project.id} AND role = ${role} AND step_id = ${run.step_id} AND status = 'running' AND id <> ${run.id}`;
    await tx`
      INSERT INTO brain_events (project_id, run_id, type, state, source, payload, created_at)
      VALUES (${project.id}, ${run.id}, 'report', 'done', 'trusted',
        ${tx.json({ role, step_id: run.step_id, outcome, ...(input.note === undefined ? {} : { note: input.note }) })}, ${ctx.now})`;
    const scope: Scope = { tx, project, runId: String(run.id), now: ctx.now, lines: [] };
    const events: EventResult[] = [];
    for (const [index, raw] of (input.events ?? []).entries()) events.push(await storeEvent(scope, index, raw));
    const more = await moreWaits(tx, scope.project, role, ctx.now, outcome === 'failed' ? run.step_id : null);
    const due = nextDue(scope.project.stage, role, ctx.now, more);
    await tx`UPDATE brain_runs SET next_due = ${due.next_due} WHERE id = ${run.id}`;
    return {
      project: { slug: scope.project.slug, stage: scope.project.stage },
      role,
      run_id: String(run.id),
      outcome,
      ...due,
      events,
      ...(scope.lines.length > 0 ? { show_to_builder: scope.lines.join(' ') } : {}),
    };
  });
  return result === 'sign_in' ? signInRefusal(ctx, 'report') : result;
}

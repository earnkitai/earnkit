/**
 * Brain v1 A4: `checkin`. A role asks what to do next for one of the founder's projects and gets one playbook step
 * (or the role's due repeating steps together, as one routine), the standing text, the reference text the step leans
 * on, the limits, when to check in next and the gates still waiting for the founder's yes. A served step opens a run
 * (status `running`) and writes a `checkin` event with the playbook version.
 *
 * Everything is decided in one transaction that locks the founder's row, then the project's row, so two checkins at
 * once for one project and role give one run and the second sees `already_running: true`.
 *
 * What is served, in order:
 * 1. Step hold: a run of this role, opened less than 2 hours ago in this stage entry and still `running`, is
 *    returned again with `already_running: true`; no new run.
 * 2. Usage rule: when the latest `grok_pct_after` a report carried this week (from Monday 00:00 UTC) is 75 or more,
 *    a non-essential caller gets nothing due (`isEssential`).
 * 3. The first once step with no done run since the project entered its stage, alone. If its latest run was
 *    reported `blocked` less than 20 hours ago, it and the once steps after it wait: it is listed in `blocked` and
 *    the routine is served instead.
 * 4. The routine: every daily step when the role's last done routine with daily steps in this stage entry finished
 *    20 or more hours ago (or never), plus every weekly step not done in the last 6.5 days, in playbook order.
 * 5. Nothing due.
 *
 * The reply (field names are fixed; `report` and the MCP layer read them):
 * - `project`: `{ slug, stage }`. `role`. `created`: true only when this call made the project.
 * - `nothing_due`: false with a step, true without; then `reason` and `show_to_builder` say why in one plain line.
 * - `instruction`: the step's text; for a routine one fixed line and the steps as a numbered list, each with its id.
 *   Null when nothing is due.
 * - `standing`: the playbook's standing lines for every run.
 * - `reference`: the reference sections for the step or steps, at most 12,000 characters, whole sections only; a
 *   last line names the sections left out. '' when there is none.
 * - `step_id`: the once step's id, or `routine`. `step_ids`: the routine's step ids, else null. `run_id`: the run to
 *   report against. `already_running`. `playbook_version`.
 * - `limits`: see limits.ts.
 * - `next_due`: when this role should check in next (ISO time), or null with `next_due_reason`.
 * - `pending_gates`: one "remind the founder in the daily brief: <gate>" per gate asked and not yet answered.
 * - `blocked`: ids of once steps waiting after a `blocked` report. `overdue`: Chief only; empty until task B3.
 * A refusal (`sign_in`, `no_project`, `which_project`, `too_many`, `not_found`, `bad_input`) is marked `refused`
 * (lib/v5/tool-input.ts) and carries `reason`, `show_to_builder` and `agent_note`.
 *
 * `instruction`, `standing`, `reference` and `limits` are built from the playbook files and brain constants only.
 * The founder's idea and event payloads never reach them.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { inTx, sql, type Db } from '../v5/db';
import { inputDetail, inputErrorNote, refuse, type Refused } from '../v5/tool-input';
import { USAGE_STOP_PERCENT, limitsFor, type Limits } from './limits';
import { ROLES, playbookVersion, referencesForStep, runCadence, standingText, stepsFor, type PlaybookStep, type ReferenceSection, type Role, type RunCadence, type Stage } from './playbook';
import {
  BAD_NAME_LINE,
  NOT_FOUND_LINE,
  NO_PROJECT_LINE,
  TOO_MANY_LIVE_LINE,
  TOO_MANY_TOTAL_LINE,
  lockProject,
  openProject,
  resolveProject,
  signInReply,
  whichProjectLine,
  type OpenResult,
  type Project,
  type ResolveResult,
} from './projects';

const HOUR = 3_600_000;
/** A running run younger than this holds its step. */
export const HOLD_MS = 2 * HOUR;
/** A done routine, or a blocked once step, is not served again inside this. */
export const DAILY_MS = 20 * HOUR;
/** A weekly step done inside this is not due. */
export const WEEKLY_MS = 6.5 * 24 * HOUR;
export const REFERENCE_MAX = 12_000;
/** The `step_id` of a run that serves a role's repeating steps together. */
export const ROUTINE = 'routine';
export const ROUTINE_LEAD = `Do these steps in order in this one run, then report once with step_id "${ROUTINE}".`;
export const USAGE_REASON = `usage is at ${USAGE_STOP_PERCENT} percent of the weekly pool`;
export const NOTHING_NOW_REASON = 'nothing is due now';
export const NO_STEPS_REASON = 'this role has no steps in this stage';
export const GATE_REMINDER = 'remind the founder in the daily brief: ';
/** A gate's name as `checkin` repeats it: one short lower-case token, so a payload can never put a sentence in a reply. */
export const GATE_NAME = /^[a-z0-9][a-z0-9_.:>-]{0,63}$/;

const NEXT_DUE_MS: Partial<Record<RunCadence, number>> = { daily: 24 * HOUR, weekly: 7 * 24 * HOUR };
const NEXT_DUE_REASON: Partial<Record<RunCadence, string>> = {
  once: 'this role runs once in this stage',
  on_handoff: 'this role runs when the Chief hands it work',
  on_payment: 'this role runs on a day with a payment',
  none: 'this role has no run in this stage',
};

const text = z.string().nullish().transform((v) => v ?? undefined);
/** `role` in any letter case. `idea` and `name` are checked where the project is made (projects.ts). */
export const CheckinInput = z
  .object({
    role: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.enum(ROLES)),
    project: text,
    idea: text,
    name: text,
    new_project: z.boolean().nullish().transform((v) => v ?? undefined),
  })
  .strict();
export type CheckinInput = z.infer<typeof CheckinInput>;

export type CheckinContext = { builderId: number | null; installationId: number; now: Date };

export type CheckinReply = {
  project: { slug: string; stage: Stage };
  role: Role;
  created?: true;
  nothing_due: boolean;
  reason?: string;
  show_to_builder?: string;
  instruction: string | null;
  standing: string[];
  reference: string;
  step_id: string | null;
  step_ids: string[] | null;
  run_id: string | null;
  already_running: boolean;
  playbook_version: string;
  limits: Limits;
  next_due: string | null;
  next_due_reason?: string;
  pending_gates: string[];
  blocked: string[];
  overdue?: string[];
};
export type CheckinReason = 'sign_in' | 'no_project' | 'which_project' | 'too_many' | 'not_found' | 'bad_input';
export type CheckinRefusal = Refused & { reason: CheckinReason; show_to_builder: string; agent_note: string; sign_in?: string; slugs?: string[] };

/** The brain tools that resolve a project the same way; a refusal's note names the one to call again. */
export type BrainTool = 'checkin' | 'report';
const signInNote = (tool: BrainTool): string => `Nothing was done. Show the line once, and call ${tool} again after the founder has signed in.`;
const nameProjectNote = (tool: BrainTool): string => `Nothing was done. Ask the founder which project, then call ${tool} again with project set to its name.`;
const NO_PROJECT_NOTE = 'Nothing was done. A project starts when the Chief calls checkin with idea set to the founder\'s idea in their own words, or to "none".';
const notFoundNote = (tool: BrainTool): string => `Nothing was done. Call ${tool} with no project to use the founder\'s own, or with one of their project names.`;
const tooManyNote = (tool: BrainTool): string => `Nothing was done. Call ${tool} with project set to one of the founder\'s projects.`;
export const UNREADABLE_LINE = 'I could not read that.';

const refusal = (reason: CheckinReason, show_to_builder: string, agent_note: string, more: { sign_in?: string; slugs?: string[] } = {}): CheckinRefusal =>
  refuse({ reason, show_to_builder, agent_note, ...more });

/** The refusal for a caller with no linked founder. */
export async function signInRefusal(ctx: { installationId: number; now: Date }, tool: BrainTool): Promise<CheckinRefusal> {
  const r = await signInReply(ctx.installationId, ctx.now);
  return refusal('sign_in', r.show_to_builder, signInNote(tool), r.sign_in ? { sign_in: r.sign_in } : {});
}
/** The refusal for input the tool's schema did not accept. */
export const badInput = (detail: string, line: string = UNREADABLE_LINE): CheckinRefusal => refusal('bad_input', line, inputErrorNote(detail));

type Found = OpenResult | ResolveResult;
/**
 * The project a brain tool call means, locked: the founder's row first, then the project's, the same order in every
 * brain write, so none deadlocks. `find` picks the project on the transaction (`resolveProject`, or `openProject` for
 * a Chief checkin that starts one). A refusal, or 'sign_in' when the founder's row is gone, when there is none.
 */
export async function lockedProject(
  tx: postgres.TransactionSql,
  builderId: number,
  tool: BrainTool,
  find: (tx: postgres.TransactionSql) => Promise<Found>,
): Promise<{ project: Project; created: boolean } | CheckinRefusal | 'sign_in'> {
  const owner = await tx`SELECT id FROM builders WHERE id = ${builderId} FOR UPDATE`;
  if (owner.length === 0) return 'sign_in';
  const found = await find(tx);
  if (!found.ok) {
    switch (found.reason) {
      case 'sign_in':
        return 'sign_in';
      case 'not_found':
        return refusal('not_found', NOT_FOUND_LINE, notFoundNote(tool));
      case 'no_project':
        return refusal('no_project', NO_PROJECT_LINE, NO_PROJECT_NOTE);
      case 'which_project':
        return refusal('which_project', whichProjectLine(found.slugs), nameProjectNote(tool), { slugs: found.slugs });
      case 'too_many':
        return refusal('too_many', found.limit === 'live' ? TOO_MANY_LIVE_LINE : TOO_MANY_TOTAL_LINE, tooManyNote(tool));
      case 'bad_name':
        return badInput(`name: ${found.problem === 'reserved' ? 'a reserved word' : 'not usable as a project name'}`, BAD_NAME_LINE);
      default:
        return badInput('idea or name: empty, too long, or holding control characters');
    }
  }
  const project = await lockProject(tx, builderId, found.project.slug);
  if (!project) return refusal('not_found', NOT_FOUND_LINE, notFoundNote(tool));
  return { project, created: 'created' in found && found.created === true };
}

/**
 * Whether a role's run goes on when usage is at the stop: the Chief and Growth always, the Researcher in `discover`,
 * the CTO in `build`, the CFO on a day (UTC) with a new money row for the project. Pure.
 */
export function isEssential(c: { role: Role; stage: Stage; moneyToday: boolean }): boolean {
  if (c.role === 'chief' || c.role === 'growth') return true;
  if (c.role === 'researcher') return c.stage === 'discover';
  if (c.role === 'cto') return c.stage === 'build';
  return c.moneyToday;
}

/** Monday 00:00 UTC of the week `now` is in. Pure. */
export function weekStart(now: Date): Date {
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(day - ((now.getUTCDay() + 6) % 7) * 24 * HOUR);
}

/** When the role should check in next, from the playbook's cadence table. Pure but for the playbook read. */
export function nextDue(stage: Stage, role: Role, now: Date): { next_due: string | null; next_due_reason?: string } {
  const cadence = runCadence(stage, role);
  const ms = NEXT_DUE_MS[cadence];
  return ms === undefined ? { next_due: null, next_due_reason: NEXT_DUE_REASON[cadence] } : { next_due: new Date(now.getTime() + ms).toISOString() };
}

/** The instruction for the steps served: one step's own text, or the routine's fixed line and its numbered steps. Pure. */
export function instructionFor(steps: readonly Pick<PlaybookStep, 'id' | 'text'>[], routine: boolean): string {
  if (!routine) return steps[0].text;
  return [ROUTINE_LEAD, ...steps.map((s, i) => `${i + 1}. [${s.id}] ${s.text}`)].join('\n');
}

const sectionText = (s: ReferenceSection): string => `## ${s.file}: ${s.heading}\n${s.text}`;
const leftOutLine = (out: readonly ReferenceSection[]): string => `Left out for length: ${out.map((s) => `${s.file}: ${s.heading}`).join('; ')}.`;

/**
 * Reference sections as one text of at most `max` characters: each section once, whole, in order, under a
 * `## <file>: <heading>` line. When they do not all fit, the text stops at a section boundary and its last line
 * names every section left out, by file and heading. Pure.
 */
export function referenceText(sections: readonly ReferenceSection[], max: number = REFERENCE_MAX): string {
  const seen = new Set<string>();
  const all = sections.filter((s) => {
    const key = `${s.file}\n${s.heading}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const join = (n: number): string => [...all.slice(0, n).map(sectionText), ...(n < all.length ? [leftOutLine(all.slice(n))] : [])].join('\n\n');
  for (let n = all.length; n >= 0; n--) {
    const out = join(n);
    if (out.length <= max) return out;
  }
  // Not even the list of names fits: say how many, in the room there is.
  return `Left out for length: ${all.length} sections.`.slice(0, Math.max(0, max));
}

/** The reference text for the steps served. */
export const referenceFor = (steps: readonly PlaybookStep[], max: number = REFERENCE_MAX): string =>
  referenceText(steps.flatMap((s) => referencesForStep(s)), max);

type Run = {
  id: string;
  step_id: string | null;
  step_ids: string[] | null;
  status: string;
  outcome: string | null;
  started_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
};
const finishedAt = (r: Run): number => (r.finished_at ?? r.created_at).getTime();
/** A run reported `blocked` did not do its step, whatever its status. */
const isDone = (r: Run): boolean => r.status === 'done' && r.outcome !== 'blocked';

export type Choice =
  | { kind: 'held'; run: Run; steps: PlaybookStep[]; routine: boolean; blocked: string[] }
  | { kind: 'serve'; steps: PlaybookStep[]; routine: boolean; blocked: string[] }
  | { kind: 'nothing'; reason: string; blocked: string[] };

/**
 * What to serve, from the role's steps in this stage and its runs (newest first). `stopped`: the usage rule applies
 * to this caller. Pure.
 */
export function choose(steps: readonly PlaybookStep[], runs: readonly Run[], enteredAt: Date, now: Date, stopped: boolean): Choice {
  const t = now.getTime();
  const entered = enteredAt.getTime();
  const sinceEntry = runs.filter((r) => r.created_at.getTime() >= entered);
  const byId = new Map(steps.map((s) => [s.id, s]));

  const once = steps.filter((s) => s.cadence === 'once');
  const next = once.find((s) => !sinceEntry.some((r) => r.step_id === s.id && isDone(r)));
  const last = next ? sinceEntry.find((r) => r.step_id === next.id) : undefined;
  const waits = !!next && !!last && last.outcome === 'blocked' && t - finishedAt(last) < DAILY_MS;
  const blocked = next && waits ? [next.id] : [];

  // 1. The step hold.
  const running = sinceEntry.find((r) => r.status === 'running' && r.started_at !== null && t - r.started_at.getTime() < HOLD_MS && r.started_at.getTime() <= t);
  if (running) {
    const routine = running.step_id === ROUTINE;
    const held = routine ? (running.step_ids ?? []).map((id) => byId.get(id)) : [byId.get(running.step_id ?? '')];
    // A step the playbook no longer has for this stage and role holds nothing.
    if (held.length > 0 && held.every((s): s is PlaybookStep => s !== undefined)) return { kind: 'held', run: running, steps: held, routine, blocked };
  }
  // 2. The usage rule.
  if (stopped) return { kind: 'nothing', reason: USAGE_REASON, blocked };
  if (steps.length === 0) return { kind: 'nothing', reason: NO_STEPS_REASON, blocked };
  // 3. The next once step, alone.
  if (next && !waits) return { kind: 'serve', steps: [next], routine: false, blocked };
  // 4. The routine.
  const routines = runs.filter((r) => r.step_id === ROUTINE && r.status === 'done');
  const daily = steps.filter((s) => s.cadence === 'daily');
  const dailyIds = new Set(daily.map((s) => s.id));
  const lastDaily = routines.find((r) => r.created_at.getTime() >= entered && (r.step_ids === null || r.step_ids.some((id) => dailyIds.has(id))));
  const dailyDue = !lastDaily || t - finishedAt(lastDaily) >= DAILY_MS;
  const weeklyDone = (id: string) => routines.some((r) => (r.step_ids ?? []).includes(id) && t - finishedAt(r) < WEEKLY_MS);
  const due = steps.filter((s) => (s.cadence === 'daily' && dailyDue) || (s.cadence === 'weekly' && !weeklyDone(s.id)));
  if (due.length > 0) return { kind: 'serve', steps: due, routine: true, blocked };
  return { kind: 'nothing', reason: NOTHING_NOW_REASON, blocked };
}

/** The gates asked and not yet answered: a trusted `gate_asked` with no trusted `founder_yes` for the same gate after it. */
async function pendingGates(tx: postgres.TransactionSql, projectId: string): Promise<string[]> {
  const rows = await tx<{ type: string; gate: string | null }[]>`
    SELECT type, payload->>'gate' AS gate FROM brain_events
    WHERE project_id = ${projectId} AND type IN ('gate_asked', 'founder_yes') AND source = 'trusted'
    ORDER BY created_at, id`;
  const open = new Set<string>();
  for (const r of rows) {
    if (r.gate === null || !GATE_NAME.test(r.gate)) continue;
    if (r.type === 'gate_asked') open.add(r.gate);
    else open.delete(r.gate);
  }
  return [...open].map((gate) => `${GATE_REMINDER}${gate}`);
}

/** Whether the usage rule stops this caller now. */
async function usageStops(tx: postgres.TransactionSql, project: Project, role: Role, now: Date): Promise<boolean> {
  const [latest] = await tx<{ pct: string }[]>`
    SELECT cost->>'grok_pct_after' AS pct FROM brain_runs
    WHERE project_id = ${project.id} AND COALESCE(finished_at, created_at) >= ${weekStart(now)} AND COALESCE(finished_at, created_at) <= ${now}
      AND jsonb_typeof(cost) = 'object' AND cost->>'grok_pct_after' ~ '^[0-9]{1,6}([.][0-9]{1,6})?$'
    ORDER BY COALESCE(finished_at, created_at) DESC, id DESC LIMIT 1`;
  if (!latest || Number(latest.pct) < USAGE_STOP_PERCENT) return false;
  let moneyToday = false;
  if (role === 'cfo') {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const rows = await tx`SELECT 1 FROM brain_money WHERE project_id = ${project.id} AND created_at >= ${day} AND created_at < ${new Date(day.getTime() + 24 * HOUR)} LIMIT 1`;
    moneyToday = rows.length > 0;
  }
  return !isEssential({ role, stage: project.stage, moneyToday });
}

/** The reply for a project, decided and written under its row lock. */
async function serve(tx: postgres.TransactionSql, project: Project, role: Role, now: Date, created: boolean): Promise<CheckinReply> {
  const steps = [...stepsFor(project.stage, role)];
  const since = new Date(Math.min(project.stage_entered_at.getTime(), now.getTime() - 7 * 24 * HOUR));
  const runs = await tx<Run[]>`
    SELECT id, step_id, step_ids, status, outcome, started_at, finished_at, created_at FROM brain_runs
    WHERE project_id = ${project.id} AND role = ${role} AND created_at >= ${since}
    ORDER BY created_at DESC, id DESC`;
  const choice = choose(steps, runs, project.stage_entered_at, now, await usageStops(tx, project, role, now));
  const version = playbookVersion();
  const base = {
    project: { slug: project.slug, stage: project.stage },
    role,
    ...(created ? { created: true as const } : {}),
  };
  const rest = {
    playbook_version: version,
    limits: limitsFor(project),
    ...nextDue(project.stage, role, now),
    pending_gates: await pendingGates(tx, project.id),
    blocked: choice.blocked,
    ...(role === 'chief' ? { overdue: [] as string[] } : {}),
  };
  const standing = [...standingText()];
  if (choice.kind === 'nothing')
    return {
      ...base,
      nothing_due: true,
      reason: choice.reason,
      show_to_builder: `Nothing is due: ${choice.reason}.`,
      instruction: null,
      standing,
      reference: '',
      step_id: null,
      step_ids: null,
      run_id: null,
      already_running: false,
      ...rest,
    };
  const step_id = choice.routine ? ROUTINE : choice.steps[0].id;
  const step_ids = choice.routine ? choice.steps.map((s) => s.id) : null;
  let run_id: string;
  if (choice.kind === 'held') run_id = String(choice.run.id);
  else {
    const [run] = await tx<{ id: string }[]>`
      INSERT INTO brain_runs (project_id, role, step_id, step_ids, status, started_at, playbook_version, created_at)
      VALUES (${project.id}, ${role}, ${step_id}, ${step_ids}, 'running', ${now}, ${version}, ${now}) RETURNING id`;
    run_id = String(run.id);
    await tx`
      INSERT INTO brain_events (project_id, run_id, type, state, source, payload, created_at)
      VALUES (${project.id}, ${run.id}, 'checkin', 'done', 'trusted', ${tx.json({ role, step_id, step_ids, playbook_version: version })}, ${now})`;
  }
  return {
    ...base,
    nothing_due: false,
    instruction: instructionFor(choice.steps, choice.routine),
    standing,
    reference: referenceFor(choice.steps),
    step_id,
    step_ids,
    run_id,
    already_running: choice.kind === 'held',
    ...rest,
  };
}

/**
 * One role's checkin. `args` is the tool's input as the caller sent it. A Chief checkin that carries `idea` (the
 * founder's words, or "none") starts a project when the founder has no live one, or says `new_project: true`.
 */
export async function checkin(ctx: CheckinContext, args: unknown, db: Db = sql()): Promise<CheckinReply | CheckinRefusal> {
  const builderId = ctx.builderId;
  if (builderId === null) return signInRefusal(ctx, 'checkin');
  const parsed = CheckinInput.safeParse(args);
  if (!parsed.success) return badInput(inputDetail(parsed.error));
  const { role, project: named, idea, name, new_project } = parsed.data;
  const result = await inTx(db, async (tx): Promise<CheckinReply | CheckinRefusal | 'sign_in'> => {
    const isNamed = named !== undefined && named.trim() !== '';
    const starts = !isNamed && role === 'chief' && idea !== undefined;
    const locked = await lockedProject(tx, builderId, 'checkin', (t) =>
      starts
        ? openProject(builderId, { idea, ...(name === undefined ? {} : { name }), ...(new_project === undefined ? {} : { new_project }) }, ctx.now, t)
        : resolveProject(builderId, named, t),
    );
    if (locked === 'sign_in' || 'refused' in locked) return locked;
    return serve(tx, locked.project, role, ctx.now, locked.created);
  });
  return result === 'sign_in' ? signInRefusal(ctx, 'checkin') : result;
}

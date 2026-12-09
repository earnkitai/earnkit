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
 *    returned again with `already_running: true`; no new run. A once step that another run has already done holds
 *    nothing.
 * 2. Usage rule: when the latest `grok_pct_after` a report carried this week (from Monday 00:00 UTC) is 75 or more,
 *    a non-essential caller gets nothing due (`isEssential`).
 * 3. The first once step with no done run since the project entered its stage, alone. If its latest run was
 *    reported `blocked` less than 20 hours ago, it and the once steps after it wait: it is listed in `blocked` and
 *    the routine is served instead.
 * 4. The routine: every daily step when the role's last done routine with daily steps in this stage entry started
 *    20 or more hours ago and was reported 4 or more hours ago (or there is none), so a routine reported late is
 *    not served again at once; plus every weekly step not done in a routine started in the last 6.5 days, in
 *    playbook order. A routine reported `blocked` did none of its steps, and waits 20 hours from that report like a
 *    blocked once step: `routine` is listed in `blocked` and nothing is served in its place.
 * 5. Nothing due. The reply opens no run, but it writes a `checkin` event `{ role, nothing_due: true, reason,
 *    playbook_version }` (at most one for a role in an hour), so the record shows the role came (B3, below).
 *
 * With `reference_for` (a step id of this role in the project's stage) nothing is served, opened or written: the
 * reply is `{ project, step_id, instruction, reference }`, the reference being all of that step's sections (at most
 * 30,000 characters). Any other id is refused with `no_step`.
 *
 * The reply (field names are fixed; `report` and the MCP layer read them):
 * - `project`: `{ slug, stage, payment_tag }` (the tag a Stripe payment link carries as metadata `earnkit_project`,
 *   money.ts). `role`. `created`: true only when this call made the project.
 * - `nothing_due`: false with a step, true without; then `reason` and `show_to_builder` say why in one plain line.
 * - `instruction`: the step's text; for a routine one fixed line and the steps as a numbered list, each with its id.
 *   Null when nothing is due.
 * - `standing`: the playbook's standing lines for every run.
 * - `reference`: the reference sections for the step or steps, at most 12,000 characters, whole sections only. When
 *   they do not all fit, the steps of a routine share the room (`sharedOrder`), and a last line names the sections
 *   left out and says to call checkin with `reference_for` for the full text. '' when there is none.
 * - `step_id`: the once step's id, or `routine`. `step_ids`: the routine's step ids, else null. `run_id`: the run to
 *   report against. `already_running`. `playbook_version`.
 * - `limits`: see limits.ts.
 * - `next_due`: when this role should check in next (ISO time), or null with `next_due_reason`. The role runs as
 *   often as the most frequent of the README cadence table and its own steps in the stage (`roleCadence`). When
 *   another once step or a due routine waits behind the step served, `next_due` is now, with `more_now: true` and
 *   the line "More is waiting. Check in again now." in `agent_note`.
 * - `pending_gates`: one "remind the founder in the daily brief: <gate>" per gate asked and not yet answered, the
 *   10 asked longest ago.
 * - `blocked`: ids of once steps (and `routine`) waiting after a `blocked` report. `overdue`: Chief only (B3, below).
 *
 * B3, missed runs. There is no cron: a Chief checkin looks at each other role that has steps in the stage. A role is
 * overdue when (1) its last reported run's `next_due` is more than 2 hours past and no run came after it, (2) a run
 * it opened more than 2 hours ago was never reported, or (3) it runs daily and has no run at all 26 hours after the
 * stage began. A run of case 2 is marked `overdue`; for cases 1 and 3 one marker row is written (status `overdue`,
 * no step), so a second Chief checkin writes nothing more for the same gap. The role stays listed until it checks
 * in again: a `running` run it opened after the missed time takes it off the list (the marked run and the marker
 * row stay in the table), and it is listed again only if that run in turn is left unreported for 2 hours.
 * A checkin that was answered "nothing due" (for any reason: nothing due, the usage rule, the 20 hour rule) is the
 * role showing up too (D2 review). When the role's latest `checkin` event of this stage entry came after the point
 * the miss is counted from (its last report, the run it left, or the start of the stage), the role is expected again
 * one cadence after that checkin (24 hours for a daily role, 7 days for a weekly one), and has missed a run only
 * when that time, or its `next_due` if later, is more than 2 hours past. A role with no timed cadence that came
 * after it was due has missed nothing. So a role stopped by the usage rule from Thursday that kept checking in is
 * not listed on Monday, and a routine that started late is not a miss when the next morning's checkin falls inside
 * the 20 hours.
 * A role the usage rule stops is not overdue, and the Chief is never listed. An `overdue` row is not
 * done, blocked or held: the role's next checkin is served as if it were not there, and a late report on a marked
 * run still closes it (report.ts). The Chief's reply also carries `cost_this_week` (`costSummary`): the cost the
 * week's reports gave, since Monday 00:00 UTC.
 * A refusal (`sign_in`, `no_project`, `which_project`, `too_many`, `not_found`, `no_step`, `bad_input`) is marked `refused`
 * (lib/v5/tool-input.ts) and carries `reason`, `show_to_builder` and `agent_note`.
 *
 * v1.1 (loop fixes): the steps are the ones for the project's intake class (`stepsOf`; with no class the choice stops
 * at the first step that applies to some classes only, reason NO_KIND_REASON). A run with an outcome is never held. A
 * step reported `failed` waits 1 hour, doubled per failure in a row, up to the 20 hours of a blocked one (`waitAfter`),
 * so rule 3's "blocked" wait covers both; only blocked steps are listed in `blocked`. A nothing-due reply's `next_due`
 * is the real time the next step is served (`dueAt`), but for the usage stop. The reply may also carry `who` (the roles
 * that do parts of the step), `not_done` (Chief only: roles with a once step not done) and `project.kind`.
 *
 * `instruction`, `standing`, `reference` and `limits` are built from the playbook files and brain constants only.
 * The founder's idea and event payloads never reach them.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { inTx, sql, type Db } from '../v5/db';
import { inputDetail, inputErrorNote, refuse, type Refused } from '../v5/tool-input';
import { USAGE_STOP_PERCENT, limitsFor, type Limits } from './limits';
import { ROLES, appliesTo, playbookVersion, referencesForStep, runCadence, standingText, stepsFor, type PlaybookStep, type ReferenceSection, type Role, type RunCadence, type Stage } from './playbook';
import {
  BAD_NAME_LINE,
  IDEA_NOT_STORED,
  IDEA_TOO_LONG_LINE,
  noLiveLine,
  NOT_FOUND_LINE,
  OFFICIAL_NAME_LINE,
  NO_PROJECT_LINE,
  TOO_MANY_LIVE_LINE,
  TOO_MANY_TOTAL_LINE,
  intakeKind,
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
/** A routine is not served again inside this of its last start; a blocked once step waits this long after its report. */
export const DAILY_MS = 20 * HOUR;
/** A weekly step done in a routine started inside this is not due. */
export const WEEKLY_MS = 6.5 * 24 * HOUR;
/** A routine is not served again inside this of the report that closed its last done run. */
export const ROUTINE_REST_MS = 4 * HOUR;
/** B3: how long past `next_due`, or after a run was opened, before a role has missed its run. */
export const OVERDUE_MS = 2 * HOUR;
/** A nothing-due checkin writes its event at most once for a role in this long. */
export const NOTHING_DUE_EVENT_MS = HOUR;
/** B3: how long after the stage began a daily role may have no run at all. */
export const NO_RUN_MS = 26 * HOUR;
export const ROLE_NAMES: Record<Role, string> = { chief: 'Chief', researcher: 'Researcher', cto: 'CTO', growth: 'Growth', cfo: 'CFO' };
export const missedLine = (role: Role): string => `Tell the founder in the daily brief: ${ROLE_NAMES[role]} missed its run.`;
export const REFERENCE_MAX = 12_000;
/** The cap on one step's full reference text (`reference_for`). */
export const REFERENCE_FOR_MAX = 30_000;
export const FULL_REFERENCE_HINT = 'Call checkin with reference_for set to a step id for the full text.';
export const MORE_NOW_LINE = 'More is waiting. Check in again now.';
export const PENDING_GATES_MAX = 10;
export const NO_STEP_LINE = 'I could not find that step.';
const NO_STEP_NOTE = 'Nothing was done. reference_for takes the id of a step this role has in the project\'s stage, as checkin returned it in step_id or step_ids.';
/** The `step_id` of a run that serves a role's repeating steps together. */
export const ROUTINE = 'routine';
export const ROUTINE_LEAD = `Do these steps in order in this one run, then report once with step_id "${ROUTINE}".`;
export const USAGE_REASON = `usage is at ${USAGE_STOP_PERCENT} percent of the weekly pool`;
export const NOTHING_NOW_REASON = 'nothing is due now';
export const NO_STEPS_REASON = 'this role has no steps in this stage';
/** v1.1: the next once step applies to some intake classes only, and the project has no class yet. */
export const NO_KIND_REASON = 'the idea has no class yet';
export const NO_KIND_NOTE = 'Report an event of type intake_classified with payload kind set to master_plan, vague or narrow. Then check in again.';
/** v1.1: on a reply that returns a run already open. */
export const HELD_NOTE = 'This run is still open. If you just reported it, wait for report to return, then check in again.';
/** v1.1: the one line a step with `who=` adds to the reply. Pure. */
export const whoLine = (roles: readonly Role[]): string => `Parts of this step belong to ${roles.map((r) => ROLE_NAMES[r]).join(', ')}. Hand them over and wait for their answers.`;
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

/** Optional text; blank or only spaces reads as absent. */
export const optionalText = z.string().nullish().transform((v) => (v == null || v.trim() === '' ? undefined : v));
const text = optionalText;
/** `role` in any letter case. `idea` and `name` are checked where the project is made (projects.ts). */
export const CheckinInput = z
  .object({
    role: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.enum(ROLES)),
    project: text,
    idea: text,
    name: text,
    new_project: z.boolean().nullish().transform((v) => v ?? undefined),
    reference_for: text,
  })
  .strict();
export type CheckinInput = z.infer<typeof CheckinInput>;

export type CheckinContext = { builderId: number | null; installationId: number; now: Date };

export type CheckinReply = {
  /** `kind`: the intake class, once the Chief has reported it (v1.1). */
  project: { slug: string; stage: Stage; payment_tag: string; kind?: string };
  role: Role;
  created?: true;
  /** v1.1: only when the step names other roles that do parts of it. */
  who?: string;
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
  more_now?: true;
  agent_note?: string;
  pending_gates: string[];
  blocked: string[];
  /** v1.1 H, Chief only: one line naming the roles with a once step not done, so a lost handoff shows. */
  not_done?: string;
  /** Chief only: the roles that missed a run. `since`: when the run was due, or was opened and left. */
  overdue?: Overdue[];
  /** Chief only: what the week's reports said they cost, since Monday 00:00 UTC. */
  cost_this_week?: CostSummary;
};
export type Overdue = { role: Role; since: string; line: string };
export type CostSummary = { usd: number; minutes: number; grok_pct_after: number | null; runs_without_cost: number };
/** The reply to a checkin with `reference_for`: one step's text and all of its reference. */
export type CheckinReference = { project: { slug: string; stage: Stage }; step_id: string; instruction: string; reference: string };
export type CheckinReason = 'sign_in' | 'no_project' | 'which_project' | 'too_many' | 'not_found' | 'no_step' | 'bad_input';
export type CheckinRefusal = Refused & { reason: CheckinReason; show_to_builder: string; agent_note: string; sign_in?: string; slugs?: string[] };

/** The brain tools that resolve a project the same way; a refusal's note names the one to call again. */
export type BrainTool = 'checkin' | 'report' | 'money';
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
type NotFound = Exclude<Found, { ok: true }>;
/** The refusal for a project that could not be picked, or 'sign_in' when the caller has no founder. Pure. */
export function projectRefusal(found: NotFound, tool: BrainTool): CheckinRefusal | 'sign_in' {
  switch (found.reason) {
    case 'sign_in':
      return 'sign_in';
    case 'not_found':
      return refusal('not_found', NOT_FOUND_LINE, notFoundNote(tool));
    case 'no_project':
      // v1.1 E: every project is stopped: the same answer as no project, with the stopped ones named.
      return found.killed ? refusal('no_project', noLiveLine(found.killed), NO_PROJECT_NOTE, { slugs: found.killed }) : refusal('no_project', NO_PROJECT_LINE, NO_PROJECT_NOTE);
    case 'which_project':
      return refusal('which_project', whichProjectLine(found.slugs), nameProjectNote(tool), { slugs: found.slugs });
    case 'too_many':
      return refusal('too_many', found.limit === 'live' ? TOO_MANY_LIVE_LINE : TOO_MANY_TOTAL_LINE, tooManyNote(tool));
    case 'bad_name':
      return found.problem === 'reserved' ? badInput('name: reads as an official or payment address', OFFICIAL_NAME_LINE) : badInput('name: not usable as a project name', BAD_NAME_LINE);
    default:
      if (found.reason === 'bad_input' && found.problem === 'idea_too_long') return badInput('idea: over the limit; shorten it or send a summary', IDEA_TOO_LONG_LINE);
      return badInput('idea or name: empty, too long, or holding control characters');
  }
}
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
): Promise<{ project: Project; created: boolean; ideaIgnored: boolean } | CheckinRefusal | 'sign_in'> {
  const owner = await tx`SELECT id FROM builders WHERE id = ${builderId} FOR UPDATE`;
  if (owner.length === 0) return 'sign_in';
  const found = await find(tx);
  if (!found.ok) return projectRefusal(found, tool);
  const project = await lockProject(tx, builderId, found.project.slug);
  if (!project) return refusal('not_found', NOT_FOUND_LINE, notFoundNote(tool));
  return { project, created: 'created' in found && found.created === true, ideaIgnored: 'idea_ignored' in found && found.idea_ignored === true };
}

/**
 * Whether a role's run goes on when usage is at the stop: the Chief and Growth always, the Researcher in `discover`,
 * the CTO in `build`, the CFO on a day (UTC) with a new money row for the project. v1.1 I: in `intake` the
 * Researcher and the CTO too, since the move to `validate` waits for their one step each. Pure.
 */
export function isEssential(c: { role: Role; stage: Stage; moneyToday: boolean }): boolean {
  if (c.role === 'chief' || c.role === 'growth') return true;
  if (c.role === 'researcher') return c.stage === 'discover' || c.stage === 'intake';
  if (c.role === 'cto') return c.stage === 'build' || c.stage === 'intake';
  return c.moneyToday;
}

/** Monday 00:00 UTC of the week `now` is in. Pure. */
export function weekStart(now: Date): Date {
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(day - ((now.getUTCDay() + 6) % 7) * 24 * HOUR);
}

/**
 * How often a role runs in a stage: the most frequent of the README cadence table and the cadences of the steps the
 * role has there. Any daily step makes it daily; any weekly step makes it at least weekly; a role with no repeating
 * step keeps the table's word. Pure but for the playbook read.
 */
export function roleCadence(stage: Stage, role: Role): RunCadence {
  const table = runCadence(stage, role);
  const steps = stepsFor(stage, role);
  if (table === 'daily' || steps.some((s) => s.cadence === 'daily')) return 'daily';
  if (table === 'weekly' || steps.some((s) => s.cadence === 'weekly')) return 'weekly';
  return table;
}

export type NextDue = { next_due: string | null; next_due_reason?: string; more_now?: true; agent_note?: string };
/**
 * When the role should check in next. `more`: work of this role waits right now, so the answer is now. Else the
 * role's cadence (`roleCadence`). A cadence with no clock (once, on a handoff, on a payment) gives no time, unless
 * the role still has a once step to do (`servable`, from `servableAt`): then it is that time, never null, so a role
 * whose step is blocked or stopped is always told when to come back. Pure but for the playbook read.
 */
export function nextDue(stage: Stage, role: Role, now: Date, more: boolean = false, servable: Date | null = null, real: Date | null = null): NextDue {
  if (more) return { next_due: now.toISOString(), more_now: true, agent_note: MORE_NOW_LINE };
  // v1.1 D: `real` is when the brain will next serve this role a step (`dueAt`): told as it is, never the cadence in its place.
  if (real !== null) return { next_due: real.toISOString() };
  const cadence = roleCadence(stage, role);
  const ms = NEXT_DUE_MS[cadence];
  if (ms !== undefined) return { next_due: new Date(now.getTime() + ms).toISOString() };
  return servable === null ? { next_due: null, next_due_reason: NEXT_DUE_REASON[cadence] } : { next_due: servable.toISOString() };
}

/** The instruction for the steps served: one step's own text, or the routine's fixed line and its numbered steps. Pure. */
export function instructionFor(steps: readonly Pick<PlaybookStep, 'id' | 'text'>[], routine: boolean): string {
  if (!routine) return steps[0].text;
  return [ROUTINE_LEAD, ...steps.map((s, i) => `${i + 1}. [${s.id}] ${s.text}`)].join('\n');
}

const sectionText = (s: ReferenceSection): string => `## ${s.file}: ${s.heading}\n${s.text}`;
const LEFT_OUT = 'Left out for length: ';
const leftOutLine = (out: readonly ReferenceSection[]): string => `${LEFT_OUT}${out.map((s) => `${s.file}: ${s.heading}`).join('; ')}.`;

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
  return `${LEFT_OUT}${all.length} sections.`.slice(0, Math.max(0, max));
}

const RULES_HEADING = /^(rules|format|safety rules)\b/i;
const HEADING_STOP = new Set(['what', 'that', 'this', 'with', 'from', 'here', 'says', 'file', 'built', 'every', 'they', 'each']);
/** Whether a step's text uses a word of a section's heading (its part before a bracket or colon; words of 4 letters or more). Pure. */
export function mentionsHeading(stepText: string, heading: string): boolean {
  const words = (heading.split(/[(:]/)[0].toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !HEADING_STOP.has(w));
  return words.some((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(stepText));
}

/**
 * The sections a step needs most, in order: those of the other files its text names (a heading the text mentions
 * first), then the sections of its own file whose heading the text mentions or that hold the file's rules or format.
 */
export function firstSections(step: PlaybookStep): ReferenceSection[] {
  const all = referencesForStep(step);
  const named = all.filter((s) => s.file !== step.file);
  const mentioned = (s: ReferenceSection): boolean => mentionsHeading(step.text, s.heading);
  return [
    ...named.filter(mentioned),
    ...named.filter((s) => !mentioned(s)),
    ...all.filter((s) => s.file === step.file && (RULES_HEADING.test(s.heading) || mentioned(s))),
  ];
}

/**
 * The order in which the steps of one run share the reference room: one of each step's first sections in turn (step
 * 1's first, step 2's first, ..., step 1's second, ...), then every section left, in step order. A section may
 * appear twice; `referenceText` keeps the first.
 */
export function sharedOrder(steps: readonly PlaybookStep[]): ReferenceSection[] {
  const queues = steps.map(firstSections);
  const out: ReferenceSection[] = [];
  for (let k = 0; queues.some((q) => k < q.length); k++) for (const q of queues) if (k < q.length) out.push(q[k]);
  return [...out, ...steps.flatMap((s) => referencesForStep(s))];
}

/**
 * The reference text for the steps served. All of it, in playbook order, when it fits in `max`. Else the sections
 * in `sharedOrder`, as many as fit, and the last line names those left out and says how to get the full text.
 */
export function referenceFor(steps: readonly PlaybookStep[], max: number = REFERENCE_MAX): string {
  const whole = referenceText(steps.flatMap((s) => referencesForStep(s)), max);
  if (!whole.includes(LEFT_OUT)) return whole;
  const cut = referenceText(sharedOrder(steps), max - FULL_REFERENCE_HINT.length - 1);
  return `${cut} ${FULL_REFERENCE_HINT}`.slice(0, Math.max(0, max));
}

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
const startedAt = (r: Run): number => (r.started_at ?? r.created_at).getTime();
/** The outcome of a run closed because another run of the same step was reported (report.ts): neither done nor blocked. */
export const SUPERSEDED = 'superseded';
/** A run reported `blocked` did not do its step, whatever its status. */
const isDone = (r: Run): boolean => r.status === 'done' && r.outcome !== 'blocked';
/** v1.1 G: a step reported `failed` waits this long, doubled for each failure in a row, up to the blocked wait. */
export const FAILED_WAIT_MS = HOUR;
/** How long a step waits after its latest report, from its runs newest first: 20 hours after `blocked`; after `failed`, 1 hour doubled per failure in a row, at most 20 hours; else 0. Pure. */
export function waitAfter(ofStep: readonly Run[]): { until: number; blocked: boolean } {
  const reported = ofStep.filter((r) => r.outcome !== SUPERSEDED && r.status !== 'running' && r.status !== 'overdue');
  const last = reported[0];
  if (!last) return { until: 0, blocked: false };
  if (last.outcome === 'blocked') return { until: finishedAt(last) + DAILY_MS, blocked: true };
  if (last.outcome !== 'failed') return { until: 0, blocked: false };
  let streak = 0;
  for (const r of reported) {
    if (r.outcome !== 'failed') break;
    streak++;
  }
  return { until: finishedAt(last) + Math.min(FAILED_WAIT_MS * 2 ** (streak - 1), DAILY_MS), blocked: false };
}

export type Choice =
  | { kind: 'held'; run: Run; steps: PlaybookStep[]; routine: boolean; blocked: string[] }
  | { kind: 'serve'; steps: PlaybookStep[]; routine: boolean; blocked: string[] }
  | { kind: 'nothing'; reason: string; blocked: string[] };

/**
 * The role's steps for this project in its stage (v1.1): with the intake class known, the steps that apply to it;
 * with none yet, every step, and `choose` stops at the first one that applies to some classes only.
 */
export function stepsOf(project: Pick<Project, 'stage' | 'flags'>, role: Role): PlaybookStep[] {
  const kind = intakeKind(project);
  const all = stepsFor(project.stage, role);
  return kind === null ? [...all] : all.filter((s) => appliesTo(s, kind));
}

/**
 * What to serve, from the role's steps in this stage and its runs (newest first). `stopped`: the usage rule applies
 * to this caller. `noKind` (v1.1): the project has no intake class, so a step with `only` cannot be picked or
 * skipped: nothing is served, with NO_KIND_REASON. A run with a recorded outcome is closed whatever its status says,
 * and holds nothing. Pure.
 */
export function choose(steps: readonly PlaybookStep[], runs: readonly Run[], enteredAt: Date, now: Date, stopped: boolean, noKind: boolean = false): Choice {
  const t = now.getTime();
  const entered = enteredAt.getTime();
  const sinceEntry = runs.filter((r) => r.created_at.getTime() >= entered);
  const byId = new Map(steps.map((s) => [s.id, s]));

  const once = steps.filter((s) => s.cadence === 'once');
  const onceDone = (id: string | null): boolean => sinceEntry.some((r) => r.step_id === id && isDone(r));
  const next = once.find((s) => !onceDone(s.id));
  // A step reported blocked waits 20 hours; one reported failed waits 1 hour, longer each time it fails again (v1.1 G).
  const stepWait = next ? waitAfter(sinceEntry.filter((r) => r.step_id === next.id)) : { until: 0, blocked: false };
  const waits = !!next && t < stepWait.until;
  // A routine reported blocked or failed waits the same way, so a bot is never sent round in a loop.
  const routineWait = waitAfter(sinceEntry.filter((r) => r.step_id === ROUTINE));
  const routineWaits = t < routineWait.until;
  const blocked = [...(next && waits && stepWait.blocked ? [next.id] : []), ...(routineWaits && routineWait.blocked ? [ROUTINE] : [])];

  // 1. The step hold. A once step that a sibling run already did holds nothing.
  const running = sinceEntry.find(
    (r) => r.status === 'running' && r.outcome === null && r.finished_at === null && r.started_at !== null && t - r.started_at.getTime() < HOLD_MS && r.started_at.getTime() <= t && !(r.step_id !== ROUTINE && onceDone(r.step_id)),
  );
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
  if (next && !waits && next.only && noKind) return { kind: 'nothing', reason: NO_KIND_REASON, blocked };
  if (next && !waits) return { kind: 'serve', steps: [next], routine: false, blocked };
  // 4. The routine.
  if (routineWaits) return { kind: 'nothing', reason: NOTHING_NOW_REASON, blocked };
  const routines = runs.filter((r) => r.step_id === ROUTINE && isDone(r));
  const daily = steps.filter((s) => s.cadence === 'daily');
  const dailyIds = new Set(daily.map((s) => s.id));
  const lastDaily = routines.find((r) => r.created_at.getTime() >= entered && (r.step_ids === null || r.step_ids.some((id) => dailyIds.has(id))));
  const dailyDue = !lastDaily || (t - startedAt(lastDaily) >= DAILY_MS && t - finishedAt(lastDaily) >= ROUTINE_REST_MS);
  const weeklyDone = (id: string) => routines.some((r) => (r.step_ids ?? []).includes(id) && t - startedAt(r) < WEEKLY_MS);
  const due = steps.filter((s) => (s.cadence === 'daily' && dailyDue) || (s.cadence === 'weekly' && !weeklyDone(s.id)));
  if (due.length > 0) return { kind: 'serve', steps: due, routine: true, blocked };
  return { kind: 'nothing', reason: NOTHING_NOW_REASON, blocked };
}

/**
 * When a role that has a once step still to do in this stage entry can next be served it, or null when it has none
 * left. `stopped` (the usage rule applies to the caller): the next Monday 00:00 UTC, when the weekly pool starts
 * again. A step reported blocked: the end of its 20 hour wait. Any other step not done (one just reported failed,
 * which is not asked for again at once): 20 hours from now. Pure.
 */
export function servableAt(steps: readonly PlaybookStep[], runs: readonly Run[], enteredAt: Date, now: Date, stopped: boolean): Date | null {
  const sinceEntry = runs.filter((r) => r.created_at.getTime() >= enteredAt.getTime());
  const next = steps.find((s) => s.cadence === 'once' && !sinceEntry.some((r) => r.step_id === s.id && isDone(r)));
  if (!next) return null;
  if (stopped) return new Date(weekStart(now).getTime() + 7 * 24 * HOUR);
  const last = sinceEntry.find((r) => r.step_id === next.id && r.outcome !== SUPERSEDED);
  const end = last && last.outcome === 'blocked' ? finishedAt(last) + DAILY_MS : 0;
  return new Date(end > now.getTime() ? end : now.getTime() + DAILY_MS);
}

/**
 * v1.1 D: when the brain will next serve this role a step, or null when nothing it knows of will come due. It tries
 * each time a wait ends (a blocked or failed step, the routine's 20 hours and its 4 hour rest, a weekly step's 6.5
 * days, the 2 hour hold of a run left open, the Monday the usage stop lifts) and returns the first at which `choose`
 * serves. Pure.
 */
export function dueAt(steps: readonly PlaybookStep[], runs: readonly Run[], enteredAt: Date, now: Date, stopped: boolean, noKind: boolean = false): Date | null {
  const t = now.getTime();
  const monday = weekStart(now).getTime() + 7 * 24 * HOUR;
  const times = new Set<number>(stopped ? [monday] : []);
  for (const r of runs) {
    if (r.status === 'running' && r.started_at) times.add(r.started_at.getTime() + HOLD_MS);
    if (r.outcome === 'blocked') times.add(finishedAt(r) + DAILY_MS);
    if (r.outcome === 'failed') for (let w = FAILED_WAIT_MS; w <= DAILY_MS; w = Math.min(w * 2, DAILY_MS)) {
      times.add(finishedAt(r) + w);
      if (w === DAILY_MS) break;
    }
    if (r.step_id === ROUTINE && isDone(r)) for (const at of [startedAt(r) + DAILY_MS, finishedAt(r) + ROUTINE_REST_MS, startedAt(r) + WEEKLY_MS]) times.add(at);
  }
  for (const at of [...times].filter((x) => x > t).sort((a, b) => a - b))
    if (choose(steps, runs, enteredAt, new Date(at), stopped && at < monday, noKind).kind === 'serve') return new Date(at);
  return null;
}

/** The gates asked and not yet answered: a trusted `gate_asked` with no trusted `founder_yes` for the same gate after it. At most 10, the one asked longest ago first. */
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
  return [...open].slice(0, PENDING_GATES_MAX).map((gate) => `${GATE_REMINDER}${gate}`);
}

/** Whether the usage rule stops this caller now. */
async function usageStops(tx: postgres.TransactionSql, project: Project, role: Role, now: Date): Promise<boolean> {
  // The latest percent any report carried: on a run it closed, or in the report event of a report outside a step.
  // Read as a number, never as text: 78.33333333333333 is a percent like any other.
  const [latest] = await tx<{ stop: boolean }[]>`
    SELECT (pct #>> '{}')::numeric >= ${USAGE_STOP_PERCENT} AS stop FROM (
      SELECT cost->'grok_pct_after' AS pct, COALESCE(finished_at, created_at) AS at, id FROM brain_runs
      WHERE project_id = ${project.id} AND jsonb_typeof(cost) = 'object'
      UNION ALL
      SELECT payload->'cost'->'grok_pct_after', created_at, id FROM brain_events
      WHERE project_id = ${project.id} AND type = 'report' AND run_id IS NULL AND jsonb_typeof(payload->'cost') = 'object'
    ) u
    WHERE at >= ${weekStart(now)} AND at <= ${now} AND jsonb_typeof(pct) = 'number'
    ORDER BY at DESC, id DESC LIMIT 1`;
  if (!latest || !latest.stop) return false;
  let moneyToday = false;
  if (role === 'cfo') {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const rows = await tx`SELECT 1 FROM brain_money WHERE project_id = ${project.id} AND created_at >= ${day} AND created_at < ${new Date(day.getTime() + 24 * HOUR)} LIMIT 1`;
    moneyToday = rows.length > 0;
  }
  return !isEssential({ role, stage: project.stage, moneyToday });
}

/** The role's runs the choice reads, newest first: those of this stage entry, and of the last 7 days. */
async function runsFor(tx: postgres.TransactionSql, project: Project, role: Role, now: Date): Promise<Run[]> {
  const since = new Date(Math.min(project.stage_entered_at.getTime(), now.getTime() - 7 * 24 * HOUR));
  return tx<Run[]>`
    SELECT id, step_id, step_ids, status, outcome, started_at, finished_at, created_at FROM brain_runs
    WHERE project_id = ${project.id} AND role = ${role} AND created_at >= ${since}
    ORDER BY created_at DESC, id DESC`;
}

/**
 * Whether work of this role waits right now: what a checkin at `now` would serve, decided as `choose` decides it and
 * with nothing opened or written. `notAgain`: the step id (or `routine`) of a run just reported `failed`; the same
 * step alone is not "more", so a failing step is not asked for again at once. Run it under the project's row lock.
 */
export async function moreWaits(tx: postgres.TransactionSql, project: Project, role: Role, now: Date, notAgain: string | null = null): Promise<boolean> {
  const choice = choose(stepsOf(project, role), await runsFor(tx, project, role, now), project.stage_entered_at, now, await usageStops(tx, project, role, now), intakeKind(project) === null);
  if (choice.kind !== 'serve') return false;
  return (choice.routine ? ROUTINE : choice.steps[0].id) !== notAgain;
}

/**
 * v1.1: whether the role's next step cannot be picked because the project has no intake class. `report` asks this
 * after it closed a step as done: a classify step reported done without its `intake_classified` event is refused.
 */
export async function kindMissing(tx: postgres.TransactionSql, project: Project, role: Role, now: Date): Promise<boolean> {
  if (intakeKind(project) !== null || !stepsFor(project.stage, role).some((s) => s.only)) return false;
  const choice = choose(stepsOf(project, role), await runsFor(tx, project, role, now), project.stage_entered_at, now, false, true);
  return choice.kind === 'nothing' && choice.reason === NO_KIND_REASON;
}

/** `dueAt` for a role now, read under the project's row lock. */
export async function dueFor(tx: postgres.TransactionSql, project: Project, role: Role, now: Date): Promise<Date | null> {
  return dueAt(stepsOf(project, role), await runsFor(tx, project, role, now), project.stage_entered_at, now, await usageStops(tx, project, role, now), intakeKind(project) === null);
}

/** v1.1 H: the one line a Chief reply carries when other roles have once steps not done. Pure. */
export const notDoneLine = (roles: readonly Role[]): string => `Once steps not done: ${roles.map((r) => ROLE_NAMES[r]).join(', ')}. Check each was handed its work.`;
/** v1.1 H: the roles other than the Chief with a once step of this stage entry that has no done run. */
async function rolesNotDone(tx: postgres.TransactionSql, project: Project): Promise<Role[]> {
  const done = await tx<{ role: string; step_id: string }[]>`
    SELECT DISTINCT role, step_id FROM brain_runs
    WHERE project_id = ${project.id} AND role <> 'chief' AND status = 'done' AND outcome IS DISTINCT FROM 'blocked' AND created_at >= ${project.stage_entered_at}`;
  return ROLES.filter((role) => role !== 'chief' && stepsOf(project, role).some((s) => s.cadence === 'once' && !(s.only && intakeKind(project) === null) && !done.some((d) => d.role === role && d.step_id === s.id)));
}

/** `servableAt` for a role now, read under the project's row lock. */
export async function servableFor(tx: postgres.TransactionSql, project: Project, role: Role, now: Date): Promise<Date | null> {
  return servableAt(stepsOf(project, role), await runsFor(tx, project, role, now), project.stage_entered_at, now, await usageStops(tx, project, role, now));
}

type RoleRun = { id: string; step_id: string | null; status: string; outcome: string | null; started_at: Date | null; finished_at: Date | null; next_due: Date | null; created_at: Date };
export type Missed = { since: Date; mark: string[]; marker: boolean };
/**
 * When the role last checked in during this stage entry (the newest `checkin` event, served or nothing due), and
 * how long after a checkin it is expected again: its cadence, or null when the cadence has no clock.
 */
export type Shown = { last: Date | null; everyMs: number | null; /** The `next_due` that checkin told the role, when it was answered nothing due. */ told?: Date | null };
/**
 * Whether a role has missed a run, from its runs of this stage entry (any order) and when it last checked in.
 * `mark`: ids of runs to mark `overdue`; `marker`: write one marker row. Null when it has missed nothing. Pure.
 */
export function missed(runs: readonly RoleRun[], enteredAt: Date, now: Date, daily: boolean, shown: Shown = { last: null, everyMs: null }): Missed | null {
  const t = now.getTime();
  const base = missedRun(runs, enteredAt, now, daily);
  const came = shown.last === null ? null : shown.last.getTime();
  // No checkin after the point the miss is counted from: the runs alone decide.
  if (base === null || came === null || came > t || came <= base.from) return base && { since: base.since, mark: base.mark, marker: base.marker };
  // The role came after that point, so it showed up. Told a later time than the run's own (the usage stop says the
  // next Monday), it is expected then, whatever its cadence, with the usual 2 hours.
  const told = shown.told ? shown.told.getTime() : null;
  if (told !== null && told > base.since.getTime()) {
    if (t - told <= OVERDUE_MS) return null;
    return { since: new Date(told), mark: base.mark, marker: !base.markers.some((m) => m >= told) };
  }
  // Else it is expected again one cadence later.
  if (shown.everyMs === null) return base.since.getTime() > came ? { since: base.since, mark: base.mark, marker: base.marker } : null;
  const expected = came + shown.everyMs;
  if (expected <= base.since.getTime()) return { since: base.since, mark: base.mark, marker: base.marker };
  if (t - expected <= OVERDUE_MS) return null;
  // One marker row for this gap: a second Chief checkin finds it and writes nothing more.
  return { since: new Date(expected), mark: base.mark, marker: !base.markers.some((m) => m >= expected) };
}

/** `missed` from the runs alone. `from`: a checkin after this time is the role showing up; `markers`: when each marked row says its run was due. Pure. */
function missedRun(runs: readonly RoleRun[], enteredAt: Date, now: Date, daily: boolean): (Missed & { from: number; markers: number[] }) | null {
  const t = now.getTime();
  const rows = runs.filter((r) => r.created_at.getTime() >= enteredAt.getTime() && r.created_at.getTime() <= t);
  const reported = rows.filter((r) => r.finished_at !== null && r.status !== 'overdue' && r.outcome !== SUPERSEDED).sort((a, b) => b.finished_at!.getTime() - a.finished_at!.getTime());
  const last = reported[0];
  const after = rows.filter((r) => r.finished_at === null && (!last || r.created_at.getTime() >= last.finished_at!.getTime()));
  // Already marked, and not reported since.
  const marked = after.filter((r) => r.status === 'overdue');
  // Case 2: opened more than 2 hours ago and never reported.
  const left = after.filter((r) => r.status === 'running' && r.started_at !== null && t - r.started_at.getTime() > OVERDUE_MS);
  const markers = marked.map((r) => (r.started_at ?? r.created_at).getTime());
  const since = [...markers, ...left.map((r) => (r.started_at ?? r.created_at).getTime())];
  if (since.length > 0) {
    const from = Math.min(...since);
    // The role has checked in since: a run it opened after the missed time is still inside its 2 hours.
    const back = after.some((r) => r.status === 'running' && r.started_at !== null && r.started_at.getTime() > from && t - r.started_at.getTime() <= OVERDUE_MS);
    return back ? null : { since: new Date(from), mark: left.map((r) => String(r.id)), marker: false, from: Math.max(...since), markers };
  }
  if (after.length > 0) return null;
  // Case 1: the last reported run's next_due is more than 2 hours past, and nothing came after it.
  if (last) return last.next_due !== null && t - last.next_due.getTime() > OVERDUE_MS ? { since: last.next_due, mark: [], marker: true, from: last.finished_at!.getTime(), markers } : null;
  // Case 3: a daily role with no run at all, 26 hours into the stage.
  return daily && rows.length === 0 && t - enteredAt.getTime() > NO_RUN_MS ? { since: enteredAt, mark: [], marker: true, from: enteredAt.getTime() - 1, markers } : null;
}

/** A time as checkin wrote it into an event: an ISO date and time, or nothing. */
const toldAt = (v: string | null): Date | null => {
  if (v === null || !/^\d{4}-\d{2}-\d{2}T/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
/**
 * When each role last checked in during this stage entry: its newest `checkin` event, served or nothing due, and
 * the `next_due` a nothing-due answer told it.
 */
async function lastCheckins(tx: postgres.TransactionSql, project: Project, now: Date): Promise<Map<string, { at: Date; told: Date | null }>> {
  const rows = await tx<{ role: string | null; at: Date; told: string | null }[]>`
    SELECT DISTINCT ON (payload->>'role') payload->>'role' AS role, created_at AS at, payload->>'next_due' AS told FROM brain_events
    WHERE project_id = ${project.id} AND type = 'checkin' AND created_at >= ${project.stage_entered_at} AND created_at <= ${now}
    ORDER BY payload->>'role', created_at DESC, id DESC`;
  return new Map(rows.flatMap((r) => (r.role === null ? [] : [[r.role, { at: r.at, told: toldAt(r.told) }] as [string, { at: Date; told: Date | null }]])));
}

/** The roles that missed a run, marked as found. Run on a Chief checkin, under the project's row lock. */
async function overdueRoles(tx: postgres.TransactionSql, project: Project, now: Date): Promise<Overdue[]> {
  const all = await tx<(RoleRun & { role: Role })[]>`
    SELECT id, role, step_id, status, outcome, started_at, finished_at, next_due, created_at FROM brain_runs
    WHERE project_id = ${project.id} AND role <> 'chief' AND created_at >= ${project.stage_entered_at}`;
  const came = await lastCheckins(tx, project, now);
  const out: Overdue[] = [];
  for (const role of ROLES) {
    if (role === 'chief' || stepsOf(project, role).length === 0) continue;
    // A role the usage rule stops has missed nothing.
    if (await usageStops(tx, project, role, now)) continue;
    const cadence = roleCadence(project.stage, role);
    const m = missed(all.filter((r) => r.role === role), project.stage_entered_at, now, cadence === 'daily', { last: came.get(role)?.at ?? null, everyMs: NEXT_DUE_MS[cadence] ?? null, told: came.get(role)?.told ?? null });
    if (!m) continue;
    if (m.mark.length > 0) await tx`UPDATE brain_runs SET status = 'overdue' WHERE project_id = ${project.id} AND id IN ${tx(m.mark)} AND status = 'running'`;
    if (m.marker)
      await tx`
        INSERT INTO brain_runs (project_id, role, step_id, status, started_at, playbook_version, created_at)
        VALUES (${project.id}, ${role}, NULL, 'overdue', ${m.since}, ${playbookVersion()}, ${now})`;
    out.push({ role, since: m.since.toISOString(), line: missedLine(role) });
  }
  return out;
}

const amount = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
/**
 * What reports said they cost. `rows`: each report's cost as the bot gave it and when it was reported; `run: true`
 * for a run's report, so one without a cost is counted. Sums the numeric `usd` and `minutes`; `grok_pct_after` is
 * the latest one given. Pure.
 */
export function costSummary(rows: readonly { cost: unknown; at: Date; run?: boolean }[]): CostSummary {
  let usd = 0;
  let minutes = 0;
  let pct: { at: number; value: number } | null = null;
  let without = 0;
  for (const r of rows) {
    const cost = r.cost !== null && typeof r.cost === 'object' && !Array.isArray(r.cost) ? (r.cost as Record<string, unknown>) : null;
    if (cost === null || Object.keys(cost).length === 0) {
      if (r.run) without++;
      continue;
    }
    usd += amount(cost.usd) ?? 0;
    minutes += amount(cost.minutes) ?? 0;
    const p = amount(cost.grok_pct_after);
    if (p !== null && p <= 100 && (pct === null || r.at.getTime() >= pct.at)) pct = { at: r.at.getTime(), value: p };
  }
  const round = (n: number) => Math.round(n * 10_000) / 10_000;
  return { usd: round(usd), minutes: round(minutes), grok_pct_after: pct?.value ?? null, runs_without_cost: without };
}

/** The project's cost since Monday 00:00 UTC: every reported run, and every report outside a step that gave one. */
async function costThisWeek(tx: postgres.TransactionSql, project: Project, now: Date): Promise<CostSummary> {
  const rows = await tx<{ cost: unknown; at: Date; run: boolean }[]>`
    SELECT cost, finished_at AS at, true AS run FROM brain_runs
    WHERE project_id = ${project.id} AND finished_at >= ${weekStart(now)} AND finished_at <= ${now} AND status IN ('done', 'failed') AND outcome IS DISTINCT FROM ${SUPERSEDED}
    UNION ALL
    SELECT payload->'cost', created_at, false FROM brain_events
    WHERE project_id = ${project.id} AND type = 'report' AND run_id IS NULL AND created_at >= ${weekStart(now)} AND created_at <= ${now}
    ORDER BY at`;
  return costSummary(rows);
}

/** The reply for a project, decided and written under its row lock. */
async function serve(tx: postgres.TransactionSql, project: Project, role: Role, now: Date, created: boolean, ideaIgnored: boolean = false): Promise<CheckinReply> {
  const steps = stepsOf(project, role);
  const runs = await runsFor(tx, project, role, now);
  const stopped = await usageStops(tx, project, role, now);
  const kind = intakeKind(project);
  const choice = choose(steps, runs, project.stage_entered_at, now, stopped, kind === null);
  const version = playbookVersion();
  const base = {
    project: { slug: project.slug, stage: project.stage, payment_tag: project.payment_tag, ...(kind === null ? {} : { kind }) },
    role,
    ...(created ? { created: true as const } : {}),
  };
  const rest = {
    pending_gates: await pendingGates(tx, project.id),
    blocked: choice.blocked,
    ...(role === 'chief' ? { overdue: await overdueRoles(tx, project, now), cost_this_week: await costThisWeek(tx, project, now) } : {}),
  };
  const lagging = role === 'chief' ? await rolesNotDone(tx, project) : [];
  // The lines a reply may add to `agent_note`, each one short: more is waiting, a held run, an idea not stored.
  const noted = (due: NextDue, ...lines: (string | false)[]): NextDue & { not_done?: string } => {
    const all = [due.agent_note, ...lines, ideaIgnored && IDEA_NOT_STORED].filter((l): l is string => typeof l === 'string' && l !== '');
    return { ...due, ...(all.length > 0 ? { agent_note: all.join(' ') } : {}), ...(lagging.length > 0 ? { not_done: notDoneLine(lagging) } : {}) };
  };
  const standing = [...standingText()];
  if (choice.kind === 'nothing') {
    // The role came and there was nothing for it: recorded, so a Chief checkin does not read it as a missed run.
    const since = new Date(now.getTime() - NOTHING_DUE_EVENT_MS);
    const recent = await tx`
      SELECT 1 FROM brain_events
      WHERE project_id = ${project.id} AND type = 'checkin' AND payload->>'role' = ${role} AND payload->'nothing_due' = 'true'::jsonb
        AND created_at > ${since} AND created_at <= ${now} LIMIT 1`;
    // No class yet: one report fixes it. The role is told what to send; an hour, so a bot that does not send it does not spin.
    const due: NextDue =
      choice.reason === NO_KIND_REASON
        ? { next_due: new Date(now.getTime() + HOUR).toISOString(), agent_note: NO_KIND_NOTE }
        : nextDue(project.stage, role, now, false, servableAt(steps, runs, project.stage_entered_at, now, stopped), // The usage stop keeps its own answer (the cadence, or the next Monday for a role with no clock).
          stopped ? null : dueAt(steps, runs, project.stage_entered_at, now, stopped, kind === null));
    if (recent.length === 0)
      await tx`
        INSERT INTO brain_events (project_id, run_id, type, state, source, payload, created_at)
        VALUES (${project.id}, NULL, 'checkin', 'done', 'trusted', ${tx.json({ role, nothing_due: true, reason: choice.reason, next_due: due.next_due, playbook_version: version })}, ${now})`;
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
      playbook_version: version,
      limits: limitsFor(project),
      ...noted(due),
      ...rest,
    };
  }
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
  // What waits behind this run: the choice again, with this run read as done.
  const opened = choice.kind === 'held' ? choice.run : null;
  const asDone: Run = { id: run_id, step_id, step_ids, status: 'done', outcome: 'done', started_at: opened?.started_at ?? now, finished_at: now, created_at: opened?.created_at ?? now };
  const after = [asDone, ...runs.filter((r) => String(r.id) !== run_id)];
  // With no class yet the step served is the classify step: its report brings the class, so the branch step behind it counts as waiting.
  const behind = choose(steps, after, project.stage_entered_at, now, stopped);
  const due = nextDue(project.stage, role, now, behind.kind === 'serve', servableAt(steps, after, project.stage_entered_at, now, stopped));
  const who = [...new Set(choice.steps.flatMap((s) => s.who ?? []))];
  return {
    ...base,
    ...(who.length > 0 ? { who: whoLine(who) } : {}),
    nothing_due: false,
    instruction: instructionFor(choice.steps, choice.routine),
    standing,
    reference: referenceFor(choice.steps),
    step_id,
    step_ids,
    run_id,
    already_running: choice.kind === 'held',
    playbook_version: version,
    limits: limitsFor(project),
    // A held run may be one whose report is still on its way: say so, in place of "check in again now".
    ...noted(choice.kind === 'held' ? { ...due, agent_note: undefined } : due, choice.kind === 'held' && HELD_NOTE),
    ...rest,
  };
}

/**
 * One role's checkin. `args` is the tool's input as the caller sent it. A Chief checkin that carries `idea` (the
 * founder's words, or "none") starts a project when the founder has no live one, or says `new_project: true`. With
 * `reference_for` it only reads: one step's text and its full reference.
 */
export async function checkin(ctx: CheckinContext, args: unknown, db: Db = sql()): Promise<CheckinReply | CheckinReference | CheckinRefusal> {
  const builderId = ctx.builderId;
  if (builderId === null) return signInRefusal(ctx, 'checkin');
  const parsed = CheckinInput.safeParse(args);
  if (!parsed.success) return badInput(inputDetail(parsed.error));
  const { role, project: named, idea, name, new_project, reference_for } = parsed.data;
  const result = await inTx(db, async (tx): Promise<CheckinReply | CheckinReference | CheckinRefusal | 'sign_in'> => {
    const starts = reference_for === undefined && named === undefined && role === 'chief' && idea !== undefined;
    const locked = await lockedProject(tx, builderId, 'checkin', (t) =>
      starts
        ? openProject(builderId, { idea, ...(name === undefined ? {} : { name }), ...(new_project === undefined ? {} : { new_project }) }, ctx.now, t)
        : resolveProject(builderId, named, t),
    );
    if (locked === 'sign_in' || 'refused' in locked) return locked;
    if (reference_for === undefined) return serve(tx, locked.project, role, ctx.now, locked.created, locked.ideaIgnored);
    const { slug, stage } = locked.project;
    const step = stepsOf(locked.project, role).find((s) => s.id === reference_for.trim().toLowerCase());
    if (!step) return refusal('no_step', NO_STEP_LINE, NO_STEP_NOTE);
    return { project: { slug, stage }, step_id: step.id, instruction: step.text, reference: referenceText(referencesForStep(step), REFERENCE_FOR_MAX) };
  });
  return result === 'sign_in' ? signInRefusal(ctx, 'checkin') : result;
}

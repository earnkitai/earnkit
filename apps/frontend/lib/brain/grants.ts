/**
 * Brain v2.2: the Grants lane joined to the project. EarnKit runs the existing program search (`find`, lib/v5) in
 * process for the founder's builder and keeps the top programs that fit on the project (`brain_projects.grants`), so
 * Chief needs no grant tool and no `day` call repeats the search. Only facts the catalog holds are kept: the id, the
 * title, the money line, the closing date and the gap `find` names. Nothing here changes `find` or `track`.
 */
import { sql, type Db } from '../v5/db';
import { find, type FindContext, type FindReply, type ProgramReply } from '../v5/find';
import { listOpenPrograms } from '../v5/programs';
import { getRecord } from '../v6/builders';
import type { BuilderRecord } from '../v6/record';
import { addDays, daysBetween } from './calendar';
import { INVISIBLE, PROGRAM_ID } from './guards';
import type { Project } from './projects';

/** One program as kept: catalog facts only. `closes` is a date, or absent for a rolling program. */
export type GrantProgram = { id: string; name: string; money: string; closes?: string; gap?: string };
/**
 * What the project keeps of the search. `on`: the date of the last search that answered. `tried`: the date of the
 * last try. `off`: why the lane is skipped (`no_project`: the grant record holds no project to search for), and
 * `said`: the date the brief said so ('' until then).
 */
export type GrantsKept = { on?: string; tried?: string; programs?: GrantProgram[]; off?: 'no_project'; said?: string };

export const NOT_IN_ORDER = 'this program is not in the grants order of this project';
export const PROGRAM_CLOSED = 'this program is no longer open in the catalog';
export const ONE_APPLICATION = 'this program already has an application';
/**
 * Why an application to `id` is not taken or not recorded as submitted, or null. The program must be one EarnKit's
 * own search kept for this project (so it is in the catalog, it fits, and it is no other founder's row), and it must
 * still be open in the catalog now. Reads only.
 */
export async function applicationProblem(project: { grants: GrantsKept }, id: string, now: Date, open: (now: Date) => Promise<{ id: string }[]> = listOpenPrograms): Promise<string | null> {
  if (!(project.grants?.programs ?? []).some((p) => p.id === id)) return NOT_IN_ORDER;
  return closedProblem(id, now, open);
}
/**
 * At the founder's tap: the draft was taken for a kept program, and a later search no longer keeps a program that
 * has an application, so only the catalog is asked. Reads only.
 */
export async function closedProblem(id: string, now: Date, open: (now: Date) => Promise<{ id: string }[]> = listOpenPrograms): Promise<string | null> {
  return (await open(now)).some((r) => r.id === id) ? null : PROGRAM_CLOSED;
}

/** Programs kept from one search, at most. */
export const GRANTS_MAX = 3;
/** The search runs again after this many days. */
export const GRANTS_EVERY_DAYS = 7;
/** A grant that closes within this many days is kept longer when usage is tight. */
export const GRANTS_DUE_DAYS = 7;
export const GRANTS_OFF_LINE = 'No grant programs are matched: the grant record has no project. Add one once and grants start.';
export const NAME_MAX = 60;
export const MONEY_MAX = 40;
export const GAP_MAX = 80;
/** The stages the lane runs in. */
const GRANT_STAGES: readonly string[] = ['validate', 'build', 'sell', 'deliver'];

/** The search as the lane calls it: `find` by default. */
export type GrantSearch = (ctx: FindContext, input: unknown) => Promise<FindReply | ProgramReply>;
/** How the search is made (tests): the search itself, or the readers `find` uses. */
export type GrantDeps = { find?: GrantSearch; gh?: typeof fetch; evidence?: FindContext['evidence'] };

/** Catalog text as kept: one line, no invisible or control characters, cut. Pure. */
const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '');
const slug = (v: string): string => v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * The project of the founder's grant record the search is for, as `find` takes it: the one whose id or name is the
 * brain project's slug or product name, else the only one. Null with none, with several and no match, or with one
 * `find` cannot search for (no code link and no description). Pure.
 */
export function searchInput(record: BuilderRecord, project: Pick<Project, 'slug' | 'product_name'>): { project: Record<string, unknown>; project_id: string } | null {
  const names = new Set([project.slug, slug(project.product_name ?? '')].filter((n) => n !== ''));
  const all = record.projects ?? [];
  const p = all.find((x) => names.has(x.id) || names.has(slug(x.name ?? ''))) ?? (all.length === 1 ? all[0] : undefined);
  const description = p?.description ?? p?.one_liner;
  if (!p || (!p.repo_url && !description)) return null;
  const given = { name: p.name ?? p.id, description, repo_url: p.repo_url ?? undefined, live_url: p.live_url, demo_url: p.demo_url, chains: p.chains_claimed && p.chains_claimed.length > 0 ? p.chains_claimed : undefined };
  return { project: Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)), project_id: p.id };
}

type Listed = { program_id?: unknown; title?: unknown; money?: unknown; closes_at?: unknown; in_person?: unknown; gap?: { what?: unknown } };
/**
 * The programs kept from a `find` reply: the ready ones (the agent's and the builder's to send), then the nearest
 * gaps, in the order `find` ranked them; none in person, none in `skip`; at most GRANTS_MAX. Each is the catalog's
 * id, title, money line and closing date, and the gap `find` named. Pure.
 */
export function programsOf(reply: unknown, skip: ReadonlySet<string> = new Set()): GrantProgram[] {
  const r = (reply ?? {}) as { ready?: Listed[]; you_send?: Listed[]; gaps?: Listed[] };
  const out: GrantProgram[] = [];
  for (const x of [...(r.ready ?? []), ...(r.you_send ?? []), ...(r.gaps ?? [])]) {
    const id = typeof x?.program_id === 'string' ? x.program_id : '';
    const name = line(x?.title, NAME_MAX);
    if (!PROGRAM_ID.test(id) || name === '' || x.in_person === true || skip.has(id) || out.some((o) => o.id === id)) continue;
    const closes = typeof x.closes_at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(x.closes_at) ? x.closes_at.slice(0, 10) : undefined;
    const gap = line(x.gap?.what, GAP_MAX);
    out.push({ id, name, money: line(x.money, MONEY_MAX), ...(closes ? { closes } : {}), ...(gap ? { gap } : {}) });
    if (out.length >= GRANTS_MAX) break;
  }
  return out;
}

/** The programs of this project that have an application: drafted and waiting, submitted, or skipped by the founder. Reads only. */
export async function appliedPrograms(db: Db, projectId: string): Promise<Set<string>> {
  const rows = await db<{ program: string | null }[]>`
    SELECT DISTINCT payload->>'program' AS program FROM brain_events
    WHERE project_id = ${projectId} AND type = 'send' AND payload->>'kind' = 'application' AND (state <> 'failed' OR payload->'skipped' = 'true'::jsonb)`;
  return new Set(rows.map((r) => r.program ?? ''));
}

/**
 * Runs the search when it is due and keeps the result on the project. Due: the project is past intake and not
 * stopped, nothing was tried on `today`, and the last search that answered is GRANTS_EVERY_DAYS old or there is none.
 * Called before the day's transaction, like the Stripe reads: a slow search never holds a row lock. A search that
 * fails keeps what was kept and is tried again on the next date. Writes only `brain_projects.grants`.
 */
export async function refreshGrants(project: Project, ctx: { installationId: number; builderId: number; now: Date; grants?: GrantDeps }, today: string, db: Db = sql()): Promise<void> {
  const kept = project.grants ?? {};
  if (!GRANT_STAGES.includes(project.stage) || kept.tried === today) return;
  if (kept.on !== undefined && daysBetween(kept.on, today) < GRANTS_EVERY_DAYS) return;
  const save = (next: GrantsKept) => db`UPDATE brain_projects SET grants = ${db.json(next as never)} WHERE id = ${project.id}`;
  const input = searchInput(await getRecord(ctx.builderId), project);
  if (input === null) return void (await save({ off: 'no_project', tried: today, said: kept.said ?? '' }));
  let reply: unknown;
  try {
    reply = await (ctx.grants?.find ?? find)({ installationId: ctx.installationId, builderId: ctx.builderId, now: ctx.now, ...(ctx.grants?.gh ? { gh: ctx.grants.gh } : {}), ...(ctx.grants?.evidence ? { evidence: ctx.grants.evidence } : {}) }, input);
  } catch {
    reply = null;
  }
  const answered = reply !== null && typeof reply === 'object' && Array.isArray((reply as { ready?: unknown }).ready);
  // No answer: what was kept stays, and the next date tries again.
  if (!answered) return void (await save({ ...kept, tried: today }));
  await save({ on: today, tried: today, programs: programsOf(reply, await appliedPrograms(db, project.id)) });
}

/**
 * What the Grants order reads: the kept programs still to apply to (open in the catalog now, not past their closing
 * date, with no application), the date of the search, whether one closes within GRANTS_DUE_DAYS, and whether the
 * order already has a done result since the search. The catalog is read only while programs are kept and the order
 * is not done.
 */
export type GrantFacts = { programs: GrantProgram[]; asOf?: string; closingSoon: boolean; done: boolean };
export async function grantFacts(db: Db, project: Project, today: string, now: Date, open: (now: Date) => Promise<{ id: string }[]> = listOpenPrograms): Promise<GrantFacts> {
  const kept = project.grants ?? {};
  const none: GrantFacts = { programs: [], closingSoon: false, done: false };
  if (!kept.on || !kept.programs || kept.programs.length === 0) return none;
  const done = (await db`
    SELECT 1 FROM brain_runs WHERE project_id = ${project.id} AND step_id = 'grants-apply' AND status = 'done' AND COALESCE(outcome, 'done') <> 'blocked' AND day >= ${kept.on}::date LIMIT 1`).length > 0;
  if (done) return { ...none, asOf: kept.on, done: true };
  const applied = await appliedPrograms(db, project.id);
  const live = new Set((await open(now)).map((r) => r.id));
  const programs = kept.programs.filter((p) => live.has(p.id) && !applied.has(p.id) && (p.closes === undefined || p.closes >= today));
  const soon = addDays(today, GRANTS_DUE_DAYS);
  return { programs, asOf: kept.on, closingSoon: programs.some((p) => p.closes !== undefined && p.closes <= soon), done: false };
}

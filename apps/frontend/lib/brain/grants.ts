/**
 * Brain v2.2: the Grants lane joined to the project. EarnKit runs the existing program search (`find`, lib/v5) in
 * process for the founder's builder and keeps the top programs that fit on the project (`brain_projects.grants`), so
 * Chief needs no grant tool and no `day` call repeats the search. Only facts the catalog holds are kept: the id, the
 * title, the money line, the closing date and the gap `find` names. Nothing here changes `find` or `track`.
 */
import { sql, type Db } from '../v5/db';
import { evaluate } from '../v5/eligibility';
import { parseProject } from '../v5/project-input';
import { listOpenPrograms } from '../v5/programs';
import { moneyAt, moneyOf as tileMoney } from '../v5/programs-read';
import { rankGaps, rankReady } from '../v5/rank';
import { repoFacts } from '../v5/repo-facts';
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

/** What a search answers with: the programs that fit, ready ones first, each with the catalog's own fields. */
export type Found = { ready: Listed[]; gaps: Listed[] };
/** The search as the lane calls it. `input` is `searchInput`'s. */
export type GrantSearch = (ctx: { now: Date; gh?: typeof fetch }, input: { project: Record<string, unknown>; project_id: string }) => Promise<Found>;
/** How the search is made (tests): the search itself, the reader of the public code, the founder's record, the time it may take. */
export type GrantDeps = { find?: GrantSearch; gh?: typeof fetch; record?: (builderId: number) => Promise<BuilderRecord>; timeoutMs?: number };
/** A search that takes longer is left: the lane says nothing and tries again on the next date. */
export const SEARCH_TIMEOUT_MS = 4000;

/**
 * The search. It reads and writes nothing of the grant product's own state: no find is stamped, no report saved,
 * no claim touched. The open catalog (`listOpenPrograms`), the project's public code facts (`repoFacts`, which keeps
 * its own read cache), each program judged (`evaluate`) and ranked as `find` ranks (`rankReady`, `rankGaps`).
 * `find` itself is not called and not changed.
 */
export const searchPrograms: GrantSearch = async (ctx, input) => {
  const parsed = parseProject(input.project, ctx.now);
  if (!parsed.ok) return { ready: [], gaps: [] };
  const project = parsed.project;
  const open = await listOpenPrograms(ctx.now);
  const facts = await repoFacts(project, { gh: ctx.gh, now: ctx.now });
  const byId = new Map(open.map((r) => [r.id, r]));
  const verdicts = open.map((r) => evaluate(r, facts, new Set(), ctx.now));
  const mainnets = new Set(facts.chains.filter((c) => c.mainnet).map((c) => c.chain));
  const chains = [...new Set([...(project.chains ?? []).map((c) => c.chain), ...facts.chains.map((c) => c.chain)])];
  const row = (v: (typeof verdicts)[number]): Listed => {
    const f = byId.get(v.program_id)!.file;
    const gap = v.gaps.find((g) => g.kind !== 'rule') ?? v.gaps[0];
    return { program_id: v.program_id, title: f.title, money: moneyAt(tileMoney(f), 'mid'), closes_at: f.ends_at, in_person: f.in_person, ...(gap ? { gap: { what: gap.what } } : {}) };
  };
  return {
    ready: rankReady(verdicts.filter((v) => v.status === 'ready'), byId).map(row),
    gaps: rankGaps(verdicts.filter((v) => v.status === 'gap'), byId, mainnets, project.chains?.[0]?.chain, chains).map(row),
  };
};

/** Catalog text as kept: one line, no invisible or control characters, cut. Pure. */
const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '');
const slug = (v: string): string => v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * The project of the founder's grant record the search is for, as `find` takes it: the one whose id or name is the
 * brain project's slug or product name. Null with no such project, or with one
 * `find` cannot search for (no code link and no description). Pure.
 */
export function searchInput(record: BuilderRecord, project: Pick<Project, 'slug' | 'product_name'>): { project: Record<string, unknown>; project_id: string } | null {
  const names = new Set([project.slug, slug(project.product_name ?? '')].filter((n) => n !== ''));
  const all = record.projects ?? [];
  const p = all.find((x) => names.has(x.id) || names.has(slug(x.name ?? '')));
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
  const r = (reply ?? {}) as { ready?: Listed[]; gaps?: Listed[] };
  const out: GrantProgram[] = [];
  for (const x of [...(r.ready ?? []), ...(r.gaps ?? [])]) {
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

/**
 * The programs the founder has an application for, in any of his projects: drafted and waiting, submitted, or skipped
 * by him. One application per program per founder. Reads only.
 */
export async function appliedPrograms(db: Db, builderId: number): Promise<Set<string>> {
  const rows = await db<{ program: string | null }[]>`
    SELECT DISTINCT e.payload->>'program' AS program FROM brain_events e JOIN brain_projects p ON p.id = e.project_id
    WHERE p.builder_id = ${builderId} AND e.type = 'send' AND e.payload->>'kind' = 'application' AND (e.state <> 'failed' OR e.payload->'skipped' = 'true'::jsonb)`;
  return new Set(rows.map((r) => r.program ?? ''));
}

/**
 * Runs the search when it is due and keeps the result on the project. Called before the day's transaction, like the
 * Stripe reads: a slow search never holds a row lock. The try is claimed first, in one statement, so parallel `day`
 * calls run one search on a date. Due: past intake and not stopped, and the last search that answered is
 * GRANTS_EVERY_DAYS old or there is none. The record read and the search run under one timeout and one catch: a
 * failure or a slow search never fails `day`, keeps what was kept, and is tried again on the next date. Writes only
 * `brain_projects.grants`.
 */
export async function refreshGrants(project: Project, ctx: { builderId: number; now: Date; grants?: GrantDeps }, today: string, db: Db = sql()): Promise<void> {
  if (!GRANT_STAGES.includes(project.stage)) return;
  const was = project.grants ?? {};
  if (was.tried === today || (was.on !== undefined && daysBetween(was.on, today) < GRANTS_EVERY_DAYS)) return;
  const [claimed] = await db<{ grants: GrantsKept }[]>`
    UPDATE brain_projects SET grants = grants || ${db.json({ tried: today } as never)}
    WHERE id = ${project.id} AND grants->>'tried' IS DISTINCT FROM ${today} RETURNING grants`;
  if (!claimed) return;
  const kept = claimed.grants;
  const save = (next: GrantsKept) => db`UPDATE brain_projects SET grants = ${db.json(next as never)} WHERE id = ${project.id}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = (async (): Promise<GrantsKept | null> => {
      const input = searchInput(await (ctx.grants?.record ?? getRecord)(ctx.builderId), project);
      if (input === null) return { off: 'no_project', tried: today, said: kept.said ?? '' };
      const reply = await (ctx.grants?.find ?? searchPrograms)({ now: ctx.now, ...(ctx.grants?.gh ? { gh: ctx.grants.gh } : {}) }, input);
      if (reply === null || typeof reply !== 'object' || !Array.isArray(reply.ready)) return null;
      return { on: today, tried: today, programs: programsOf(reply, await appliedPrograms(db, ctx.builderId)) };
    })();
    // A search left behind may still fail later: that is not this call's error.
    work.catch(() => undefined);
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ctx.grants?.timeoutMs ?? SEARCH_TIMEOUT_MS); });
    const next = await Promise.race([work, late]);
    if (next !== null) await save(next);
  } catch {
    // No answer: what was kept stays, and the next date tries again.
  } finally {
    clearTimeout(timer);
  }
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
  const applied = await appliedPrograms(db, project.builder_id);
  const live = new Set((await open(now)).map((r) => r.id));
  const programs = kept.programs.filter((p) => live.has(p.id) && !applied.has(p.id) && (p.closes === undefined || p.closes >= today));
  const soon = addDays(today, GRANTS_DUE_DAYS);
  return { programs, asOf: kept.on, closingSoon: programs.some((p) => p.closes !== undefined && p.closes <= soon), done: false };
}

/**
 * v3.8 G-B C (`track_v2` on, signed in): which project a track row is filed under. G-B filed EarnKit's build briefs
 * under Pip & Crew because that was the last find's project, two skips under a repo the builder had only looked up,
 * and refused the record's own project ids. The order:
 *
 * 1. The project passed, or `project_id`: a record project's id (any case) or its name folded to a slug.
 * 2. The program's one existing row for this owner, whatever its project (a result, a re-mark, an interview).
 * 3. The record's only project.
 * 4. With no record project: the last find's project, unless it is a repo the builder has no tie to.
 *
 * Anything else is ambiguous and refused, naming the choices; the last find is never a guess between projects.
 */
import { sql } from './db';
import { repoKeyOf } from './ledger';
import { nameKeyOf, projectKeyOf } from './project-input';
import type { BuilderRecord } from '../v6/record';

type RecordProject = BuilderRecord['projects'][number];

/** A slug of a name ("Pip & Crew" reads pip-and-crew), so an agent's slug finds the record project. Pure. */
export const slugOf = (s: string): string =>
  s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** The record project an id names: its id in any case, else its name's slug. Pure. */
export function recordProjectOf(record: BuilderRecord, id: string): RecordProject | null {
  const want = id.trim().toLowerCase();
  return record.projects.find((p) => p.id === want) ?? record.projects.find((p) => p.name && slugOf(p.name) === slugOf(id)) ?? null;
}

/** A record project's ledger key: its repo or site key, else its name, else its id as a name. Pure. */
export const recordProjectKey = (p: RecordProject): string => projectKeyOf(p) || nameKeyOf({ name: p.name ?? p.id });

/** The record's projects, as the choices a refusal names: "earnkit (EarnKit), pip-and-crew (Pip & Crew)". Pure. */
export const choicesOf = (record: BuilderRecord): string =>
  record.projects.map((p) => (p.name && p.name !== p.id ? `${p.id} (${p.name})` : p.id)).join(', ');

export const UNKNOWN_PROJECT = (id: string, record: BuilderRecord): string =>
  record.projects.length > 0
    ? `Nothing was recorded. project_id ${id} is not one of the builder's projects: pass one of ${choicesOf(record)}.`
    : `Nothing was recorded. project_id ${id} is not known: the record has no projects. Save the project with record set, or pass project with its name.`;
export const WHICH_PROJECT = (record: BuilderRecord): string =>
  `Nothing was recorded. The builder has ${record.projects.length} projects and this call names none: pass project_id, one of ${choicesOf(record)}.`;
export const LOOKED_UP_REPO = (key: string): string =>
  `Nothing was recorded. The last find was about ${key.replace(/^https:\/\//, '')}, which is not shown to be the builder's: pass project with the builder's own project name or repo.`;

export type Pick = { key: string; projectId?: string } | { refuse: string } | null;

/**
 * The project key for a signed-in track call that passed no project, or a refusal; null to keep track's own
 * reading (a project passed). `tied`: whether a repo key is shown to be the builder's.
 */
export async function pickProject(o: {
  owner: string; programId: string; record: BuilderRecord; project?: { name?: string; repo_url?: string | null; live_url?: string | null } | undefined;
  projectId?: string; lastKey: string; tied: (key: string) => Promise<boolean>;
}): Promise<Pick> {
  if (projectKeyOf(o.project as never)) return null;
  if (o.projectId !== undefined) {
    const p = recordProjectOf(o.record, o.projectId);
    return p ? { key: recordProjectKey(p), projectId: p.id } : { refuse: UNKNOWN_PROJECT(o.projectId, o.record) };
  }
  const rows = await sql()<{ k: string }[]>`SELECT DISTINCT COALESCE(project_id, '') AS k FROM applications WHERE owner = ${o.owner} AND program_id = ${o.programId}`;
  if (rows.length === 1 && rows[0].k) return { key: rows[0].k };
  if (o.record.projects.length === 1) return { key: recordProjectKey(o.record.projects[0]), projectId: o.record.projects[0].id };
  if (o.record.projects.length > 1) return { refuse: WHICH_PROJECT(o.record) };
  if (o.lastKey && repoKeyOf(o.lastKey) && !(await o.tied(o.lastKey))) return { refuse: LOOKED_UP_REPO(o.lastKey) };
  return null;
}

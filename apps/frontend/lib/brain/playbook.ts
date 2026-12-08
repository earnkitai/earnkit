/**
 * Brain v1 A2: the playbook loader. Reads the repo copy in lib/brain/playbook/ (markdown, v0.6) and serves the
 * numbered steps under each `### <stage> · <Role>` heading, merged across files in the order the README table
 * "Which file answers which role in which stage" gives. Each step's first line ends with a fixed tag: `{#id}` is
 * done once, `{#id daily}` and `{#id weekly}` repeat. The id never changes when steps are added or moved. The parser
 * is pure (`parsePlaybook` over file texts); `loadPlaybook` reads the files once at first use.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const STAGES = ['discover', 'intake', 'validate', 'build', 'sell', 'deliver', 'killed'] as const;
export type Stage = (typeof STAGES)[number];
export const ROLES = ['chief', 'researcher', 'cto', 'growth', 'cfo'] as const;
export type Role = (typeof ROLES)[number];
export const CADENCES = ['once', 'daily', 'weekly'] as const;
export type Cadence = (typeof CADENCES)[number];

export type PlaybookStep = {
  /** Fixed for good and unique across the whole playbook. */
  id: string;
  cadence: Cadence;
  /** The step as the bot reads it: no number, no tag, its sub-points kept. */
  text: string;
  /** The file it came from, for example `sell.md`. */
  file: string;
};

export type Playbook = {
  /** The one global version, from README.md's title, for example "0.6". */
  version: string;
  /** The lines of `### all roles · every run`: returned with every step, never served as steps. */
  standing: string[];
  /** Every stage and role has an entry; an empty list means the playbook gives that role no steps there. */
  steps: Record<Stage, Record<Role, PlaybookStep[]>>;
};

/** The caller named a stage or role the playbook does not have. Safe to show: it carries only the allowed names. */
export class PlaybookInputError extends Error {
  constructor(
    readonly field: 'stage' | 'role',
    message: string,
  ) {
    super(message);
    this.name = 'PlaybookInputError';
  }
}

/** The playbook files themselves are wrong (a step with no tag, a repeated id, a heading the README does not list). */
export class PlaybookFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaybookFormatError';
  }
}

export const isStage = (v: unknown): v is Stage => typeof v === 'string' && (STAGES as readonly string[]).includes(v);
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

/** Files in the folder that are about the playbook, not part of it. */
const NOT_STEPS = new Set(['README.md', 'TAGS.md']);
const README_TABLE = 'Which file answers which role in which stage';
const STANDING_HEADING = 'all roles · every run';

const HEADING = /^#{1,6}\s+(.*\S)\s*$/;
const STEP_HEADING = /^###\s+(.+?)\s+·\s+(.+?)\s*$/;
const NUMBERED = /^\d+\.\s+(.*)$/;
const TAG = /\s*\{#([a-z0-9]+(?:-[a-z0-9]+)*)(?:\s+(daily|weekly))?\}\s*$/;

type Section = { stage: Stage; role: Role; steps: PlaybookStep[] };
type FileParse = { sections: Section[]; standing: string[] };

const cells = (row: string): string[] =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

/** "v0.6" in the README's first heading. */
function parseVersion(readme: string): string {
  const title = readme.split('\n').find((l) => l.startsWith('# ')) ?? '';
  const m = /\(v(\d+(?:\.\d+)+)\b/.exec(title);
  if (!m) throw new PlaybookFormatError('README.md: the title has no version like (v0.6, ...).');
  return m[1];
}

/** The README table: for every stage and role, the files that answer it, in order. "–" is an explicit none. */
function parseOrder(readme: string): Record<Stage, Record<Role, string[]>> {
  const lines = readme.split('\n');
  const at = lines.findIndex((l) => HEADING.exec(l)?.[1] === README_TABLE);
  if (at < 0) throw new PlaybookFormatError(`README.md: no "${README_TABLE}" section.`);
  const rows: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (HEADING.test(line)) break;
    if (line.trim().startsWith('|')) rows.push(line);
    else if (rows.length) break;
  }
  if (rows.length < 3) throw new PlaybookFormatError(`README.md: the "${README_TABLE}" table is missing.`);
  const header = cells(rows[0])
    .slice(1)
    .map((c) => c.replace(/`/g, '').toLowerCase());
  for (const h of header) if (!isStage(h)) throw new PlaybookFormatError(`README.md: the table has an unknown stage "${h}".`);
  const order = {} as Record<Stage, Record<Role, string[]>>;
  for (const stage of STAGES) order[stage] = {} as Record<Role, string[]>;
  for (const row of rows.slice(2)) {
    const [first, ...rest] = cells(row);
    const role = first.replace(/\*/g, '').toLowerCase();
    if (!isRole(role)) throw new PlaybookFormatError(`README.md: the table has an unknown role "${role}".`);
    header.forEach((stage, i) => {
      const cell = (rest[i] ?? '').replace(/\([^)]*\)/g, '').trim();
      if (!cell) throw new PlaybookFormatError(`README.md: the table has an empty cell for ${stage} · ${role}. Write "–" for none.`);
      order[stage as Stage][role] = /^[–-]$/.test(cell)
        ? []
        : cell
            .split(',')
            .map((f) => f.trim())
            .filter(Boolean)
            .map((f) => `${f}.md`);
    });
  }
  for (const stage of STAGES)
    for (const role of ROLES)
      if (!order[stage][role]) throw new PlaybookFormatError(`README.md: the table has no answer for ${stage} · ${role}. Write "–" for none.`);
  return order;
}

/** One file's step sections and standing lines. A numbered step with no tag at the end of its first line is an error. */
function parseFile(file: string, text: string): FileParse {
  const sections: Section[] = [];
  const standing: string[] = [];
  let section: Section | null = null;
  let inStanding = false;
  let step: PlaybookStep | null = null;
  text.split('\n').forEach((line, i) => {
    const where = `${file}:${i + 1}`;
    if (HEADING.test(line)) {
      section = null;
      inStanding = false;
      step = null;
      const m = STEP_HEADING.exec(line);
      if (!m) return;
      if (`${m[1]} · ${m[2]}`.toLowerCase() === STANDING_HEADING) {
        inStanding = true;
        return;
      }
      const stage = m[1].replace(/`/g, '').toLowerCase();
      const role = m[2].toLowerCase();
      if (!isStage(stage)) throw new PlaybookFormatError(`${where}: unknown stage "${m[1]}" in a step heading.`);
      if (!isRole(role)) throw new PlaybookFormatError(`${where}: unknown role "${m[2]}" in a step heading.`);
      section = { stage, role, steps: [] };
      sections.push(section);
      return;
    }
    const numbered = NUMBERED.exec(line);
    if (inStanding) {
      if (!numbered) return;
      if (numbered[1].includes('{#')) throw new PlaybookFormatError(`${where}: standing text carries no tag.`);
      standing.push(numbered[1].trim());
      return;
    }
    if (!section) return;
    if (numbered) {
      const tag = TAG.exec(numbered[1]);
      if (!tag) throw new PlaybookFormatError(`${where}: this step has no tag. End its first line with {#id}, {#id daily} or {#id weekly}.`);
      const body = numbered[1].slice(0, tag.index).trim();
      if (!body) throw new PlaybookFormatError(`${where}: this step has a tag and no text.`);
      if (body.includes('{#')) throw new PlaybookFormatError(`${where}: this step has more than one tag.`);
      step = { id: tag[1], cadence: (tag[2] as Cadence | undefined) ?? 'once', text: body, file };
      section.steps.push(step);
      return;
    }
    // An indented line under a step is one of its sub-points; anything else ends the step.
    if (step && /^\s+\S/.test(line)) {
      if (line.includes('{#')) throw new PlaybookFormatError(`${where}: a sub-point carries no tag; the tag goes on the step's first line.`);
      step.text += `\n${line.trimEnd()}`;
    } else if (line.trim()) step = null;
  });
  return { sections, standing };
}

/** The whole playbook from its file texts (name -> markdown). Pure: tests hand it fixtures. */
export function parsePlaybook(files: Record<string, string>): Playbook {
  const readme = files['README.md'];
  if (readme === undefined) throw new PlaybookFormatError('README.md is missing.');
  const version = parseVersion(readme);
  const order = parseOrder(readme);
  const parsed = new Map<string, FileParse>();
  for (const name of Object.keys(files).sort()) if (!NOT_STEPS.has(name)) parsed.set(name, parseFile(name, files[name]));

  const seen = new Map<string, string>();
  for (const [name, { sections }] of parsed)
    for (const s of sections) {
      if (!order[s.stage][s.role].includes(name))
        throw new PlaybookFormatError(`${name}: has steps for ${s.stage} · ${s.role}, and the README table does not list this file there.`);
      for (const st of s.steps) {
        const first = seen.get(st.id);
        if (first) throw new PlaybookFormatError(`${name}: the step id "${st.id}" is already used in ${first}. Ids are unique across all files.`);
        seen.set(st.id, name);
      }
    }

  const steps = {} as Playbook['steps'];
  for (const stage of STAGES) {
    steps[stage] = {} as Record<Role, PlaybookStep[]>;
    for (const role of ROLES) {
      steps[stage][role] = order[stage][role].flatMap((name) => {
        const file = parsed.get(name);
        if (!file) throw new PlaybookFormatError(`README.md: the table names ${name} for ${stage} · ${role}, and there is no such file.`);
        return file.sections.filter((s) => s.stage === stage && s.role === role).flatMap((s) => s.steps);
      });
    }
  }
  return { version, standing: [...parsed.values()].flatMap((p) => p.standing), steps };
}

/** Where the playbook files are at run time: `next start` runs in apps/frontend, the tests at the repo root. The
 *  check is a run-time read: the ignore comment keeps the build's file tracing from taking in the whole project. */
export function findPlaybookDir(cwd = process.cwd()): string | null {
  for (const dir of [join(cwd, 'lib', 'brain', 'playbook'), join(cwd, 'apps', 'frontend', 'lib', 'brain', 'playbook')])
    if (existsSync(/*turbopackIgnore: true*/ join(dir, 'README.md'))) return dir;
  return null;
}

/** Every markdown file in a playbook folder, name -> text. */
export function readPlaybookFiles(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of readdirSync(/*turbopackIgnore: true*/ dir).sort())
    if (name.endsWith('.md')) files[name] = readFileSync(/*turbopackIgnore: true*/ join(dir, name), 'utf8');
  return files;
}

let cached: Playbook | null = null;

/** The repo's playbook, read and parsed once per process. */
export function loadPlaybook(): Playbook {
  if (cached) return cached;
  const dir = findPlaybookDir();
  if (!dir) throw new PlaybookFormatError('The playbook files are not on this server.');
  cached = parsePlaybook(readPlaybookFiles(dir));
  return cached;
}

/** The one global playbook version, for example "0.6". */
export const playbookVersion = (): string => loadPlaybook().version;

/** The standing lines for every run of every role. */
export const standingText = (): string[] => loadPlaybook().standing;

const asStage = (v: unknown): Stage => {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : v;
  if (!isStage(s)) throw new PlaybookInputError('stage', `Unknown stage. Use one of: ${STAGES.join(', ')}.`);
  return s;
};
const asRole = (v: unknown): Role => {
  const r = typeof v === 'string' ? v.trim().toLowerCase() : v;
  if (!isRole(r)) throw new PlaybookInputError('role', `Unknown role. Use one of: ${ROLES.join(', ')}.`);
  return r;
};

/**
 * The ordered steps for a role in a stage; an empty list when the playbook gives that role none there. Stage and
 * role match in any letter case. An unknown one throws PlaybookInputError, whose message is safe to show the caller.
 */
export function stepsFor(stage: string, role: string, playbook: Playbook = loadPlaybook()): PlaybookStep[] {
  return playbook.steps[asStage(stage)][asRole(role)];
}

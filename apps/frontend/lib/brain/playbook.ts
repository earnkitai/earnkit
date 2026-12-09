/**
 * Brain v1 A2: the playbook loader. Reads the repo copy in lib/brain/playbook/ (markdown, v0.6) and serves the
 * numbered steps under each `### <stage> · <Role>` heading, merged across files in the order the README table
 * "Which file answers which role in which stage" gives. Each step's first line ends with a fixed tag: `{#id}` is
 * done once, `{#id daily}` and `{#id weekly}` repeat. The id never changes when steps are added or moved. The text
 * outside the step sections is kept as reference text, and the README "Cadence" table is read as data. The parser
 * is pure (`parsePlaybook` over file texts) and strict: a tag or a step heading it cannot place is an error, never
 * a step dropped in silence. `loadPlaybook` reads the files once at first use; everything it returns is frozen.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const STAGES = ['discover', 'intake', 'validate', 'build', 'sell', 'deliver', 'killed'] as const;
export type Stage = (typeof STAGES)[number];
export const ROLES = ['chief', 'researcher', 'cto', 'growth', 'cfo'] as const;
export type Role = (typeof ROLES)[number];
export const CADENCES = ['once', 'daily', 'weekly'] as const;
export type Cadence = (typeof CADENCES)[number];
/** How often a role runs in a stage (the README "Cadence" table). `none` is the table's "–". */
export const RUN_CADENCES = ['daily', 'weekly', 'once', 'on_handoff', 'on_payment', 'none'] as const;
export type RunCadence = (typeof RUN_CADENCES)[number];

/** Brain v1.1: the class the Chief gives a founder's idea at intake. A step may apply to some classes only. */
export const KINDS = ['master_plan', 'vague', 'narrow'] as const;
export type Kind = (typeof KINDS)[number];
export const isKind = (v: unknown): v is Kind => typeof v === 'string' && (KINDS as readonly string[]).includes(v);

export type PlaybookStep = {
  /** Fixed for good and unique across the whole playbook. */
  id: string;
  cadence: Cadence;
  /** The step as the bot reads it: no number, no tag, its sub-points kept. */
  text: string;
  /** The file it came from, for example `sell.md`. */
  file: string;
  /** v1.1, tag word `only=`: the intake classes the step applies to. Absent: every project. */
  only?: readonly Kind[];
  /** v1.1, tag word `who=`: the other roles that do parts of the step. The role it is served to hands those over and waits. */
  who?: readonly Role[];
};

/** Whether a step applies to a project of this intake class. A step with `only` never applies while the class is unknown. Pure. */
export const appliesTo = (step: Pick<PlaybookStep, 'only'>, kind: Kind | null): boolean => !step.only || (kind !== null && step.only.includes(kind));

/** One stretch of a playbook file outside its step sections: a `##` section such as "Send math" or "Rules". */
export type ReferenceSection = {
  file: string;
  /** The heading as written, without its `#` marks. The text before a file's first section sits under its title. */
  heading: string;
  text: string;
};

export type Playbook = {
  /** The one global version, from README.md's title, for example "0.6". */
  readonly version: string;
  /** The lines of `### all roles · every run`: returned with every step, never served as steps. */
  readonly standing: readonly string[];
  /** Every stage and role has an entry; an empty list means the playbook gives that role no steps there. */
  readonly steps: Readonly<Record<Stage, Readonly<Record<Role, readonly Readonly<PlaybookStep>[]>>>>;
  /** Every playbook file's reference sections, in the file's order. README.md is included; TAGS.md is not. */
  readonly references: Readonly<Record<string, readonly Readonly<ReferenceSection>[]>>;
  /** The README "Cadence" table: how often each role runs in each stage. */
  readonly cadence: Readonly<Record<Stage, Readonly<Record<Role, RunCadence>>>>;
};

/** The caller named a stage, role or file the playbook does not have. Safe to show: it carries only the allowed names. */
export class PlaybookInputError extends Error {
  constructor(
    readonly field: 'stage' | 'role' | 'file',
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

/** Files in the folder that hold no steps: the README (tables and method) and the owner's review notes. */
const NOT_STEPS = new Set(['README.md', 'TAGS.md']);
/** Not playbook text at all: never parsed, never served. */
const NOT_PLAYBOOK = new Set(['TAGS.md']);
const README_TABLE = 'Which file answers which role in which stage';
const CADENCE_TABLE = 'Cadence';
/** The README sections a step gets when it names README.md or mentions an exit. */
const README_FOR_STEPS = ['Stages', 'Cadence', 'Honest limit'];

const HEADING = /^(#{1,6})\s+(.*\S)\s*$/;
/** A heading written with a hyphen in place of the dot: one word each side, as in "validate - Chief". */
const HYPHEN_HEADING = /^`?([A-Za-z]+)`?\s*[-–]\s*([A-Za-z]+)$/;
const STANDING = /^all roles\s*[·–-]\s*every run$/i;
const NUMBERED = /^\d+\.\s+(.*)$/;
const TAG = /\s*\{#([a-z0-9]+(?:-[a-z0-9]+)*)(?:\s+(daily|weekly))?((?:\s+(?:only|who)=[a-z_]+(?:,[a-z_]+)*)*)\}\s*$/;

type Section = { stage: Stage; role: Role; steps: PlaybookStep[] };
type FileParse = { sections: Section[]; standing: string[] };
type HeadingKind = { kind: 'step'; stage: Stage; role: Role } | { kind: 'standing' } | { kind: 'reference'; heading: string };

const linesOf = (text: string): string[] => text.split(/\r?\n/);

/**
 * What a heading line opens. `### <stage> · <Role>` opens a step section; at level 3 a hyphen or missing spaces
 * around the dot are accepted. The same shape at any other level is an error, so a mistyped heading never hides
 * its steps. Every other heading opens reference text.
 */
function classifyHeading(level: number, heading: string, where: string): HeadingKind {
  if (STANDING.test(heading)) {
    if (level !== 3) throw new PlaybookFormatError(`${where}: the standing text heading takes three # marks.`);
    return { kind: 'standing' };
  }
  let pair: [string, string] | null = null;
  if (heading.includes('·')) {
    const parts = heading.split('·').map((s) => s.trim());
    if (parts.length !== 2 || !parts[0] || !parts[1])
      throw new PlaybookFormatError(`${where}: a step heading reads "### <stage> · <Role>".`);
    pair = [parts[0], parts[1]];
  } else {
    const m = HYPHEN_HEADING.exec(heading);
    if (m && (isStage(m[1].toLowerCase()) || isRole(m[2].toLowerCase()))) pair = [m[1], m[2]];
  }
  if (!pair) return { kind: 'reference', heading };
  if (level !== 3)
    throw new PlaybookFormatError(`${where}: a step heading takes three # marks, as in "### validate · Chief". This one has ${level}.`);
  const stage = pair[0].replace(/`/g, '').toLowerCase();
  const role = pair[1].toLowerCase();
  if (!isStage(stage)) throw new PlaybookFormatError(`${where}: unknown stage "${pair[0]}" in a step heading.`);
  if (!isRole(role)) throw new PlaybookFormatError(`${where}: unknown role "${pair[1]}" in a step heading.`);
  return { kind: 'step', stage, role };
}

const cells = (row: string): string[] =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

/** "v0.6" in the README's first heading. */
function parseVersion(readme: string): string {
  const title = linesOf(readme).find((l) => l.startsWith('# ')) ?? '';
  const m = /\(v(\d+(?:\.\d+)+)\b/.exec(title);
  if (!m) throw new PlaybookFormatError('README.md: the title has no version like (v0.6, ...).');
  return m[1];
}

/** The rows of the table under the README heading that starts with `title`: its stage columns and one row per role. */
function readmeTable(readme: string, title: string): { stages: Stage[]; rows: Map<Role, string[]> } {
  const lines = linesOf(readme);
  const at = lines.findIndex((l) => {
    const h = HEADING.exec(l)?.[2];
    return h !== undefined && (h === title || h.startsWith(`${title} `));
  });
  if (at < 0) throw new PlaybookFormatError(`README.md: no "${title}" section.`);
  const raw: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (HEADING.test(line)) break;
    if (line.trim().startsWith('|')) raw.push(line);
    else if (raw.length) break;
  }
  if (raw.length < 3) throw new PlaybookFormatError(`README.md: the "${title}" table is missing.`);
  const stages = cells(raw[0])
    .slice(1)
    .map((c) => c.replace(/`/g, '').toLowerCase());
  for (const h of stages) if (!isStage(h)) throw new PlaybookFormatError(`README.md: the "${title}" table has an unknown stage "${h}".`);
  const rows = new Map<Role, string[]>();
  for (const row of raw.slice(2)) {
    const [first, ...rest] = cells(row);
    const role = first.replace(/\*/g, '').toLowerCase();
    if (!isRole(role)) throw new PlaybookFormatError(`README.md: the "${title}" table has an unknown role "${role}".`);
    rows.set(role, rest);
  }
  return { stages: stages as Stage[], rows };
}

const NONE_CELL = /^[–-]$/;

/** The README table: for every stage and role, the files that answer it, in order. "–" is an explicit none. */
function parseOrder(readme: string): Record<Stage, Record<Role, string[]>> {
  const { stages, rows } = readmeTable(readme, README_TABLE);
  const order = {} as Record<Stage, Record<Role, string[]>>;
  for (const stage of STAGES) order[stage] = {} as Record<Role, string[]>;
  for (const [role, rest] of rows)
    stages.forEach((stage, i) => {
      const cell = (rest[i] ?? '').replace(/\([^)]*\)/g, '').trim();
      if (!cell) throw new PlaybookFormatError(`README.md: the table has an empty cell for ${stage} · ${role}. Write "–" for none.`);
      order[stage][role] = NONE_CELL.test(cell)
        ? []
        : cell
            .split(',')
            .map((f) => f.trim())
            .filter(Boolean)
            .map((f) => `${f}.md`);
    });
  for (const stage of STAGES)
    for (const role of ROLES)
      if (!order[stage][role]) throw new PlaybookFormatError(`README.md: the table has no answer for ${stage} · ${role}. Write "–" for none.`);
  return order;
}

const CADENCE_WORD = /on handoff|on payment|daily|weekly|once/;

/** The README "Cadence" table as data. A cell is read by its first cadence word ("weekly books; credit scan once" is weekly). */
function parseCadence(readme: string): Record<Stage, Record<Role, RunCadence>> {
  const { stages, rows } = readmeTable(readme, CADENCE_TABLE);
  const cadence = {} as Record<Stage, Record<Role, RunCadence>>;
  for (const stage of STAGES) cadence[stage] = {} as Record<Role, RunCadence>;
  for (const [role, rest] of rows)
    stages.forEach((stage, i) => {
      const cell = (rest[i] ?? '').trim();
      const word = CADENCE_WORD.exec(cell)?.[0];
      if (NONE_CELL.test(cell)) cadence[stage][role] = 'none';
      else if (word) cadence[stage][role] = word.replace(' ', '_') as RunCadence;
      else throw new PlaybookFormatError(`README.md: the cadence table cell for ${stage} · ${role} names no cadence. Write "–" for none.`);
    });
  for (const stage of STAGES)
    for (const role of ROLES)
      if (!cadence[stage][role]) throw new PlaybookFormatError(`README.md: the cadence table has no answer for ${stage} · ${role}. Write "–" for none.`);
  return cadence;
}

/** The first line of a numbered step: its text and its tag. Each way the tag can be wrong has its own message. */
function parseStepLine(rest: string, file: string, where: string): PlaybookStep {
  const tag = TAG.exec(rest);
  if (!tag) {
    if (!rest.includes('{#'))
      throw new PlaybookFormatError(`${where}: this step has no tag. End its first line with {#id}, {#id daily} or {#id weekly}.`);
    if (/\{#[^}]*\}\s*\S/.test(rest))
      throw new PlaybookFormatError(`${where}: the tag is not at the end of the step's first line. Move it to the end.`);
    throw new PlaybookFormatError(
      `${where}: the tag is not valid. Use {#id}, {#id daily} or {#id weekly}; an id is lower-case letters, digits and hyphens. After it may come only=<classes> and who=<roles>, comma lists.`,
    );
  }
  const more: { only?: Kind[]; who?: Role[] } = {};
  for (const word of tag[3].trim().split(/\s+/).filter(Boolean)) {
    const [key, list] = word.split('=') as ['only' | 'who', string];
    const values = list.split(',');
    if (more[key]) throw new PlaybookFormatError(`${where}: the tag has ${key}= twice.`);
    if (key === 'only') {
      const bad = values.find((v) => !isKind(v));
      if (bad !== undefined) throw new PlaybookFormatError(`${where}: unknown class "${bad}" in only=. Use ${KINDS.join(', ')}.`);
      more.only = values as Kind[];
    } else {
      const bad = values.find((v) => !isRole(v));
      if (bad !== undefined) throw new PlaybookFormatError(`${where}: unknown role "${bad}" in who=. Use ${ROLES.join(', ')}.`);
      more.who = values as Role[];
    }
  }
  const body = rest.slice(0, tag.index).trim();
  if (!body) throw new PlaybookFormatError(`${where}: this step has a tag and no text.`);
  if (body.includes('{#')) throw new PlaybookFormatError(`${where}: this step has more than one tag.`);
  if (more.only && tag[2]) throw new PlaybookFormatError(`${where}: only= goes on a step done once, not a ${tag[2]} one.`);
  return { id: tag[1], cadence: (tag[2] as Cadence | undefined) ?? 'once', text: body, file, ...more };
}

/**
 * One file's step sections and standing lines. A numbered step with no tag at the end of its first line is an
 * error, and so is a tag anywhere else: a `{#` the parser did not take as a step's tag would be a step lost.
 */
function parseFile(file: string, text: string): FileParse {
  const sections: Section[] = [];
  const standing: string[] = [];
  let section: Section | null = null;
  let inStanding = false;
  let step: PlaybookStep | null = null;
  linesOf(text).forEach((line, i) => {
    const where = `${file}:${i + 1}`;
    const stray = () =>
      new PlaybookFormatError(`${where}: a tag sits outside a step. A tag ends the first line of a numbered step under "### <stage> · <Role>".`);
    const heading = HEADING.exec(line);
    if (heading) {
      section = null;
      inStanding = false;
      step = null;
      if (line.includes('{#')) throw stray();
      const kind = classifyHeading(heading[1].length, heading[2], where);
      if (kind.kind === 'standing') inStanding = true;
      else if (kind.kind === 'step') {
        section = { stage: kind.stage, role: kind.role, steps: [] };
        sections.push(section);
      }
      return;
    }
    const numbered = NUMBERED.exec(line);
    if (inStanding) {
      if (line.includes('{#')) throw new PlaybookFormatError(`${where}: standing text carries no tag.`);
      if (numbered) standing.push(numbered[1].trim());
      return;
    }
    if (!section) {
      if (line.includes('{#')) throw stray();
      return;
    }
    if (numbered) {
      step = parseStepLine(numbered[1], file, where);
      section.steps.push(step);
      return;
    }
    // An indented line under a step is one of its sub-points; anything else ends the step.
    if (step && /^\s+\S/.test(line)) {
      if (line.includes('{#')) throw new PlaybookFormatError(`${where}: a sub-point carries no tag; the tag goes on the step's first line.`);
      step.text += `\n${line.trimEnd()}`;
      return;
    }
    if (line.includes('{#')) throw stray();
    if (line.trim()) step = null;
  });
  return { sections, standing };
}

/** A file's reference sections: all of its text that is not inside a step section or the standing text. */
function parseReferences(file: string, text: string): ReferenceSection[] {
  const out: ReferenceSection[] = [];
  let open: { heading: string; lines: string[] } | null = null;
  const close = () => {
    const body = open?.lines.join('\n').trim();
    if (open && body) out.push({ file, heading: open.heading, text: body });
    open = null;
  };
  linesOf(text).forEach((line, i) => {
    const heading = HEADING.exec(line);
    if (!heading) {
      open?.lines.push(line.trimEnd());
      return;
    }
    close();
    const kind = classifyHeading(heading[1].length, heading[2], `${file}:${i + 1}`);
    if (kind.kind === 'reference') open = { heading: kind.heading, lines: [] };
  });
  close();
  return out;
}

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
};

/** The whole playbook from its file texts (name -> markdown). Pure: tests hand it fixtures. */
export function parsePlaybook(files: Record<string, string>): Playbook {
  const readme = files['README.md'];
  if (readme === undefined) throw new PlaybookFormatError('README.md is missing.');
  const version = parseVersion(readme);
  const order = parseOrder(readme);
  const cadence = parseCadence(readme);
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

  const steps = {} as Record<Stage, Record<Role, PlaybookStep[]>>;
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
  const references: Record<string, ReferenceSection[]> = {};
  for (const name of Object.keys(files).sort()) if (!NOT_PLAYBOOK.has(name)) references[name] = parseReferences(name, files[name]);
  return deepFreeze({ version, standing: [...parsed.values()].flatMap((p) => p.standing), steps, references, cadence });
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

/** The repo's playbook, read and parsed once per process. Frozen, so no caller can change what the next one reads. */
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
export const standingText = (): readonly string[] => loadPlaybook().standing;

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
export function stepsFor(stage: string, role: string, playbook: Playbook = loadPlaybook()): readonly Readonly<PlaybookStep>[] {
  return playbook.steps[asStage(stage)][asRole(role)];
}

/** How often a role runs in a stage, from the README "Cadence" table. `none`: the role has no run there. */
export function runCadence(stage: string, role: string, playbook: Playbook = loadPlaybook()): RunCadence {
  return playbook.cadence[asStage(stage)][asRole(role)];
}

/**
 * A playbook file's reference text: every section outside its step sections ("Send math", "Legal minimum", "Daily
 * brief", "Rules"), in the file's order. This is playbook text, so it may go in a checkin reply. A name that is not
 * a playbook file throws PlaybookInputError.
 */
export function referenceFor(file: string, playbook: Playbook = loadPlaybook()): readonly Readonly<ReferenceSection>[] {
  const sections = typeof file === 'string' && Object.hasOwn(playbook.references, file) ? playbook.references[file] : undefined;
  if (!sections) throw new PlaybookInputError('file', `Unknown playbook file. Use one of: ${Object.keys(playbook.references).join(', ')}.`);
  return sections;
}

/**
 * The reference text a step leans on: the sections of its own file, then those of each other playbook file its text
 * names ("(sell.md)"), in the order named. A step that names README.md or mentions an exit also gets the README's
 * Stages, Cadence and Honest limit sections. A file name the playbook does not have is ignored.
 */
export function referencesForStep(
  step: Pick<PlaybookStep, 'file' | 'text'>,
  playbook: Playbook = loadPlaybook(),
): readonly Readonly<ReferenceSection>[] {
  const has = (name: string) => name !== 'README.md' && Object.hasOwn(playbook.references, name);
  const names = [step.file, ...(step.text.match(/\b[a-z]+\.md\b/g) ?? [])].filter(has);
  const out = [...new Set(names)].flatMap((name) => playbook.references[name]);
  if (/\bREADME\.md\b/.test(step.text) || /\bexits?\b/i.test(step.text))
    out.push(
      ...(playbook.references['README.md'] ?? []).filter((s) => README_FOR_STEPS.some((h) => s.heading === h || s.heading.startsWith(`${h} `))),
    );
  return out;
}

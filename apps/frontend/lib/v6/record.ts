/**
 * The builder's record: one strict schema, a merge that drops a bad leaf (never the whole patch)
 * and stamps who set each path, approvals the builder grants on /me, the answer bank lookups and
 * what the record still lacks, in builder words. Pure; the row lives in builders.record.
 */
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { isKnownChain } from '../v5/chains';
import { flagOn } from '../v5/flags';
import { cleanProse, cleanText } from '../v5/controls';
import { githubRepoLink } from '../v5/project-input';
import { ANSWER_KINDS, PROGRAM_CATEGORIES, type AnswerKind, type FieldKind } from '../v5/program-file';
import { HOW_KNOWN, MAX_PROOF, PROOF_KINDS, proofId, type ProofItem } from './proof';

/** Each value once, in first order (F10, v6.1.12): the one de-duplication /me and the record tool share. Pure. */
export const onceEach = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

/**
 * One line as saved (v6.1.7 S4): tabs and line breaks become a plain space, every other control or format character
 * (bidi overrides, zero-width marks) is dropped, and runs of spaces collapse to one. Pure.
 */
export const cleanLine = (s: string): string => cleanText(s, Infinity);
/**
 * L35-15 (v6.1.17): every length here is in characters as people count them, code points, never UTF-16 units: zod 4's
 * string max counts code points (pinned in record.test.ts), so 1,996 emoji fit an answer of at most 2,000 characters.
 */
/** L45-19 (v6.1.19): the ISO 3166-1 alpha-2 codes (249), so a made-up code like ZZ is refused. */
const COUNTRY_CODES: ReadonlySet<string> = new Set([
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ', 'BA', 'BB',
  'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS', 'BT', 'BV', 'BW', 'BY',
  'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN', 'CO', 'CR', 'CU', 'CV', 'CW', 'CX',
  'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK',
  'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS',
  'GT', 'GU', 'GW', 'GY', 'HK', 'HM', 'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR',
  'IS', 'IT', 'JE', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ', 'LA',
  'LB', 'LC', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
  'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ', 'NA', 'NC', 'NE',
  'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM',
  'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW', 'SA', 'SB', 'SC', 'SD', 'SE', 'SG',
  'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF',
  'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'US', 'UY',
  'UZ', 'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA', 'ZM', 'ZW'
]);
const line = (max: number) => z.string().overwrite(cleanLine).max(max);
/** Prose keeps its line breaks; every other control or format character (NUL, bidi, zero-width) is dropped (L24-21). */
const prose = (max: number) => z.string().overwrite(cleanProse).max(max);
/** Task 11 fix round 1 (N3): a record link carrying a user name or password is refused, as a project link is dropped. */
const noUserInfo = (s: string) => {
  try {
    const u = new URL(s);
    return u.username === '' && u.password === '';
  } catch {
    return true;
  }
};
const https = line(500).pipe(z.url({ protocol: /^https$/ })).refine(noUserInfo, 'a link with no user name or password');
// L45-13 (v6.1.19): read as find reads a repo link (no scheme, SSH, a /tree/ path), so record keeps what find takes.
const githubRepo = z.string().overwrite(cleanLine).overwrite(githubRepoLink).max(300).regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/, 'must be an https://github.com/<owner>/<repo> link');
const email = line(200).pipe(z.email());
const isoDate = line(10).refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}, 'must be YYYY-MM-DD');
const iso = line(40).pipe(z.iso.datetime({ offset: true }));
function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * #159: a Telegram handle as typed ("@jenil04", "jenil04", "https://t.me/jenil04", telegram.me too) made bare: no
 * scheme, host, @, trailing slash or query. Anything else is left as given, for the schema to refuse. Pure.
 */
export const telegramHandle = (s: string): string =>
  s.trim().replace(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\//i, '').replace(/[?#].*$/, '').replace(/\/$/, '').replace(/^@/, '');
// Telegram's own rule: 5 to 32 letters, digits or underscores.
const telegram = z.string().overwrite(cleanLine).overwrite(telegramHandle).regex(/^[A-Za-z0-9_]{5,32}$/, 'a Telegram handle, like @name or https://t.me/name');

const Person = z.object({
  // v3.9.2: `website`, the builder's personal site (an https link, like linkedin).
  name: line(80), email, x: line(40), linkedin: https, website: https, telegram, location: line(80),
  timezone: line(64).refine(isTimeZone, 'must be an IANA time zone'), phone: line(30), bio: prose(280),
  technical: z.boolean(), based_country: line(2).regex(/^[A-Z]{2}$/, 'two capital letters, like US'),
}).partial().strip();
// L28-8, L28-9 (v6.1.16 Task 14): `full_time` and `link` (a profile link) for the team fields that ask them.
const TeamMember = z.object({
  name: line(80), role: line(80).optional(), github: line(40).optional(), x: line(40).optional(), email: email.optional(),
  full_time: z.boolean().optional(), link: https.optional(),
}).strip();
const Company = z.object({
  name: line(120), incorporated: z.boolean(), jurisdiction: line(80), raised_usd: z.number().min(0).max(1e9), raised_from: prose(280),
  stage: z.enum(['idea', 'building', 'pre_launch', 'launched']), launch_date: isoDate,
}).partial().strip();
export const Answer = z.object({
  text: prose(2000).min(1), short: line(280).optional(), written_by: z.enum(['builder', 'agent']), voice_notes: line(120).optional(),
}).strip();
export type Answer = z.infer<typeof Answer>;
const Answers = z.object(Object.fromEntries(ANSWER_KINDS.map((k) => [k, Answer.optional()])) as { [K in AnswerKind]: z.ZodOptional<typeof Answer> }).strip();
const Project = z.object({
  id: line(40).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be a lowercase slug'),
  name: line(80).optional(), one_liner: line(140).optional(), description: prose(600).optional(), goals: prose(600).optional(),
  repo_url: githubRepo.nullable().optional(), live_url: https.optional(), demo_url: https.optional(), category: line(40).optional(),
  // The bad one is named (v6.1.8 C53).
  // Each chain saved once, in first order, on every write path (F10, v6.1.12; final fix: the record tool too).
  chains_claimed: z.array(line(40).refine(isKnownChain, { error: (i) => `not a known chain: ${String(i.input)}` })).max(20).transform(onceEach).optional(),
  answers: Answers.prefault({}),
  /** EarnKit only (find): when the evidence was last read, the tier then and its verified usage line. */
  evidence_read_at: iso.optional(),
  // v6.1.16 Task 9 (controller ruling): `repo_url`, the repo the tier was read from, so a failed re-read keeps it only for that repo.
  last_tier: z.object({ tier: line(40), line: line(280), read_at: line(40), usage: line(280).optional(), repo_url: line(300).optional() }).strip().optional(),
  /** L28-6 (v6.1.16 Task 14): GitHub's id of the repo, kept with its link by find's read, so a rename keeps the project. */
  repo_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  /** L35-1 (v6.1.16.1 Task 2): EarnKit only: the builder's answer to the join question for this project's name and
   *  repo ('joined', or 'kept_apart' when another builder holds the repo), so it is never asked again. */
  join: z.enum(['joined', 'kept_apart']).optional(),
}).strip();
export type Project = z.infer<typeof Project>;
const Docs = z.object({
  resume_url: https.optional(), deck_url: https.optional(), founder_video_url: https.optional(), demo_video_url: https.optional(),
  other: z.array(z.object({ label: line(40), url: https }).strip()).max(10).default([]),
}).strip();
const Traction = z.object({
  line_pre_launch: line(280), waitlist: z.number().int().min(0).max(1e7), revenue_usd_claim: z.number().min(0).max(1e9), notes: prose(280),
}).partial().strip();
const Policy = z.object({
  auto_apply: z.boolean().default(false), max_per_night: z.number().int().min(1).max(20).default(5),
  categories: z.array(z.enum(PROGRAM_CATEGORIES)).max(PROGRAM_CATEGORIES.length).transform((c) => [...new Set(c)]).default([...PROGRAM_CATEGORIES]), max_ask_usd: z.number().min(0).optional(),
  never: z.array(line(100)).max(50).default([]), agent_may_submit: z.boolean().default(true),
  /** v3.8 E11: claims the builder never makes, one phrase each; the draft check refuses a draft holding one. */
  never_claim: z.array(line(140)).max(50).optional(),
}).strip();
/**
 * v3.9 proof-first (#159): one proof item (lib/v6/proof.ts). A link is required unless the builder stated it. The
 * schema ships with the flag off too, so a stored `proof` always reads; only writes are gated on `proof_first`.
 */
const ProofEntry = z.object({
  id: line(16).regex(/^[0-9a-f]{16}$/), kind: z.enum(PROOF_KINDS), claim: line(200).min(1),
  project_id: line(40).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be a lowercase slug').optional(), member: line(80).optional(),
  value: z.number().min(0).max(1e12).optional(), unit: line(40).optional(), as_of: isoDate.optional(), source_url: https.optional(),
  how_known: z.enum(HOW_KNOWN), set_at: line(40), checked_at: line(40).optional(),
}).strip().refine((p) => p.how_known === 'builder_stated' || p.source_url !== undefined, { message: 'needs a source_url (an https link)', path: ['source_url'] });
/** v3.9 proof-first: `v` as a stored proof item, or null when the record would not read it (EarnKit's own writes check first). Pure. */
export const parseProofItem = (v: unknown): ProofItem | null => {
  const r = ProofEntry.safeParse(v);
  return r.success ? r.data : null;
};
const LEAF_BLOCKS: Record<string, z.ZodObject> = { person: Person, company: Company, docs: Docs, traction: Traction, policy: Policy };
/** The schema of one editable leaf, by its /me path (an answer's is its text's), or null. Pure. */
export function fieldSchema(path: string): z.ZodType | null {
  const [block, a, b] = path.split('.');
  if (block === 'answers' || (block === 'projects' && b === 'answers')) return Answer.shape.text;
  // A team member's name or role, by its place in the list (v6.1.8 B19).
  if (block === 'team') return /^\d+$/.test(a ?? '') && (b === 'name' || b === 'role') ? TeamMember.shape.name : null;
  const shape: z.ZodRawShape | undefined = block === 'projects' ? Project.shape : LEAF_BLOCKS[block]?.shape;
  const key = block === 'projects' ? b : a;
  if (key !== undefined && EARNKIT_ONLY.has(key)) return null;
  return shape && key !== undefined && Object.hasOwn(shape, key) ? (shape[key] as z.ZodType) : null;
}
/** unapproved_at: when an agent's change dropped an approval the builder had given (v6.1.8 C48); cleared on approval. */
const Meta = z.object({ set_by: z.enum(['builder', 'agent']), set_at: line(40), approved_at: line(40).optional(), unapproved_at: line(40).optional() }).strip();
export type Meta = z.infer<typeof Meta>;

export const BuilderRecord = z.object({
  person: Person.prefault({}),
  team: z.array(TeamMember).max(10).default([]),
  company: Company.prefault({}),
  projects: z.array(Project).max(10).default([]),
  docs: Docs.prefault({}),
  traction: Traction.prefault({}),
  answers: Answers.prefault({}),
  policy: Policy.prefault({}),
  meta: z.record(line(200), Meta).default({}),
  /** v3.9 proof-first: traction and team proof, each with its link and how EarnKit knows it (lib/v6/proof.ts). */
  proof: z.array(ProofEntry).max(MAX_PROOF).default([]),
  /** v3.8 E12: the onboarding form's answers (lib/v6/consent.ts). EarnKit's own: written by /me/consent only, never by
   *  a patch (not a merge block, so an agent's `consent` is "not a field"). */
  consent: z.object({
    fill: z.boolean(), submit: z.boolean(), list: z.boolean(), corpus: z.boolean(), adult: z.boolean(),
    wallet: line(120).optional(), at: line(40), version: line(20), withdrawn_at: line(40).optional(),
  }).strip().optional(),
}).strip();
export type BuilderRecord = z.infer<typeof BuilderRecord>;
export const EMPTY_RECORD: BuilderRecord = BuilderRecord.parse({});

/** A stored row; `broken`: it did not parse and reads as EMPTY_RECORD (logged by builder id only), so it must not be saved over. */
export function readRecord(v: unknown, builderId?: number): { record: BuilderRecord; broken: boolean } {
  const r = BuilderRecord.safeParse(v ?? {});
  if (r.success) return { record: r.data, broken: false };
  console.error('[record] stored record does not parse; read as empty', builderId ?? 'unknown');
  return { record: structuredClone(EMPTY_RECORD), broken: true };
}

/** A stored row: an invalid value reads as EMPTY_RECORD. */
export const parseRecord = (v: unknown, builderId?: number): BuilderRecord => readRecord(v, builderId).record;

/** Paths a reviewer would read; an agent's change to one waits for the builder's approval on /me. */
export const APPROVABLE = (path: string): boolean =>
  /^answers\.[a-z_]+$/.test(path) || /^projects\.[^.]+\.answers\.[a-z_]+$/.test(path) || path === 'traction.line_pre_launch' || path === 'company.raised';

type By = 'builder' | 'agent';
type Merge = { record: BuilderRecord; problems: string[]; changed: string[] };
const isObj = (v: unknown): v is { [k: string]: unknown } => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A problem line, "<path>: <issue>", the path cut to 60 characters (a patch's keys are the agent's). */
const bad = (path: string, what: string) => `${path.slice(0, 60)}: ${what}`;
/** L45-6 (v6.1.19): the problem for a text value empty after cleaning. */
export const EMPTY = 'was empty';
const issue = (path: string, err: z.ZodError) => {
  const i = err.issues[0];
  return bad(i.path.length ? `${path}.${i.path.join('.')}` : path, i.message);
};
// Fix round 2 (C2): a project's GitHub repo id is EarnKit's own (find's read), never a patch's.
const EARNKIT_ONLY = new Set(['evidence_read_at', 'last_tier', 'repo_id', 'join']);
/**
 * L24-5 (v6.1.16 Task 11): whether `key` is one of `obj`'s own keys, never an inherited name (__proto__, constructor,
 * toString): every record reader and word lookup goes through it. Pure.
 */
export const allowedKey = (obj: object, key: string): boolean => Object.hasOwn(obj, key);
/** company.raised_usd and raised_from share one path. */
const metaPath = (path: string) => (path === 'company.raised_usd' || path === 'company.raised_from' ? 'company.raised' : path);

/** Merges one object block's keys into `cur` by its shape; null clears a key. Returns the changed leaf paths. */
function mergeFields(cur: { [k: string]: unknown }, patch: unknown, shape: z.ZodRawShape, prefix: string, problems: string[], skip: Set<string> = new Set()): string[] {
  if (!isObj(patch)) {
    problems.push(bad(prefix, 'not an object'));
    return [];
  }
  const changed: string[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const path = `${prefix}.${key}`;
    if (skip.has(key)) continue;
    if (EARNKIT_ONLY.has(key)) {
      problems.push(bad(path, 'set by EarnKit only'));
      continue;
    }
    // Own keys only: an inherited name (__proto__, constructor, toString) is not a field (security L1).
    const schema = allowedKey(shape, key) ? (shape[key] as z.ZodType) : undefined;
    if (!schema) {
      problems.push(bad(path, 'not a field'));
      continue;
    }
    // L45-6 (v6.1.19): text empty once hidden and control characters are gone is no value: refused, never stored over
    // what is kept (null is the clear).
    if (typeof value === 'string' && cleanLine(value) === '') {
      problems.push(bad(path, EMPTY));
      continue;
    }
    // L45-19 (v6.1.19): a country is one of the ISO 3166-1 codes; checked on a set only, so a stored record still reads.
    if (path === 'person.based_country' && typeof value === 'string' && /^[A-Z]{2}$/.test(cleanLine(value)) && !COUNTRY_CODES.has(cleanLine(value))) {
      problems.push(bad(path, 'not a country code'));
      continue;
    }
    let next: unknown;
    if (value === null && !schema.safeParse(null).success) next = undefined;
    else {
      const r = schema.safeParse(value);
      if (!r.success) {
        problems.push(issue(path, r.error));
        continue;
      }
      next = r.data;
    }
    if (isDeepStrictEqual(cur[key], next)) continue;
    if (next === undefined) delete cur[key];
    else cur[key] = next;
    changed.push(path);
  }
  return changed;
}

/** Merges an answers map; each answer is merged over the current one; written_by is `by` (a builder may pass either). */
function mergeAnswers(cur: { [k: string]: unknown }, patch: unknown, prefix: string, by: By, problems: string[]): string[] {
  if (!isObj(patch)) {
    problems.push(bad(prefix, 'not an object'));
    return [];
  }
  const changed: string[] = [];
  for (const [kind, value] of Object.entries(patch)) {
    const path = `${prefix}.${kind}`;
    if (!(ANSWER_KINDS as readonly string[]).includes(kind)) {
      problems.push(bad(path, 'not a field'));
      continue;
    }
    let next: Answer | undefined;
    if (value !== null) {
      if (!isObj(value)) {
        problems.push(bad(path, 'not an object'));
        continue;
      }
      const { short: oldShort, ...prev } = (cur[kind] ?? {}) as { [k: string]: unknown };
      // An agent's text is the agent's, whatever it claims; a builder may say either.
      const writtenBy = by === 'agent' || !('written_by' in value) ? by : value.written_by;
      // A new text drops the old short form unless a new one comes with it: the short is a cut of the text, and a
      // builder's edit on /me must leave no approved short behind (v6.1.8 B17). The agent redrafts it from the brief.
      const newText = 'text' in value && value.text !== prev.text;
      const r = Answer.safeParse({ ...prev, ...(newText || oldShort === undefined ? {} : { short: oldShort }), ...value, written_by: writtenBy });
      if (!r.success) {
        problems.push(issue(path, r.error));
        continue;
      }
      next = r.data;
    }
    if (isDeepStrictEqual(cur[kind], next)) continue;
    if (next === undefined) delete cur[kind];
    else cur[kind] = next;
    changed.push(path);
  }
  return changed;
}

function mergeProjects(rec: BuilderRecord, patch: unknown, by: By, problems: string[]): string[] {
  if (!Array.isArray(patch)) {
    problems.push(bad('projects', 'not a list'));
    return [];
  }
  const changed: string[] = [];
  const idSchema = Project.shape.id;
  for (const entry of patch) {
    if (!isObj(entry)) {
      problems.push(bad('projects', 'an entry is not an object'));
      continue;
    }
    const id = idSchema.safeParse(entry.id);
    if (!id.success) {
      problems.push(issue('projects.id', id.error));
      continue;
    }
    const prefix = `projects.${id.data}`;
    let project = rec.projects.find((p) => p.id === id.data);
    const isNew = !project;
    if (!project) {
      if (rec.projects.length >= 10) {
        problems.push(bad(prefix, 'at most 10 projects'));
        continue;
      }
      project = Project.parse({ id: id.data });
    }
    const fields = project as unknown as { [k: string]: unknown };
    const here = mergeFields(fields, entry, Project.shape, prefix, problems, new Set(['id', 'answers']));
    if ('answers' in entry) here.push(...mergeAnswers(project.answers as { [k: string]: unknown }, entry.answers, `${prefix}.answers`, by, problems));
    if (isNew) {
      rec.projects.push(project);
      here.unshift(prefix);
    }
    changed.push(...here);
  }
  return changed;
}

const BLOCKS = { person: Person, company: Company, docs: Docs, traction: Traction, policy: Policy } as const;

/**
 * v3.9 proof-first: upserts and removes proof items by id. A patch never sets `source_checked` and never replaces or
 * removes an item EarnKit checked; an agent's item is `agent_collected` (or `builder_stated` when the builder told it,
 * which needs no link), a builder's is `builder_stated`. The changed paths are `proof.<id>`.
 */
function mergeProof(rec: BuilderRecord, patch: unknown, by: By, now: Date, problems: string[]): string[] {
  if (!Array.isArray(patch)) {
    problems.push(bad('proof', 'not a list'));
    return [];
  }
  const changed: string[] = [];
  for (const entry of patch) {
    if (!isObj(entry)) {
      problems.push(bad('proof', 'an entry is not an object'));
      continue;
    }
    if (entry.how_known === 'source_checked') {
      problems.push(bad('proof.how_known', 'set by EarnKit only'));
      continue;
    }
    const { id: given, remove, how_known: said, set_at: _s, checked_at: _c, ...fields } = entry;
    const how: ProofItem['how_known'] = by === 'agent' && said !== 'builder_stated' ? 'agent_collected' : 'builder_stated';
    let item: ProofItem | null = null;
    if (remove !== true) {
      const r = ProofEntry.safeParse({ ...fields, id: '0'.repeat(16), how_known: how, set_at: now.toISOString() });
      if (!r.success) {
        problems.push(issue('proof', r.error));
        continue;
      }
      item = { ...r.data, id: proofId(r.data) };
    }
    const id = item?.id ?? (typeof given === 'string' ? given : proofId(fields as { kind: string }));
    const at = rec.proof.findIndex((p) => p.id === id);
    if (at >= 0 && rec.proof[at].how_known === 'source_checked') {
      problems.push(bad('proof.how_known', 'set by EarnKit only'));
      continue;
    }
    if (!item) {
      if (at < 0) problems.push(bad('proof', 'no such proof item'));
      else {
        rec.proof.splice(at, 1);
        changed.push(`proof.${id}`);
      }
      continue;
    }
    if (at >= 0) {
      const { set_at: _a, ...was } = rec.proof[at];
      const { set_at: _b, ...next } = item;
      if (isDeepStrictEqual(was, next)) continue;
      rec.proof[at] = item;
    } else if (rec.proof.length >= MAX_PROOF) {
      problems.push(bad('proof', `at most ${MAX_PROOF} proof items`));
      continue;
    } else rec.proof.push(item);
    changed.push(`proof.${id}`);
  }
  return changed;
}

/**
 * Deep-merges a patch into the record: objects merged, arrays replaced whole, projects merged by id.
 * Each changed path is stamped `{ set_by, set_at }`; an agent's change to an approvable path drops
 * its approval (a builder's keeps it); policy is the builder's only. Every bad leaf is dropped with a "<path>: <issue>" line.
 */
export function mergeRecord(current: BuilderRecord, patch: unknown, by: By, now: Date): Merge {
  const problems: string[] = [];
  if (!isObj(patch)) return { record: current, problems: ['set: not an object'], changed: [] };
  const rec = structuredClone(current);
  const leaves: string[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'meta' || key === 'evidence_read_at') problems.push(bad(key, 'set by EarnKit only'));
    // Standing approval and its limits are the builder's consent, given on /me only.
    else if (key === 'policy' && by === 'agent') problems.push(bad('policy', 'set by the builder on earnkit.com/me only'));
    else if (allowedKey(BLOCKS, key)) {
      const block = BLOCKS[key as keyof typeof BLOCKS];
      leaves.push(...mergeFields(rec[key as keyof typeof BLOCKS] as { [k: string]: unknown }, value, block.shape, key, problems));
    } else if (key === 'team') {
      const r = BuilderRecord.shape.team.safeParse(value);
      if (!r.success) problems.push(issue('team', r.error));
      else if (!isDeepStrictEqual(rec.team, r.data)) {
        rec.team = r.data;
        leaves.push('team');
      }
    } else if (key === 'answers') leaves.push(...mergeAnswers(rec.answers as { [k: string]: unknown }, value, 'answers', by, problems));
    else if (key === 'projects') leaves.push(...mergeProjects(rec, value, by, problems));
    else if (key === 'proof' && flagOn('proof_first')) leaves.push(...mergeProof(rec, value, by, now, problems));
    else problems.push(bad(key, 'not a field'));
  }
  // Defaults (policy) refill after a clear; every leaf was checked, so this parse holds.
  const out = BuilderRecord.safeParse(rec);
  if (!out.success) return { record: current, problems: [...problems, issue('set', out.error)], changed: [] };
  const record = out.data;
  // Compared after the fill, so a null sent to a field already at its default is no change.
  const changed = [...new Set(leaves.filter((p) => !isDeepStrictEqual(leafAt(current, p), leafAt(record, p))).map(metaPath))];
  for (const path of changed) {
    // A proof item carries its own stamp (how_known, set_at).
    if (path.startsWith('proof.')) continue;
    const prev = record.meta[path];
    const keep = by === 'builder' && prev?.approved_at ? { approved_at: prev.approved_at } : {};
    // An agent's change to an approved text: when the approval dropped, so the builder's other agents can say so (C48).
    const unapproved = by === 'agent' && APPROVABLE(path) && prev?.approved_at ? now.toISOString() : keep.approved_at ? undefined : prev?.unapproved_at;
    record.meta[path] = { set_by: by, set_at: now.toISOString(), ...keep, ...(unapproved ? { unapproved_at: unapproved } : {}) };
  }
  return { record: changed.length > 0 ? record : current, problems, changed };
}

/** The value at a leaf path as the merge names it (projects by id). */
function leafAt(record: BuilderRecord, path: string): unknown {
  const parts = path.split('.');
  let at: unknown = record;
  if (parts[0] === 'projects' || parts[0] === 'proof') {
    at = (parts[0] === 'proof' ? record.proof : record.projects).find((p) => p.id === parts[1]);
    parts.splice(0, 2);
  }
  for (const k of parts) at = isObj(at) ? at[k] : undefined;
  return at;
}

/** The value at an approvable path, or undefined. */
function valueAt(record: BuilderRecord, path: string): unknown {
  if (path === 'company.raised') return record.company.raised_usd ?? record.company.raised_from;
  if (path === 'traction.line_pre_launch') return record.traction.line_pre_launch;
  const a = /^answers\.([a-z_]+)$/.exec(path);
  if (a) return (record.answers as { [k: string]: unknown })[a[1]];
  const p = /^projects\.([^.]+)\.answers\.([a-z_]+)$/.exec(path);
  if (p) return (record.projects.find((x) => x.id === p[1])?.answers as { [k: string]: unknown } | undefined)?.[p[2]];
  return undefined;
}

/** Approves an approvable path that holds a value (only /me calls this); otherwise the record unchanged. */
export function approvePath(record: BuilderRecord, path: string, now: Date): BuilderRecord {
  if (!APPROVABLE(path) || valueAt(record, path) === undefined) return record;
  const { unapproved_at: _, ...prev } = record.meta[path] ?? { set_by: 'builder' as const, set_at: now.toISOString() };
  return { ...record, meta: { ...record.meta, [path]: { ...prev, approved_at: now.toISOString() } } };
}

export function unapprovePath(record: BuilderRecord, path: string): BuilderRecord {
  const prev = record.meta[path];
  if (!prev?.approved_at) return record;
  const { approved_at: _, ...rest } = prev;
  return { ...record, meta: { ...record.meta, [path]: rest } };
}

/**
 * Answers an agent's change took back from approval after `since` (any time when null) and still waiting: what the
 * builder's other agents say on their next find (v6.1.8 C48). Pure.
 */
export function unapprovedSince(record: BuilderRecord, since: Date | null): number {
  // v3.8 G-B A: nothing waits for an approval when saved answers are usable at once.
  if (savedIsUsable()) return 0;
  return Object.entries(record.meta).filter(
    ([path, m]) => m.unapproved_at && (!since || Date.parse(m.unapproved_at) > since.getTime()) && !isApproved(record, path) && valueAt(record, path) !== undefined,
  ).length;
}

export const isApproved = (record: BuilderRecord, path: string): boolean =>
  APPROVABLE(path) && Boolean(record.meta[path]?.approved_at) && valueAt(record, path) !== undefined;

/**
 * v3.8 G-B A (`form` on): what the builder's own agents save is theirs to use at once. Every write to a record comes
 * from the builder on /me or an agent linked to the builder's own account, so there is no answer "by someone else" to
 * hold back; plan v3.8 decision 33 and section 23.3 rule 4 leave the one-time form (its `fill` consent) and the one-tap
 * approve before a send as the only approvals. Off, the per-answer approval on /me gates every use, as before.
 */
export const savedIsUsable = (): boolean => flagOn('form');

/**
 * Whether drafts and forms may use the value at an approvable path: approved, or (`savedIsUsable`) saved while the
 * builder has not said no to filling on the form. Pure given the flags.
 */
export const isUsable = (record: BuilderRecord, path: string): boolean =>
  isApproved(record, path) || (savedIsUsable() && APPROVABLE(path) && valueAt(record, path) !== undefined && record.consent?.fill !== false);

/** The answer kind a field kind reads from the bank: how_it_works reads solution; fact kinds none. */
const answerKindOf = (kind: FieldKind | AnswerKind): AnswerKind | null =>
  kind === 'how_it_works' ? 'solution' : (ANSWER_KINDS as readonly string[]).includes(kind) ? (kind as AnswerKind) : null;

/** The project's usable (approved, or saved with `savedIsUsable`) answer for the kind, else the record's; null when none. */
export function answerFor(record: BuilderRecord, projectId: string | null, kind: FieldKind): { text: string; short: string | null } | null {
  const k = answerKindOf(kind);
  if (!k) return null;
  const pick = (path: string) => {
    const a = valueAt(record, path) as Answer | undefined;
    return a && isUsable(record, path) ? { text: a.text, short: a.short ?? null } : null;
  };
  const fact = projectId !== null ? projectFactFor(record.projects.find((p) => p.id === projectId), k) : undefined;
  return (projectId !== null ? pick(`projects.${projectId}.answers.${k}`) : null) ?? (fact ? { text: fact, short: null } : null) ?? pick(`answers.${k}`);
}

/**
 * v3.8 G-B verification M3: the project fact that is the same question as an answer kind, so it is never asked again
 * and fills the form: the project's own one-liner for the one-liner. A saved answer for the project wins; nothing else
 * maps (a description is longer than one line). Pure.
 */
const projectFactFor = (p: Project | undefined, k: AnswerKind): string | undefined => (k === 'one_liner' ? p?.one_liner : undefined);

export const KIND_WORDS: Record<AnswerKind, string> = {
  one_liner: 'the one-liner', problem: 'the problem', solution: 'the solution', traction: 'traction', team: 'the team', why_you: 'why you',
  milestones: 'milestones', use_of_funds: 'use of funds', competitors: 'competitors', risks: 'risks', ecosystem_fit: 'ecosystem fit',
  what_next: 'what is next', past_work: 'past work', help_needed: 'help needed',
};

/** A need's doc check and its builder words. pitch_pdf: an other[] link labelled with "pitch". */
const NEED_DOCS: { need: string; has: (r: BuilderRecord) => boolean; words: string }[] = [
  { need: 'founder_video', has: (r) => Boolean(r.docs.founder_video_url), words: 'your founder video link' },
  { need: 'demo_video', has: (r) => Boolean(r.docs.demo_video_url), words: 'your demo video link' },
  { need: 'resume', has: (r) => Boolean(r.docs.resume_url), words: 'your resume link' },
  { need: 'deck', has: (r) => Boolean(r.docs.deck_url), words: 'your deck link' },
  { need: 'pitch_pdf', has: (r) => r.docs.other.some((o) => /pitch/i.test(o.label)), words: 'your pitch PDF link' },
];

/** Whether the record holds the document a program needs (founder_video, deck, ...); unknown needs are held. Pure. */
export const hasDoc = (record: BuilderRecord, need: string): boolean => NEED_DOCS.find((d) => d.need === need)?.has(record) ?? true;

/** v3.9 proof-first: the proof kinds that are traction. */
const TRACTION_PROOF: readonly ProofItem['kind'][] = ['revenue', 'users', 'downloads', 'onchain', 'live_site'];
/** L46-7 (v6.1.20): a traction line typed and not yet approved: where to approve it, once. */
export const TRACTION_APPROVE = 'your traction line approved';
/** The record item for a project with a link (lane 8 #10, v6.1.10: never missing on a find that passed a repo). */
export const PROJECT_ITEM = 'a project with its repo or site';

/**
 * `traction` (L46-7, v6.1.20): false when no form these programs hold reads traction, so the line is not asked.
 * `contact` (L46-17, v6.1.22): false when no form these programs hold reads a name or an email, so neither is asked.
 */
type Asks = { needs: string[]; kinds: string[]; verifiedUsage?: boolean; anyAnswer?: boolean; traction?: boolean; contact?: boolean };

/**
 * The items the open programs ask of the record (`total`) and the ones it lacks, in builder words (`missing`). `needs`:
 * the programs' needs; `kinds`: the answer kinds their forms ask; `verifiedUsage`: usage numbers exist, so no traction
 * line is needed. A traction field reads the usage or the line, never the bank: traction is one item (v6.1.8 C49).
 * `anyAnswer` (v6.1.16 Task 12, L26-7): a saved answer counts though it waits for approval, so only a kind with no
 * answer at all is missing.
 */
export function recordItems(record: BuilderRecord, o: Asks): { total: number; missing: string[] } {
  const items = itemsOf(record, o);
  return { total: items.length, missing: items.filter(([has]) => !has).map(([, words]) => words) };
}

/**
 * L45-1 (v6.1.19): the words of every record item the record holds now, whatever a program asks (each answer kind, an
 * answer waiting for approval included, and each document). A need in these words is met. Pure.
 */
export const heldWords = (record: BuilderRecord): string[] =>
  itemsOf(record, { needs: NEED_DOCS.map((d) => d.need), kinds: [...ANSWER_KINDS], anyAnswer: true }).filter(([has]) => has).map(([, words]) => words);

function itemsOf(record: BuilderRecord, o: Asks): [boolean, string][] {
  const items: [boolean, string][] = [];
  // Two items, so a saved name is no longer named as missing (v6.1.7 C12); L46-17 (v6.1.22): only for a form that reads them.
  if (o.contact !== false) items.push([Boolean(record.person.name), 'your name'], [Boolean(record.person.email), 'your email']);
  items.push([record.projects.some((p) => p.repo_url || p.live_url), PROJECT_ITEM]);
  // L46-7 (v6.1.20): asked only for a form that reads traction; once typed it is used, and only its approval is named.
  if (!o.verifiedUsage && o.traction !== false) {
    // v3.9 proof-first: traction proof is the traction item; it is collected, never asked of the builder.
    const usable = isUsable(record, 'traction.line_pre_launch') || (flagOn('proof_first') && record.proof.some((p) => TRACTION_PROOF.includes(p.kind)));
    items.push([usable, record.traction.line_pre_launch && !savedIsUsable() ? TRACTION_APPROVE : 'one line on traction']);
  }
  const kinds = [...new Set(o.kinds.map((k) => answerKindOf(k as FieldKind)).filter((k): k is AnswerKind => k !== null && k !== 'traction'))];
  for (const k of ANSWER_KINDS.filter((x) => kinds.includes(x))) {
    const any = o.anyAnswer
      ? record.answers[k] ?? record.projects.find((p) => p.answers[k] || projectFactFor(p, k))
      : answerFor(record, null, k) ?? record.projects.map((p) => answerFor(record, p.id, k)).find(Boolean);
    // v3.8 G-B A: with saved answers usable at once, a missing one is just an answer.
    items.push([Boolean(any), `${o.anyAnswer || savedIsUsable() ? 'an answer' : 'an approved answer'} on ${KIND_WORDS[k]}`]);
  }
  for (const d of NEED_DOCS) if (o.needs.includes(d.need)) items.push([d.has(record), d.words]);
  return items;
}

/** What the record lacks for the open programs, in builder words (`recordItems`' missing). Pure. */
export const recordMissing = (record: BuilderRecord, o: Asks): string[] => recordItems(record, o).missing;

const filledObj = (o: object) => Object.values(o).some((v) => v !== undefined && !(Array.isArray(v) && v.length === 0));
const BLOCK_WORDS: [string, (r: BuilderRecord) => boolean][] = [
  ['about you', (r) => filledObj(r.person)],
  ['a project', (r) => r.projects.length > 0],
  ['the company', (r) => filledObj(r.company)],
  ['your documents', (r) => filledObj(r.docs)],
  ['traction', (r) => filledObj(r.traction)],
  ['answers', (r) => filledObj(r.answers) || r.projects.some((p) => filledObj(p.answers))],
];

/**
 * v3.8 G-B verification M2: how many facts and answers the record holds, each filled field one item (v3.9: each proof item too): about you, the
 * team (a member each), the company, each project's own fields (never EarnKit's read stamps), documents, traction,
 * and every saved answer. Settings (policy), stamps (meta) and the onboarding consent are not items. Pure.
 */
export function filledItems(record: BuilderRecord): number {
  const filled = (o: object) => Object.values(o).filter((v) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0)).length;
  const answers = (a: object) => Object.values(a).filter(Boolean).length;
  const project = ({ id: _id, answers: a, ...p }: Project) =>
    filled(Object.fromEntries(Object.entries(p).filter(([k]) => !EARNKIT_ONLY.has(k)))) + answers(a);
  const { other, ...docs } = record.docs;
  return filled(record.person) + record.team.length + filled(record.company) + filled(docs) + other.length + filled(record.traction)
    + answers(record.answers) + record.projects.reduce((n, p) => n + project(p), 0) + record.proof.length;
}

/** Which of the six blocks hold anything, in plain words. */
export function completeness(record: BuilderRecord): { filled: string[]; missing: string[] } {
  const filled: string[] = [];
  const missing: string[] = [];
  for (const [words, has] of BLOCK_WORDS) (has(record) ? filled : missing).push(words);
  return { filled, missing };
}

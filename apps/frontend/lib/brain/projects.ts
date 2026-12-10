/**
 * Brain v1 A3: a founder's projects (brain_projects). Create one from an idea (or "none"), read one by slug, list a
 * founder's, pick the one a tool call means, and lock one row inside a transaction. Every read and write is scoped
 * to the founder's builder id: another founder's slug and an unknown slug give the same "not found". A founder may
 * have several projects. Nothing here reads or writes the two Stripe key-name columns.
 *
 * A4: a project is live until its stage is `killed`. A call that names no project means a live one. `openProject`
 * is how `day` starts one: under a lock on the founder's row it returns the project a retry already made, or
 * the founder's live project, before it creates; a founder has at most 3 live projects and 10 in all.
 */
import { randomBytes } from 'node:crypto';
import type postgres from 'postgres';
import { z } from 'zod';
import { inTx, sql, type Db } from '../v5/db';
import type { GrantsKept } from './grants';
import type { Materials } from './materials';
import type { RecordKept } from './record';
import { REMEMBER_YOU, rememberYouAt, signInLink } from '../v6/record-tool';

/** A project's stage. v2.0 has no `discover`: a project with no idea is in intake. */
export const STAGES = ['intake', 'validate', 'build', 'sell', 'deliver', 'killed'] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = (v: unknown): v is Stage => typeof v === 'string' && (STAGES as readonly string[]).includes(v);
/** The roles an order names. Only Chief calls the brain; it hands each order to its role. */
export const ROLES = ['chief', 'researcher', 'cto', 'growth'] as const;
export type Role = (typeof ROLES)[number];

/** What a caller may read of a project. The Stripe key-name columns are never selected here. */
export type Project = {
  id: string;
  builder_id: number;
  slug: string;
  /** What a Stripe payment carries as metadata `earnkit_project` to be verified for this project. Never reissued. */
  payment_tag: string;
  stage: Stage;
  /** When the project last entered its stage. */
  stage_entered_at: Date;
  /** The idea given when the project was made: a raw note. It is in no reply and no order (Brain v2.3). */
  idea_raw: string | null;
  first_offer: unknown;
  roadmap: unknown;
  product_name: string | null;
  price_cents: number | null;
  currency: string | null;
  promise: string | null;
  /** How often the price is charged. */
  period: 'once' | 'month' | 'year';
  delivery_days: number;
  payment_link_url: string | null;
  /** When an `offer_set` last wrote the offer. */
  offer_set_at: Date | null;
  seller_legal_name: string | null;
  seller_country: string | null;
  seller_contact: string | null;
  governing_law: string | null;
  sensitive_data: boolean;
  first_send_at: Date | null;
  review_at: Date | null;
  extensions_used: number;
  merchant_of_record: string | null;
  flags: Record<string, unknown>;
  created_at: Date;
  /** Brain v2.0: the founder's time zone; a day is a date there. */
  time_zone: string;
  /** When the founder reads the brief, `HH:MM` in his time zone. */
  brief_time: string;
  /** The share of the week's usage the bots may spend, in percent. */
  usage_share_pct: number;
  /** The day the usage week resets: 0 Sunday to 6 Saturday. */
  usage_reset_dow: number;
  /** The date the verified payments were last read in Stripe again, or null. */
  money_checked_on: Date | null;
  /** The last `day` call for the project. */
  day_called_at: Date | null;
  /** Brain v2.1: the sources Growth could not read, each with the date the brief named it ('' until then). */
  people_off: Record<string, string>;
  /** Brain v2.2: the links bots reported, by kind (materials.ts). */
  materials: Materials;
  /** Brain v2.2: the latest program search kept for the project (grants.ts). */
  grants: GrantsKept;
  /** Brain v2.3: the founder and company record, confirmed and proposed (record.ts). */
  record: RecordKept;
};
const COLUMNS = [
  'id', 'builder_id', 'slug', 'payment_tag', 'stage', 'stage_entered_at', 'idea_raw', 'first_offer', 'roadmap', 'product_name', 'price_cents', 'currency', 'promise',
  'period', 'delivery_days', 'payment_link_url', 'offer_set_at', 'seller_legal_name', 'seller_country', 'seller_contact', 'governing_law', 'sensitive_data',
  'first_send_at', 'review_at', 'extensions_used', 'merchant_of_record', 'flags', 'created_at',
  'time_zone', 'brief_time', 'usage_share_pct', 'usage_reset_dow', 'money_checked_on', 'day_called_at', 'people_off', 'materials', 'grants', 'record',
];

/**
 * Names a project slug may never take: a slug is also a path (/t/<slug>) and later a host (<slug>.earnkit.com), so it must
 * not read as one of EarnKit's own hosts, routes or mailboxes.
 */
export const RESERVED_SLUGS: readonly string[] = [
  'www', 'api', 'app', 'docs', 'mcp', 'mail', 'admin', 't', 'me', 'oauth', 'link', 'programs', 'terms', 'privacy', 'static', 'assets',
  'cdn', 'status', 'earnkit', 'brain', 'auth', 'login', 'signin', 'signup', 'account', 'accounts', 'billing', 'pay', 'payments',
  'checkout', 'stripe', 'support', 'help', 'blog', 'dev', 'staging', 'test', 'root', 'security', 'abuse', 'postmaster', 'webmaster',
  'hostmaster', 'noreply', 'smtp', 'imap', 'pop', 'ftp', 'ns', 'ns1', 'ns2', 'mx', 'email', 'dashboard', 'console', 'internal',
  'about', 'legal', 'install', 'x', 'find', 'track', 'record', 'screen', 'checkin', 'report', 'money', 'health', 'new', 'none',
  'null', 'undefined', 'localhost',
];
const RESERVED = new Set(RESERVED_SLUGS);

/** The schema's slug CHECK: a lower-case DNS label of 1 to 63. */
const SLUG = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** A new slug is at least this long. */
export const SLUG_MIN = 3;
/**
 * Brand names and trust words a slug may not hold anywhere: a slug is a host, and `stripe-billing.earnkit.com`,
 * `earnkitsupport` or `my-payments` would read as EarnKit's or a payment company's own page. A name that only holds
 * one by chance (`badminton`) is refused too; the founder picks another.
 */
export const BRAND_WORDS: readonly string[] = ['earnkit', 'stripe', 'paypal', 'tokenfi'];
export const TRUST_WORDS: readonly string[] = [
  'login', 'signin', 'checkout', 'support', 'secure', 'official', 'verify', 'verified', 'billing', 'payment', 'account', 'admin', 'security',
];
const REFUSED_WORDS = [...BRAND_WORDS, ...TRUST_WORDS];
/**
 * Brain v1.1: EarnKit's own names. Everyone else is refused a slug that holds one; an EarnKit owner account
 * (`isOwnerGithubId`) may use them, so the owner can run EarnKit itself as a project. Payment brands, trust words and
 * infrastructure labels stay refused for the owner too.
 */
export const OWN_BRAND_WORDS: readonly string[] = ['earnkit', 'tokenfi'];
const OWN = new Set(OWN_BRAND_WORDS);
const OWNER_REFUSED_WORDS = REFUSED_WORDS.filter((w) => !OWN.has(w));
type Env = Record<string, string | undefined>;
/** A GitHub account id: digits, no leading zero. */
const GITHUB_ID = /^[1-9][0-9]{0,18}$/;
/**
 * Brain v1.1: the EarnKit owner accounts, as numeric GitHub account ids in EARNKIT_OWNER_GITHUB_IDS (a comma list).
 * An id, never a login: a login can be renamed and taken by someone else. Unset or empty names nobody. Pure.
 */
export const ownerGithubIds = (env: Env = process.env): string[] =>
  (env.EARNKIT_OWNER_GITHUB_IDS ?? '').split(',').map((x) => x.trim()).filter((x) => GITHUB_ID.test(x));
/** Whether a builder's stored GitHub account id is an EarnKit owner's. Pure. */
export function isOwnerGithubId(githubId: string | number | bigint | null | undefined, env: Env = process.env): boolean {
  if (githubId === null || githubId === undefined) return false;
  const id = String(githubId);
  return GITHUB_ID.test(id) && ownerGithubIds(env).includes(id);
}
/** First parts of a slug that read as infrastructure, with any digits in them dropped (www2, ns1-x, api-docs). */
export const INFRA_LABELS: readonly string[] = ['www', 'mail', 'ns', 'mx', 'api', 'mcp', 'docs', 'app', 'brain', 'cdn', 'static', 'status', 'email', 'smtp', 'auth', 'oauth', 'dashboard', 'help', 'pay'];
const INFRA = new Set(INFRA_LABELS);
const LOOKALIKE: Readonly<Record<string, string>> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't' };
/** The letters i and l and the digit 1 pass for each other in a host name: read as one letter. Pure. */
const sameStroke = (s: string): string => s.replace(/[l1]/g, 'i');
const REFUSED_STROKES = REFUSED_WORDS.map(sameStroke);
const OWNER_REFUSED_STROKES = OWNER_REFUSED_WORDS.map(sameStroke);
/**
 * Whether a slug reads as an official or payment address. For the comparison only, hyphens are dropped and the
 * slug is read three ways: with look-alike digits as letters (0 o, 1 i, 3 e, 4 a, 5 s, 7 t), that with the digits
 * left then dropped, and with every digit dropped. Any reading that holds a brand or trust word is refused, and so is
 * a slug whose first hyphen-separated part, digits dropped, is an infrastructure label. The first reading is also
 * compared with i, l and 1 taken as one letter on both sides, so `strlpe`, `paypa1`, `paypai`, `bi11ing`, `logln`
 * and `earnklt` are refused. Look-alikes made of other letters (`eamkit` for earnkit, `stnpe` for stripe) are out
 * of reach of a word list and are accepted. Pure.
 */
function readsAsTrusted(slug: string, owner: boolean = false): boolean {
  const words = owner ? OWNER_REFUSED_WORDS : REFUSED_WORDS;
  const joined = slug.replace(/-/g, '');
  const mapped = joined.replace(/[013457]/g, (d) => LOOKALIKE[d]);
  const readings = [mapped, mapped.replace(/[0-9]/g, ''), joined.replace(/[0-9]/g, '')];
  if (words.some((w) => readings.some((r) => r.includes(w)))) return true;
  const strokes = sameStroke(mapped);
  if ((owner ? OWNER_REFUSED_STROKES : REFUSED_STROKES).some((w) => strokes.includes(w))) return true;
  return INFRA.has(slug.split('-')[0].replace(/[0-9]/g, ''));
}
/** A slug made from a name is cut here, so a clash suffix always fits in the label. */
const BASE_MAX = 48;

/**
 * Why a new slug cannot be used, or null. Malformed: not a DNS label, shorter than 3, or with "--" in places 3 and 4
 * (xn--, an encoded host name). Reserved: one of EarnKit's own names, or a slug that reads as an official or payment
 * address (`readsAsTrusted`). With `owner` (an EarnKit owner account) EarnKit's own names are not a problem: the
 * exact slug `earnkit` and any slug that holds an own name pass, and every other rule stays. Pure.
 */
export function slugProblem(slug: string, o: { owner?: boolean } = {}): 'malformed' | 'reserved' | null {
  const owner = o.owner === true;
  if (!SLUG.test(slug) || slug.slice(2, 4) === '--') return 'malformed';
  if ((RESERVED.has(slug) && !(owner && OWN.has(slug))) || readsAsTrusted(slug, owner)) return 'reserved';
  return slug.length < SLUG_MIN ? 'malformed' : null;
}

/**
 * A slug as a caller wrote it, in the stored form (trimmed, lower-case), or null when it could be no stored slug.
 * Every read by slug goes through this, so a NUL byte or any other text that is not a DNS label never reaches the
 * database. Pure.
 */
export function normalSlug(slug: unknown): string | null {
  if (typeof slug !== 'string') return null;
  const s = slug.trim().toLowerCase();
  return SLUG.test(s) ? s : null;
}

/** A short name as a slug: lower-case letters, digits and single hyphens; '' when nothing usable is left. Pure. */
export function slugFromName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, BASE_MAX)
    .replace(/-+$/, '');
}

/** A currency code as it is stored: trimmed, lower-case (Stripe's own form). Null for anything but three letters. Pure. */
export function normalizeCurrency(currency: string): string | null {
  const c = currency.trim().toLowerCase();
  return /^[a-z]{3}$/.test(c) ? c : null;
}

/** The currencies an offer, and a stated payment, may be in. A payment the brain reads in Stripe keeps Stripe's own. */
export const CURRENCIES = ['usd', 'eur', 'gbp', 'cad', 'aud', 'nzd', 'sgd', 'chf', 'inr', 'jpy'] as const;
/** A currency code in the stored form when it is one of CURRENCIES, else null. Pure. */
export function allowedCurrency(currency: string): string | null {
  const c = normalizeCurrency(currency);
  return c !== null && (CURRENCIES as readonly string[]).includes(c) ? c : null;
}

/** The caller has no linked builder: the same result from every function here. */
export type SignInFirst = { ok: false; reason: 'sign_in' };
/** No such project for this founder: an unknown slug, a malformed one and another founder's slug, all alike. */
export type NotFound = { ok: false; reason: 'not_found' };
const SIGN_IN: SignInFirst = { ok: false, reason: 'sign_in' };
const NOT_FOUND: NotFound = { ok: false, reason: 'not_found' };

/**
 * What a tool shows a caller who got `sign_in`: the record tool's line, with the installation's sign-in link in the
 * line itself when there is one (the founder reads the line, not the `sign_in` field).
 */
export async function signInReply(installationId: number, now: Date): Promise<{ show_to_builder: string; sign_in?: string }> {
  const link = await signInLink(installationId, now);
  return link ? { show_to_builder: rememberYouAt(link), sign_in: link } : { show_to_builder: REMEMBER_YOU };
}
export const NOT_FOUND_LINE = 'No project of yours has that name.';
/** A founder's live projects (stage not `killed`) and projects in all, at most. */
export const LIVE_MAX = 3;
export const TOTAL_MAX = 10;
export const TOO_MANY_LIVE_LINE = `You have ${LIVE_MAX} projects running. Stop one before you start another.`;
export const TOO_MANY_TOTAL_LINE = `You have started ${TOTAL_MAX} projects, the most one account can have.`;
export const BAD_NAME_LINE = 'That name cannot be used for a project. Pick another.';
export const OFFICIAL_NAME_LINE = 'That name reads as official, or holds an EarnKit name. Pick another name.';
export const IDEA_MAX = 4000;
/** v1.1 B: an idea over the limit says the limit. */
export const IDEA_TOO_LONG_LINE = `That idea is too long: at most ${IDEA_MAX} characters. Shorten it or send a summary.`;
/** v1.1 E: a founder whose projects are all stopped. */
export const noLiveLine = (slugs: string[]): string => `No project is running. Tell me your idea to start one, or name a stopped one: ${slugs.join(', ')}.`;
/** v1.1 F: a checkin that carried an idea while a project was running. */
export const IDEA_NOT_STORED = 'The idea was not stored: a project is already running. Send new_project true with the idea to start another.';
export const NO_PROJECT_LINE = 'You have no project yet. Tell me your idea, or say none.';
export const whichProjectLine = (slugs: string[]): string => `Which project? You have ${slugs.join(', ')}.`;

/** A C0 control character other than tab and newline (NUL among them: Postgres text cannot hold it), or DEL. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
/** Text with CR LF and a lone CR read as a newline, then refused when a control character is left. */
const plainText = z
  .string()
  .transform((s) => s.replace(/\r\n?/g, '\n'))
  .refine((s) => !CONTROL.test(s), 'control characters');
/** An idea as the brain stores it: plain text, trimmed, 1 to IDEA_MAX characters. A new project and a picked idea read alike. */
export const ideaText = plainText.pipe(z.string().trim().min(1).max(IDEA_MAX));
/** `idea` is the founder's own words, or the literal "none"; `name` is an optional short name for the slug. */
export const CreateInput = z
  .object({
    idea: ideaText,
    name: plainText.pipe(z.string().trim().min(1).max(80)).optional(),
  })
  .strict();
export type CreateInput = z.infer<typeof CreateInput>;

export type CreateResult =
  | { ok: true; project: Project }
  | SignInFirst
  | { ok: false; reason: 'bad_input'; problem?: 'idea_too_long' }
  | { ok: false; reason: 'bad_name'; problem: 'malformed' | 'reserved' };
/** Whether the input's idea is text over the limit: the one bad input that gets its own line. Pure. */
const ideaTooLong = (input: unknown): boolean => {
  const idea = input && typeof input === 'object' ? (input as { idea?: unknown }).idea : undefined;
  return typeof idea === 'string' && idea.trim().length > IDEA_MAX;
};
const badInputOf = (input: unknown): { ok: false; reason: 'bad_input'; problem?: 'idea_too_long' } => (ideaTooLong(input) ? { ok: false, reason: 'bad_input', problem: 'idea_too_long' } : { ok: false, reason: 'bad_input' });

/** A generated slug: "p-" and 10 hex digits, drawn again until it passes the slug rule. */
export function generatedSlug(): string {
  for (;;) {
    const slug = `p-${randomBytes(5).toString('hex')}`;
    if (slugProblem(slug) === null) return slug;
  }
}

/** The schema's CHECK on `payment_tag`. */
export const PAYMENT_TAG = /^ek_[0-9a-f]{16}$/;
/**
 * A new project's payment tag: `ek_` and 16 random hex characters. It is drawn once, when the project is made, and
 * is not built from the slug: a deleted account frees its slugs, and a tag must never come back for another project.
 */
export const newPaymentTag = (): string => `ek_${randomBytes(8).toString('hex')}`;

/** The slugs tried for one base, in order: the base, then -2 to -9, then three random endings. */
function candidates(base: string): string[] {
  const random = Array.from({ length: 3 }, () => `${base}-${randomBytes(4).toString('hex')}`);
  return [base, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${base}-${n}`), ...random];
}

/**
 * A new project for the founder. It starts at `intake`: with `idea_raw` set, or with none for "none".
 * The slug comes from `name` when given (refused when malformed or reserved), else it is generated; a slug that is
 * taken, by anyone, gets a suffix. Only the builder, slug, a new payment tag, stage, the time it entered that stage
 * (`now`), the idea and the four settings of the founder's latest project (when he has one) are written: every other column keeps its schema default. No cap is checked here; `openProject` checks them.
 * Brain v1.1: the founder's GitHub account id is read once; an EarnKit owner account may use EarnKit's own names.
 */
export async function createProject(builderId: number | null, input: unknown, db: Db = sql(), now: Date = new Date()): Promise<CreateResult> {
  if (builderId === null) return SIGN_IN;
  const parsed = CreateInput.safeParse(input);
  if (!parsed.success) return badInputOf(input);
  const { idea, name } = parsed.data;
  const none = idea.toLowerCase() === 'none';
  const base = name === undefined ? generatedSlug() : slugFromName(name);
  // Only a slug that fails the public rule costs the lookup of who is asking.
  let owner = false;
  if (slugProblem(base) === 'reserved') {
    const [b] = await db<{ github_id: string | null }[]>`SELECT github_id::text AS github_id FROM builders WHERE id = ${builderId}`;
    owner = isOwnerGithubId(b?.github_id);
  }
  const problem = slugProblem(base, { owner });
  if (problem) return { ok: false, reason: 'bad_name', problem };
  // The founder's settings follow him: a new project takes them from his latest project, not from the column defaults.
  const [settings = {}] = await db<Partial<Pick<Project, 'time_zone' | 'brief_time' | 'usage_share_pct' | 'usage_reset_dow'>>[]>`
    SELECT time_zone, brief_time, usage_share_pct, usage_reset_dow FROM brain_projects WHERE builder_id = ${builderId} ORDER BY id DESC LIMIT 1`;
  for (const slug of candidates(base)) {
    if (slugProblem(slug, { owner })) continue;
    const row = { builder_id: builderId, slug, payment_tag: newPaymentTag(), stage: 'intake', stage_entered_at: now, idea_raw: none ? null : idea, ...settings };
    const rows = await db<Project[]>`
      INSERT INTO brain_projects ${db(row as never)}
      ON CONFLICT (slug) DO NOTHING
      RETURNING ${db(COLUMNS)}`;
    if (rows.length > 0) return { ok: true, project: rows[0] };
  }
  throw new Error('brain project: no free slug');
}

/**
 * The founder's project with this slug (read in any letter case). One query on both columns, so whose slug it is
 * never shows; text that could be no slug is not found without a query.
 */
export async function getProject(builderId: number | null, slug: string, db: Db = sql()): Promise<{ ok: true; project: Project } | SignInFirst | NotFound> {
  if (builderId === null) return SIGN_IN;
  const s = normalSlug(slug);
  if (s === null) return NOT_FOUND;
  const rows = await db<Project[]>`SELECT ${db(COLUMNS)} FROM brain_projects WHERE slug = ${s} AND builder_id = ${builderId}`;
  return rows.length > 0 ? { ok: true, project: rows[0] } : NOT_FOUND;
}

const isLive = (p: Project): boolean => p.stage !== 'killed';

export const OpenInput = CreateInput.extend({ new_project: z.boolean().optional() });
export type OpenResult =
  | { ok: true; project: Project; /** The marker: true when this call made the project, false when it already was. */ created: boolean; /** v1.1 F: the call carried another idea than the project's, and it was not stored. */ idea_ignored?: true }
  | SignInFirst
  | { ok: false; reason: 'bad_input'; problem?: 'idea_too_long' }
  | { ok: false; reason: 'bad_name'; problem: 'malformed' | 'reserved' }
  | { ok: false; reason: 'which_project'; slugs: string[] }
  | { ok: false; reason: 'too_many'; limit: 'live' | 'total' };

/**
 * The project a Chief checkin with an idea starts, or the one it already has. One transaction that first locks the
 * founder's row, so two calls at once never both create. In order:
 * 1. a live project with the same idea (for "none": one with no idea yet) is returned: a bot retry;
 * 1b. the founder's one live project has no idea yet and the call carries one: it becomes that project's idea;
 * 2. a founder with a live project who did not say `new_project: true` gets that project (`which_project` when
 *    there are several);
 * 3. past 3 live projects or 10 in all, `too_many`;
 * 4. else a new project (`created: true`).
 */
export async function openProject(builderId: number | null, input: unknown, now: Date, db: Db = sql()): Promise<OpenResult> {
  if (builderId === null) return SIGN_IN;
  const parsed = OpenInput.safeParse(input);
  if (!parsed.success) return badInputOf(input);
  const { idea, name, new_project } = parsed.data;
  const none = idea.toLowerCase() === 'none';
  return inTx(db, async (tx): Promise<OpenResult> => {
    const owner = await tx`SELECT id FROM builders WHERE id = ${builderId} FOR UPDATE`;
    if (owner.length === 0) return SIGN_IN;
    const all = await tx<Project[]>`SELECT ${tx(COLUMNS)} FROM brain_projects WHERE builder_id = ${builderId} ORDER BY id`;
    const live = all.filter(isLive);
    const same = live.find((p) => (none ? p.idea_raw === null : p.idea_raw === idea));
    if (same) return { ok: true, project: same, created: false };
    if (!none && new_project !== true && live.length === 1 && live[0].idea_raw === null && live[0].stage === 'intake') {
      const [picked] = await tx<Project[]>`UPDATE brain_projects SET idea_raw = ${idea} WHERE id = ${live[0].id} RETURNING ${tx(COLUMNS)}`;
      return { ok: true, project: picked, created: false };
    }
    if (live.length > 0 && new_project !== true)
      return live.length === 1 ? { ok: true, project: live[0], created: false, idea_ignored: true } : { ok: false, reason: 'which_project', slugs: live.map((p) => p.slug) };
    if (live.length >= LIVE_MAX) return { ok: false, reason: 'too_many', limit: 'live' };
    if (all.length >= TOTAL_MAX) return { ok: false, reason: 'too_many', limit: 'total' };
    const made = await createProject(builderId, name === undefined ? { idea } : { idea, name }, tx, now);
    return made.ok ? { ok: true, project: made.project, created: true } : made;
  });
}

/** Every project of the founder, oldest first. */
export async function listProjects(builderId: number | null, db: Db = sql()): Promise<{ ok: true; projects: Project[] } | SignInFirst> {
  if (builderId === null) return SIGN_IN;
  const rows = await db<Project[]>`SELECT ${db(COLUMNS)} FROM brain_projects WHERE builder_id = ${builderId} ORDER BY id`;
  return { ok: true, projects: [...rows] };
}

export type ResolveResult =
  | { ok: true; project: Project }
  | SignInFirst
  | NotFound
  | { ok: false; reason: 'no_project'; /** v1.1 E: the founder's stopped projects, when they have some and none is running. */ killed?: string[] }
  | { ok: false; reason: 'which_project'; slugs: string[] };

/**
 * The project a tool call means, the same for checkin, report and money. A named slug is read as `getProject` reads
 * it, and still finds a killed project. With no name only live projects count (stage not `killed`): the founder's
 * only live one; `which_project` with the live slugs when they have several. With none live, `which_project` with
 * the killed slugs, so a killed project's next offer can still be reached; `no_project` when they have none at all.
 */
export async function resolveProject(builderId: number | null, slug: string | null | undefined, db: Db = sql()): Promise<ResolveResult> {
  if (builderId === null) return SIGN_IN;
  if (typeof slug === 'string' && slug.trim() !== '') return getProject(builderId, slug, db);
  const list = await listProjects(builderId, db);
  if (!list.ok) return list;
  const live = list.projects.filter(isLive);
  if (live.length === 0) return list.projects.length === 0 ? { ok: false, reason: 'no_project' } : { ok: false, reason: 'no_project', killed: list.projects.map((p) => p.slug) };
  if (live.length === 1) return { ok: true, project: live[0] };
  return { ok: false, reason: 'which_project', slugs: live.map((p) => p.slug) };
}

/**
 * The founder's project row, locked until the transaction ends (SELECT ... FOR UPDATE), so two calls for one project
 * run one after the other. The slug is read as `getProject` reads it (any letter case, spaces at the ends dropped), so
 * the project the resolver found is the one locked. Null when the founder has no project with that slug, or the text
 * could be no slug (no query is made). Run it inside `inTx` or `withDeferred` (lib/v5/db.ts).
 */
export async function lockProject(tx: postgres.TransactionSql, builderId: number, slug: string): Promise<Project | null> {
  const s = normalSlug(slug);
  if (s === null) return null;
  const rows = await tx<Project[]>`SELECT ${tx(COLUMNS)} FROM brain_projects WHERE slug = ${s} AND builder_id = ${builderId} FOR UPDATE`;
  return rows[0] ?? null;
}

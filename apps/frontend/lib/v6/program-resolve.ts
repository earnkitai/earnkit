/**
 * v3.9.4: which program a find or track call names, in one place. A name, a `private-` id or an official page resolves
 * to a catalog program, the caller's own private row, a pending request to add a program (v3.9.3), or nothing, the
 * same way for find, track (started and the rest), the draft check, interview, delivered and refile.
 *
 * Owner isolation is structural: private rows are read only for the caller (`privatePrograms(owner)`), so another
 * owner's row can never reach a reply. A request is global and ownerless: a pending result holds its title and page
 * only. With `private_rows` off no private row is read. Nothing here invents a reward, a deadline or a form: a private
 * or pending program is checked by the generic draft check (`genericProgramOf`), never given a catalog `Program`.
 */
import { echoName, namesNothingStrict, programByName, type ProgramRow } from '../v5/programs';
import { catalogAtPage, pageKey, pendingRequest, type PendingRequest } from '../v5/program-requests';
import { PRIVATE_PREFIX, type Program, type SubmissionRequirement } from '../v5/program-file';
import { dayWords } from '../v5/deadline';
import { privatePrograms, privateSlug, type PrivateProgram } from './private-programs';

export type Resolved =
  | { kind: 'catalog'; row: ProgramRow; by: 'id' | 'name' | 'page' }
  /** The caller's own row; `requested`: a pending request holds its page. */
  | { kind: 'private'; program: PrivateProgram; requested: boolean }
  /**
   * A request EarnKit has not checked yet, and no row of the caller's. `page`: the caller's own page (`program_url`, or
   * the page as the name), normalized; absent when the request matched by name alone, so its page is the request's,
   * unverified input from an ownerless row (review S2): no private row is saved and no track write made from it.
   */
  | ({ kind: 'pending'; page?: string } & PendingRequest)
  | { kind: 'none'; suggest: string[] };

/** A whole-title fold (case, accents, punctuation), or null for a name with no letter or digit. Pure. */
const foldOf = (name: string): string | null => (/[a-z0-9]/i.test(name.normalize('NFKD')) ? privateSlug(name) : null);

/**
 * The program `name` (an id, a name, a `private-` id, or an https page given as the name) with its page `o.url`
 * names, first hit wins: the caller's private id; the catalog by id or name (`strict` as the caller reads names);
 * the caller's private row by whole title (by page when no name is given); the catalog by the caller's own page (never
 * by the page of a request matched by title: re-review 1); a pending request by page or whole title
 * (by title not for a name a strict lookup never reads, like "next"); else none with the catalog's suggestions. A
 * pending request whose title or page is one of the caller's own rows is that row (review B1: never a pending result
 * a caller would save over the row). Private rows are read only with `privateOn`.
 */
export async function resolveProgram(owner: string, given: string, o: { url?: string; now: Date; strict?: boolean; privateOn: boolean }): Promise<Resolved> {
  let name = given.trim();
  let url = o.url;
  // An agent may pass the page itself as program_id.
  if (/^https:\/\//i.test(name) && pageKey(name)) {
    url ??= name;
    name = '';
  }
  const mine = o.privateOn ? await privatePrograms(owner) : [];
  const own = async (p: PrivateProgram): Promise<Resolved> => ({ kind: 'private', program: p, requested: (await pendingRequest(p.url)) !== null });
  const lower = name.toLowerCase();
  if (lower.startsWith(PRIVATE_PREFIX)) {
    const p = mine.find((r) => r.id === lower);
    if (p) return own(p);
  }
  let suggest: string[] = [];
  if (name) {
    const c = await programByName(name, o.now, { strict: o.strict });
    if (c.row) return { kind: 'catalog', row: c.row, by: c.row.id === name ? 'id' : 'name' };
    suggest = c.suggest;
  }
  const fold = name ? foldOf(name) : null;
  const href = pageKey(url);
  // By page only when no name is given: two of the builder's programs may share a page (an organizer's contact page),
  // and a new name with it is a new row, as track saves it.
  const p = fold ? mine.find((r) => privateSlug(r.title) === fold) : href ? mine.find((r) => pageKey(r.url) === href) : undefined;
  if (p) return own(p);
  const byTitle = fold && !(o.strict && namesNothingStrict(name));
  const pending = await pendingRequest(href ?? undefined, byTitle ? (t) => privateSlug(t) === fold : undefined);
  // Re-review 1: the catalog at the caller's own page only (a request found by it holds that page). A request matched
  // by title alone is ownerless input: its page never leads to a catalog program that strict writes would then hit.
  const atCatalog = href ? await catalogAtPage(href, o.now) : null;
  if (atCatalog) return { kind: 'catalog', row: atCatalog, by: 'page' };
  if (!pending) return { kind: 'none', suggest };
  // Review B1: the caller's own row under the request's title, else the one row at the request's page.
  const reqFold = foldOf(pending.title);
  const reqPage = pageKey(pending.url);
  const atPage = reqPage ? mine.filter((r) => pageKey(r.url) === reqPage) : [];
  const held = (reqFold ? mine.find((r) => privateSlug(r.title) === reqFold) : undefined) ?? (atPage.length === 1 ? atPage[0] : undefined);
  if (held) return { kind: 'private', program: held, requested: true };
  return { kind: 'pending', ...pending, ...(href ? { page: href } : {}) };
}

/** What find returns for a private or pending program: only what the builder gave or the request holds. */
export type UnlistedProgram = {
  /** The caller's private id, when a row exists. */
  id?: string;
  title: string;
  /** The recorded official page: the row's, else the request's. */
  url: string;
  /** pending_verification: EarnKit has been asked to add it and has not checked the page; private: no request. */
  status: 'pending_verification' | 'private';
  organizer?: string;
  reward?: string;
  ends_at?: string;
  ends_on?: string;
  tz?: string;
  note?: string;
  /**
   * builder: the builder's own row (saved by them, or from the name and page they gave); request: known through a
   * request row (ownerless, unverified input), so nothing in it is the builder's word (review S2c).
   */
  details_from: 'builder' | 'request';
  /** Review S2b: the page is the request's, not one the caller gave: pass the official page as program_url to save it. */
  url_from?: 'request_unverified';
  sent_by: 'builder';
};

/**
 * The reply object from the caller's row (its details are the builder's; `from: 'request'` when the row was just made
 * from a request match) or, with no row, `seen` (the title and page known: the caller's, else the request's). Pure.
 */
export function unlistedOf(p: PrivateProgram | null, seen: { title: string; url: string; urlFromRequest?: boolean }, o: { pending: boolean; from: 'builder' | 'request' }): UnlistedProgram {
  const status = o.pending ? 'pending_verification' : 'private';
  if (!p) return { title: seen.title, url: seen.url, status, details_from: o.from, ...(seen.urlFromRequest ? { url_from: 'request_unverified' as const } : {}), sent_by: 'builder' };
  const { organizer, reward, ends_at, ends_on, tz, note } = p;
  return {
    id: p.id, title: p.title, url: p.url, status,
    ...(organizer ? { organizer } : {}), ...(reward ? { reward } : {}), ...(ends_at ? { ends_at } : {}), ...(ends_on ? { ends_on } : {}),
    ...(tz ? { tz } : {}), ...(note ? { note } : {}),
    details_from: o.from, sent_by: 'builder',
  };
}

/** Builder lines. */
export const PENDING_LINE = (title: string) => `${echoName(title)} is not checked yet: EarnKit has been asked to add it from its official page.`;
export const PENDING_HELD = ' It is saved for you only meanwhile, and only you send it.';
export const PRIVATE_HELD_LINE = (title: string) => `${echoName(title)} is saved for you only. It's on no public list, and only you send it.`;
/** The first find with private_rows on: ADD_ASKED and this. */
export const ADD_HELD = ' Meanwhile I saved it for you only, and only you send it.';

/** "You gave me: {reward}, closes {day}." from the builder's own row, the parts it has; '' when none. Pure. */
export function givenLine(p: Pick<PrivateProgram, 'reward' | 'ends_at' | 'ends_on' | 'tz'> | null, now: Date): string {
  if (!p) return '';
  const day = p.ends_at ? dayWords(new Date(p.ends_at), now, p.tz ?? 'UTC') : p.ends_on ? dayWords(new Date(`${p.ends_on}T12:00:00Z`), now) : null;
  const parts = [p.reward, day ? `closes ${day}` : null].filter((x): x is string => !!x);
  return parts.length > 0 ? ` You gave me: ${parts.join(', ')}.` : '';
}

/**
 * The agent note beside a private or pending program in find. v3.9.5: `liveLine` (LIVE_FIELDS_NOTE) stands in for
 * "read the form on that page" when the form's fields were read from the live form. Pure.
 */
export const UNLISTED_NOTE = (pending: boolean, id?: string, liveLine?: string): string => [
  `${pending ? 'Pending verification' : 'Private program'}: EarnKit has not checked this page, so it states no reward, deadline or form. Use only what unlisted_program holds and the official page itself; guess nothing.`,
  liveLine ?? `Read the form on that page, draft the answers from the builder's record, and run track action check with program_id ${id ?? 'and the same name'} and your own snake_case field keys (generic checks only).`,
  'Only the builder sends a private program; record their send with track applied, submitted_by builder.',
  ...(pending ? ['Call find again once it is in the catalog.'] : []),
].join(' ');

/**
 * Review S2b: the agent line when a request matched by name alone: its page is unverified, so nothing was saved or
 * written; the caller's own official page as program_url saves the builder's private program. Pure.
 */
export const BY_NAME_ONLY = (title: string): string =>
  `${echoName(title)} matched a request by name only; its page is the request's and unverified, so nothing was saved for this builder. To save or track it as their private program, pass its official page as program_url.`;

/**
 * Re-review 2: the agent line when a request matched by the caller's page alone: its title is the request's free
 * text, not the builder's, so no row is saved under it; the builder's own name as program_id saves it. Pure.
 */
export const BY_PAGE_ONLY = (title: string): string =>
  `${echoName(title)} matched a request by its page alone; that title is the request's, not the builder's, so nothing was saved for this builder. To save or track it as their private program, pass the name they call it as program_id with the page as program_url.`;

/** The check's refusal when nothing is found. */
export const CHECK_NOTHING = 'Nothing was checked: no catalog program, private program or pending request by that id, name or page.';

/**
 * The agent note of a generic check: the result, what it did not read, where it went, and who sends. v3.9.5: `form` is
 * the live-form line (LIVE_CHECKED, or FIELDS_UNREAD when the form could not be read) and `numbers` the number rule
 * (NUMBER_RULE_NOTE) whenever a number was flagged or passed by a rule. Pure.
 */
export function genericCheckNote(name: string, o: { pass: boolean; listed: string; stored: boolean; notStored?: string; unproven?: string; live?: boolean; form?: string; numbers?: string }): string {
  return [
    o.pass ? 'The draft passed the generic check.' : `The draft did not pass: ${o.listed}.`,
    o.live
      ? `EarnKit has no rules for ${name}: it read the live form's fields, numbers, links, length, listed phrases and proof only; no program rule was checked, nor whether prose is true.`
      : `EarnKit has no form or rules for ${name}: it read numbers, links, length, listed phrases and proof only; no required field and no program rule was checked, nor whether prose is true.`,
    ...(o.form ? [o.form] : []),
    ...(o.numbers ? [o.numbers] : []),
    ...(o.unproven ? [o.unproven] : []),
    o.stored ? 'Stored on the application.' : `Not stored: ${o.notStored ?? 'no application row holds it'}.`,
    'Only the builder sends it; an agent never sends a private program.',
  ].join(' ');
}

/**
 * The `Program` the generic draft check reads for a private or pending program: its title, page and the builder's own
 * reward and deadline, every list empty (no rules). v3.9.5: `form`, the fields read from its live form
 * (`liveRequirements`), else no form. Typed directly, never parsed through `ProgramFile` (which refuses a `private-`
 * id); used inside the check only, never returned or stored. Pure.
 */
export function genericProgramOf(p: { id: string; title: string; url: string; organizer?: string; reward?: string; ends_at?: string; tz?: string; note?: string }, now: Date, form: SubmissionRequirement[] = []): Program {
  return {
    id: p.id, title: p.title, organizer: p.organizer ?? '', description: p.note ?? '',
    source_url: p.url, submission_url: p.url, reward: p.reward ?? '', summary: '',
    starts_at: null, ends_at: p.ends_at ?? null, ...(p.tz ? { tz: p.tz } : {}),
    status: 'active', in_person: false, verified_at: now.toISOString().slice(0, 10), existing_work: 'unknown',
    setup: [], each_time: [], chains: [], any_chain: false, investment: false, open_source: false, min_product_score: 0,
    ideas: [], rules: [], submission_requirements: form, past_rounds: [], submit: 'builder', sign_in: 'none', needs: [], prefers: [],
  };
}

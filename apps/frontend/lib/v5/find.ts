/**
 * The find tool: what a project can earn now (ready, pre-filled), what is one change away, what
 * moved since the last find, and the ledger; or one program's details; or, with no project, the
 * open list. Linked, it also reads the builder's record (lib/v6/find-record.ts). EarnKit writes no prose.
 */
import { USERS_V38 } from './copy';
import { COPY_V37, copy } from './copy';
import { z } from 'zod';
import { cleanText, quoteName } from './controls';
import { getRecord, ownerKey, takeUnlinkedNotice, tieWhoOf, unlinkedReason, withRecord } from '../v6/builders';
import { appliedOvernight, CLAIM_HOURS, releaseStale, type Released } from '../v6/claims';
import { readEvidence, type Evidence, type Subject } from '../v6/evidence';
import { blockersOf, builderPresses, gateFor, notNever, missingFor, optionalFor, pickProject, recordSide, sharedRepoProjects, storedRecordContext, type Blocker, type RecordSide } from '../v6/find-record';
import { EMPTY_RECORD, unapprovedSince } from '../v6/record';
import { signInLink } from '../v6/record-tool';
import { DELETED_NOTICE, NO_RECORD_PROJECT, linkedNoticeLine, lowerFirst, shortTitle, signInCheck, unlinkedNoticeLine } from '../v6/reply-words';
import { closeDay, closesWords, dayWords, programZone } from './deadline';
import { CONTRACT_ADDRESS, evaluate, hasContracts, keywordHit, lookedAgain, rulesOnly, unlikely, type Gap, type Verdict } from './eligibility';
import { guideLines, guideText, type Guide } from './guide';
import { clearPromised, lastFindAt, lastProjectKey, rememberGap, lastList, lastListIds, lastOfferOf, listHash, markFind, markFindAuto, markList, markNextNeeds, markOffer, markPromised, newlyLinkedLogin, promisedOf, rememberProject, type Promised } from './installations';
import { ALREADY_SENT_REPO, applicationsLine, applicationsOf, type ApplicationItem, askOutcome, autoSentSince, claimed, codeDoneAt, doneOn, excluded, heldUnder, joinDecision, joinRows, markAsked, quietRekey, NOT_YOUR_REPO, sentForRepo, CANT_CONFIRM_REPO, signInFirst, outcomeAsksDue, askSent, sentAsksOpen, markSentAsked, earlierWinOf, earlierWins, EARLIER_WIN, SENT_ASK_AFTER_HOURS, type SentAsk, rekeyByRepoId, repoKeyOf, reportOf, resolvedKey, resultOf, resultWords, resultsDateOf, saveReport, sentOf, summary, type Ledger, type OutcomeDue } from './ledger';
import { EARNKIT_CUT_NOTE, prefill, proseToAgent, unvouchedRequired, type Field, type RecordContext } from './prefill';
import { PROGRAM_CATEGORIES, categoryOf, eligibilityOf, ruleNotes, type Category, type Program } from './program-file';
import { CATALOG_ADD_NOTE, catalogMiss, closedAt, echoName, getProgram, isOpenAt, statusAt, listOpenPrograms, LIST_GONE, listMiss, listRef, programIdOf, unknownProgramLine, type ProgramRow } from './programs';
import { catalogAtPage, requestProgram, requestUrlOf } from './program-requests';
import { PrivateProgramInput, savePrivate } from '../v6/private-programs';
import { ADD_HELD, BY_NAME_ONLY, BY_PAGE_ONLY, PENDING_HELD, PENDING_LINE, PRIVATE_HELD_LINE, UNLISTED_NOTE, givenLine, resolveProgram, unlistedOf, type Resolved, type UnlistedProgram } from '../v6/program-resolve';
import { amountsText, moneyAt, moneyOf as tileMoney } from './programs-read';
import { ProjectArg, SHORT_LINK_NOTE, isShortener, nameKeyOf, parseProject, projectKeyOf, unknownProjectKeys, type Project } from './project-input';
import { inputError, readLoosely, refuse, type LooseRules } from './tool-input';
import { offChain, rankGaps, rankReady, shownGapsOf } from './rank';
import { sql } from './db';
import { cachedRepoFacts, cachedRepoId, cachedRepoLink, cachedRepoParent, repoEvidence, repoFacts, repoKey, repoTie, reportOnlyFacts, type RepoFacts, type RepoNote } from './repo-facts';
import { catalogPage } from './catalog-page';
import { flagOn } from './flags';
import { readyState as sendState, stoppedState, type SendBlocker } from '../v6/ready-state';
import { replyFieldsBudget } from './reply-fields';
import { INFO_ONLY_NOTE, NEW_ORGANIZER_NOTE, type PageReader, type RedirectReader } from './official-page';
import { FIELDS_UNREAD, LIVE_FIELDS_NOTE, liveFieldsAsFields, liveForm, liveReplyKeys, type LiveForm } from '../v6/live-form';
import { FULL_RULE_SAY, sendableOf, AGENT_FIELDS, CONTRACT_NOTE, CONTRACT_ADDRESS_NOTE, SAME_PROJECT, CUT_NOTE, NO_PROJECT_NOTE, standingNote, STANDING_ONE, STOP_NOTE, contractLookedAgain, droppedNote, RULE_NOTE, reportLines, sinceLine, agentNote, sentAskOf, sentNote, sentQuestion, sentSay, canDo, closingLine, proofBarOf, unreadNote, READY_DRAFT, gapAction, gapActionStep, gapState, inPersonState, notFitLine, numbered, oneHead, ownSteps, paragraphs, readyState, replyParts, shortened, countedLines, midSentence, hasProof, signInOnly, tonightOf, usersLookup, USERS_NOTE, USERS_RULE_NOTE, isUsersRuleSay, yesStands, type OfferKind } from './reply';
import { since, type Since } from './since';
import { MANIFEST_GIVE, MANIFEST_LINE, MANIFEST_NOTE, manifestStep, wantsManifest, type ManifestStep } from './funding-manifest';

/**
 * find as agents see it (v6.1.14 T5: track's project schema), registered leniently (L13-4): `find` reads the arguments
 * with FIND_LOOSE, then FindInput.
 */
export const FindArgs = z.object({
  project: ProjectArg.optional(),
  program_id: z.string().max(100).optional().describe("One program's id or its name: its details, rules and form instead of the match"),
  // v3.9.3
  program_url: z.string().url().max(500).optional().describe("A program the catalog lacks: its official https page, which you find yourself; with the program's name as program_id, EarnKit records it to add to the catalog. One already asked for, or the builder's private program, comes back as unlisted_program. A private program is found by its page only when the page is given alone or as program_id; with a name, the name decides. To save a pending program for the builder, pass its official page here"),
  project_id: z.string().max(40).optional().describe("The record's project to match and fill from; omit to pick by the repo"),
  ask: z.string().max(40).optional().describe("With program_id: 'rules' when the builder asks for the program's rules"),
  filter: z
    .object({
      category: z.enum(PROGRAM_CATEGORIES).optional(),
      all: z.boolean().optional().describe('true for every program that fits or nearly fits, names and money for the builder (not_fit gives the rest with the reason); for all of them, call find with no project'),
    })
    .optional(),
});

/** L13-4 (v6.1.14): a null or string project, a numeric or over-long id, a string filter.all read as plain input. */
const FIND_LOOSE: LooseRules = {
  text: ['program_id', 'project_id', 'ask'],
  cut: { program_id: 100, project_id: 40, ask: 40 },
  objects: ['project', 'filter'],
  booleans: ['filter.all'],
  enums: { 'filter.category': PROGRAM_CATEGORIES },
};

/** The arguments as find reads them: FIND_LOOSE, then any field FindInput still refuses dropped and named. Pure. */
export function findInputOf(input: unknown): { i: z.infer<typeof FindInput>; unread: string[]; error?: string } {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  // L1i-1 (v6.1.16.1, L29-12, L29-14): an unknown top-level key, or a project with no name, is an input error: no builder
  // text, isError true, the note naming the field. A project fact passed beside project stays a problems line (below).
  const unknown = Object.keys(raw).filter((k) => !Object.hasOwn(FindArgs.shape, k) && !Object.hasOwn(ProjectArg.shape, k));
  if (unknown.length > 0)
    return { i: {}, unread: [], error: `${unknown.map((k) => cleanText(k, 40)).join(', ')}: not a find argument (find takes project, program_id, program_url, project_id, ask and filter)` };
  const p = raw.project;
  if (p && typeof p === 'object' && !Array.isArray(p)) {
    const named = parseProject(p);
    if (!named.ok && named.problem.startsWith('name: ')) return { i: {}, unread: [], error: `project.name: ${named.problem.slice('name: '.length)} (the project name is required)` };
  }
  // v3.9.3: program_url as track reads its own (an https link, at most 500 characters); a bad one is an input error.
  let programUrl: string | undefined;
  if (raw.program_url !== undefined && raw.program_url !== null) {
    const u = PrivateProgramInput.shape.url.safeParse(raw.program_url);
    if (!u.success) return { i: {}, unread: [], error: `Nothing was recorded. program_url: ${u.error.issues[0].message}` };
    programUrl = u.data;
  }
  const read = readLoosely(input, FIND_LOOSE);
  const { args } = read;
  delete args.program_url;
  // L29-13 (v6.1.16 Task 15): an unknown category is named with the four it can be.
  const category = (raw.filter as { category?: unknown } | undefined)?.category;
  const problems = read.problems.map((p) =>
    p.startsWith('filter.category dropped') ? `category ${JSON.stringify(cleanText(String(category), 40))} was not read: use ${PROGRAM_CATEGORIES.slice(0, -1).join(', ')} or ${PROGRAM_CATEGORIES.at(-1)}` : p);
  // L1j-5 (v6.1.17): a key inside project that is no project field is named, never refused.
  problems.push(...unknownProjectKeys(p));
  // L45-19 (v6.1.19): a key inside filter that is no filter field is named, never read.
  const f = raw.filter;
  if (f && typeof f === 'object' && !Array.isArray(f))
    for (const k of Object.keys(f).filter((k) => k !== 'category' && k !== 'all').slice(0, 5)) problems.push(`filter.${cleanText(k, 40)} was not read: filter takes category and all`);
  // L29-14 (v6.1.16 Task 15): a project fact passed beside project, never read there, is named.
  for (const k of Object.keys(raw)) if (k !== 'project' && Object.hasOwn(ProjectArg.shape, k)) problems.push(`${k} belongs inside project`);
  let r = FindInput.safeParse(args);
  if (!r.success) {
    for (const k of new Set(r.error.issues.map((x) => String(x.path[0] ?? '')))) {
      delete args[k];
      problems.push(`${k || 'input'} dropped: ${k === 'filter' ? 'not read' : 'not text'}`);
    }
    r = FindInput.safeParse(args);
  }
  const i = r.success ? r.data : {};
  // v3.9.4: a page alone is kept: it may name a private or pending program (findWith says it was not read otherwise).
  return { i: programUrl !== undefined ? { ...i, program_url: programUrl } : i, unread: problems };
}

export const FindInput = z.object({
  project: z.unknown().optional(),
  program_id: z.string().max(100).optional(),
  /** v3.9.3: checked in findInputOf. */
  program_url: z.string().optional(),
  project_id: z.string().max(40).optional(),
  /** 'rules': the builder asked for the program's rules, so the one-program reply shows the list (v6.1.8, 1b). Any
   *  other value is ignored. */
  ask: z.string().max(40).optional(),
  filter: z.object({ category: z.enum(PROGRAM_CATEGORIES).optional(), all: z.boolean().optional() }).optional(),
});

export type ReadyProgram = {
  program_id: string;
  title: string;
  money: string;
  max_award_usd: number | null;
  category: Category;
  closes_at: string | null;
  closes_in: string | null;
  long_shot: string | null;
  in_person: boolean;
  submission_url: string;
  form?: Program['form'];
  fields: Field[];
  /** EarnKit values: from the record and from the repo. */
  filled: number;
  /** Required fields filled from the builder's record (0 when not linked). */
  from_record: number;
  /** Required fields filled from the public code read. */
  repo_required: number;
  /** The to-dos of the required fields left to the builder or the agent. */
  need_you: string[];
  /** EarnKit values read from the repo (links, contract, chain), not the passed name or description. */
  facts_from_repo: number;
  total: number;
  /** The program's setup items, then the to-dos of the required fields only the builder can give. */
  needs: string[];
  /** L38-28 (v6.1.18): need_you in each field's own to-do words ("the batch you want"), in the same order; set only
   *  on an in-person program whose setup is a thing to have, and when one differs from its need word. The in-person
   *  Needs list reads these. */
  todos?: string[];
  /** What taking part needs before applying (in person: attending). */
  setup: string[];
  /** The notes of all the program's rules; a ready program has confirmed them, so its line shows none (v6.1.6). */
  rules: string[];
  /** The number the builder sees (and says) for it. */
  n: number;
  /** Set while another agent of the builder's holds a claim on it (track started). */
  claimed_since?: string;
  /** L24-4 (v6.1.16 Task 11): the builder held it (track held): listed on hold, never sent until a started lifts it. */
  held?: true;
  /** The builder confirmed its rules (track gap_done) or, F3 (v6.1.10), said real people use it: that yes stands, so
   *  the closing asks for no second one (v6.1.9). */
  rule_yes?: true;
  /** L38-1 (v6.1.18 Task 11): what the agent writes into the repo on yes before it applies (the funding manifest). */
  agent_step?: ManifestStep;
  /** L47-6 (v6.1.22): the money of a win from an earlier round of it (null when none was given), said after its row. */
  earlier_win?: string | null;
  /** v3.9.2 (`apply_ready`): the agent can send it now (a browser sign-in aside); else `blockers` say what stops it. */
  ready?: boolean;
  /** v3.9.2 (`apply_ready`): what stops or slows the agent's send, each with a kind to sort on (lib/v6/ready-state.ts). */
  blockers?: SendBlocker[];
  /** v3.9.2 (`apply_ready`): the one next step, in a line. */
  next?: string;
};
export type GapProgram = {
  program_id: string;
  title: string;
  money: string;
  max_award_usd: number | null;
  category: Category;
  closes_at: string | null;
  gap: Gap;
  /** Any second change the program needs. */
  also: Gap[];
  /** The notes of all the program's rules; the unconfirmed ones are rule gaps in `gap`/`also` (v6.1.6). */
  rules: string[];
  in_person: boolean;
  /** What taking part needs before applying; in person, its attend sentence is in the gap line (R18d). */
  setup: string[];
  /** The number the builder sees (and says) for it. */
  n: number;
  /** N-5 (v6.1.9): what the builder marked done that the read still does not find, each said once after the line. */
  looked_again?: string[];
  /** O1 (v6.1.10): set when it closes within 14 days ("in 2 days"; L1e-6, v6.1.13: every kind of line), said on its line. */
  closes_in?: string;
  /** L1e-5 (v6.1.13): its rule's keywords are in the project's words, so the closing's rule question names it first. */
  keyword_hit?: true;
  /** L1g-8b (v6.1.16): its gaps hold the public repo: not ready for this repo, so its rule is never the closing's question. */
  public_first?: true;
  /** L1g-8b (v6.1.16): its keyword rule is named nowhere in the project (full list only), so its rule is asked only when no step is shown. */
  unlikely?: true;
  /** L47-6 (v6.1.22): as on ReadyProgram. */
  earlier_win?: string | null;
};
export type FindReply = {
  show_to_builder: string;
  /** Linked: answers an agent's change took back from approval since this agent's last find (v6.1.8 C48). */
  approvals_again?: number;
  agent_note: string;
  since: Since;
  ready: ReadyProgram[];
  gaps: GapProgram[];
  not_fit?: { program_id: string; title: string; reason: string }[];
  ledger: Ledger;
  /** L29-1 (v6.1.16 Task 15): every application by name, newest first; the builder's line names five. */
  applications?: ApplicationItem[];
  /** L29-7 (v6.1.16 Task 15): in the JSON, `ready` is what the agent may send; these two are the ready programs the
   *  builder applies to in person, and the ones the builder presses submit on (or that need their click). */
  in_person?: ReadyProgram[];
  you_send?: ReadyProgram[];
  /** L29-26 (v6.1.16 Task 15): the default view left programs or lines out ("say more" is filter.all). */
  more?: boolean;
  /** L18-1 (v6.1.18): every ready or step row not in the default view, rank cap and line budget together (the builder's
   *  "And {n} more" line); 0 in the full list. */
  more_count?: number;
  /** L23-4 (v6.1.16): applied programs past their results date with no result, that this installation has not asked
   *  about today; the builder text asks each. */
  ask_outcome: OutcomeDue[];
  /** L18-4, L36-1 (v6.1.18 Task 4): programs the builder sends themselves, started over an hour ago with no send
   *  recorded, that this installation has not asked about in the last 7 days; the builder text asks each. Always set by
   *  a project find. */
  ask_sent?: SentAsk[];
  /** L41-2 (v6.1.19): programs the builder sends that this agent started on this project under an hour ago: drafted,
   *  waiting for the builder to send (left out of the lists until the sent ask takes over). */
  drafted?: { program_id: string; title: string }[];
  as_reported: boolean;
  problems?: string[];
  /** What the builder is told about the repo read, one sentence each (v6.1.8, B20 and C59). */
  repo_notes?: RepoNote[];
  linked: boolean;
  record_missing: string[];
  /** v3.9.2 (`apply_ready`): answers the record lacks that the agent drafts (optional hints, never missing). */
  record_optional?: string[];
  blockers: Blocker[];
  evidence_summary: { tier: string | null; line: string } | null;
  applied_overnight: { program_id: string; title: string }[];
  /** Claims left unsent for 24 hours, released by this find (L23-7, v6.1.16: with their titles and start times). */
  released: Released[];
  /** L23-1 (v6.1.16): programs a standing-approval line named over 24 hours ago with nothing recorded since, and when. */
  not_sent?: { programs: Promised[]; since: string };
  /** L23-16 (v6.1.16): the shown list is the same as at the last project find, which was at this time (ISO). */
  nothing_new_since?: string;
  auto_apply: boolean;
  /** With auto_apply: the most the agent applies to in one night. */
  max_per_night?: number;
  /** With auto_apply: the sends under standing approval in the last 24 hours, which tonight's list leaves room for (v6.1.9 N1). */
  auto_sent_today?: number;
  /** With auto_apply (L13-9, v6.1.14): what the agent sends alone tonight, over every ready program, not only the shown
   *  ones; `limit_used`: there were some to send and the night's limit left no room. */
  tonight?: { programs: { program_id: string; title: string }[]; limit_used: boolean };
  /** Unlinked with sign-in configured: the link that links this installation to a builder. */
  sign_in?: string;
  /** The first find after a link: the GitHub account it linked to, as the closing block's last sentence (security M2);
   *  after an unlink on /me: that it was unlinked, with the sign-in link (v6.1.7 B10). */
  linked_notice: string | null;
};
export type ProgramReply = {
  refused?: true;
  show_to_builder: string; agent_note: string; program: Omit<Program, 'reviewers_contact'> | null; fields: Field[]; guide: Guide | null; verdict?: Verdict;
  /** The program's rules EarnKit cannot check, each its own "Their rule" line (v6.1.6). */
  rules: string[];
  /** Unlinked, when signing in is the one step left: the sign-in link its action line gives (v6.1.8 fix round 1). */
  sign_in?: string;
  /** Whether the installation is linked, as the default find says it (v6.1.14 fix round 1, F3). */
  linked: boolean;
  /** L24-29 (v6.1.16 Task 11): what the project report had dropped or cut, as the list reply names them. */
  problems?: string[];
  /** L38-1 (v6.1.18 Task 11): a ready program's funding manifest for the agent to write and push before it applies. */
  agent_step?: ManifestStep;
  /** v3.9.4: a program the catalog lacks that the builder saved or EarnKit was asked to add (`program` stays null). */
  unlisted_program?: UnlistedProgram;
  /**
   * v3.9.5: `fields` was read from the program's live form (`live_form`), not from EarnKit's catalog: where (`form_url`,
   * no query), the host, when, and how many fields past the cap were left out.
   */
  fields_source?: 'live_form';
  form_url?: string;
  form_host?: string;
  fields_read_at?: string;
  fields_more?: number;
  /** v3.9.5 review S6: false when the read, or this reply, left fields out; `fields_skipped`: unlabelled controls. */
  fields_complete?: boolean;
  fields_skipped?: number;
};
export type FindContext = {
  installationId: number;
  builderId: number | null;
  now: Date;
  gh?: typeof fetch;
  /** The builder's own evidence read (default readEvidence). */
  evidence?: (s: Subject) => Promise<Evidence>;
  /** The sign-in link for an unlinked installation (default the record tool's; null when not configured). */
  linkUrl?: () => Promise<string | null>;
  /** v3.9.5 (tests): the page reader and redirect reader the live form read uses (default the guarded readers). */
  readPage?: PageReader;
  readRedirect?: RedirectReader;
};

/** v3.9.5: the live form at `url`, read for one program (cache first; one page and one form read at most). */
const findForm = (ctx: FindContext, url: string): Promise<LiveForm> =>
  liveForm(url, { owner: ownerOf(ctx), now: ctx.now, ...(ctx.readPage ? { readPage: ctx.readPage } : {}), ...(ctx.readRedirect ? { readRedirect: ctx.readRedirect } : {}) });

/** In-person ready programs get their own slots: they never take a remote one's (v6.1.4). */
const MAX_IN_PERSON = 2;
const MAX_GAPS = 3;
// The gaps markFind keeps for track started, at most this many, in rank order.
const MAX_REMEMBERED_GAPS = 60;
/** Fix round 1 (M4, v6.1.16 Task 15): the open list (no project) names this many programs, then the count. */
const OPEN_SHOWN = 5;
/** L18-4 fix round 1 (v6.1.18 Task 4): the most lines the open list's builder text holds (as DEFAULT_LINES). */
const OPEN_LINES = 10;

/** O1 (v6.1.10): a program closing within this many days is always in the default reply, ahead of the caps. */
const SOON_DAYS = 7;
/** Whether the program closes within SOON_DAYS of `now` (and is not closed). Pure. */
export const closingSoon = (p: Pick<Program, 'ends_at'>, now: Date): boolean => {
  const left = p.ends_at ? Date.parse(p.ends_at) - now.getTime() : NaN;
  return left > 0 && left <= SOON_DAYS * 86_400_000;
};

/** L1e-6 (v6.1.13): a list line says when it closes from this many days out, whatever the program's kind. */
const DATE_DAYS = 14;
/** Whether the program closes in DATE_DAYS whole days or fewer (the "in N days" the line says; not closed). Pure. */
const closesWithinDate = (p: Pick<Program, 'ends_at'>, now: Date): boolean => {
  const left = p.ends_at ? Date.parse(p.ends_at) - now.getTime() : NaN;
  return left > 0 && left < (DATE_DAYS + 1) * 86_400_000;
};

/** The first `n` of `xs` in order, plus every one closing soon (O1, v6.1.10) wherever it is. Pure. */
export function cappedOf<T>(xs: T[], n: number, soon: (v: T) => boolean = () => false): T[] {
  const kept: T[] = [];
  for (const v of xs) if (soon(v) || kept.length < n) kept.push(v);
  return kept;
}

/** The ready list shown: all of it when `all`, else every remote one (L35-9, v6.1.17 fix round 1 I2: the JSON holds every
 * ready program the yes covers, with its fields) then the first MAX_IN_PERSON in person, each in input (rank) order,
 * plus any in person closing soon (`soon`, O1) past the cap. Zero remote leaves only the in-person slots. */
export function shownReadyOf<T>(readyV: T[], all: boolean, inPerson: (v: T) => boolean, soon: (v: T) => boolean = () => false): T[] {
  if (all) return readyV;
  const remoteV = readyV.filter((v) => !inPerson(v));
  const attendV = readyV.filter(inPerson);
  return [...remoteV, ...cappedOf(attendV, MAX_IN_PERSON, soon)];
}

/**
 * L29-7 (v6.1.16 Task 15): the reply's JSON lists: `ready` is what the agent may send; `in_person` the ready programs
 * the builder attends; `you_send` the ones the builder presses submit on. Each keeps its number. Pure.
 */
function jsonLists<T extends Omit<FindReply, 'show_to_builder' | 'agent_note'>>(r: T): T & Pick<FindReply, 'in_person' | 'you_send'> {
  const click = new Set(r.blockers.filter((b) => b.needs_click).map((b) => b.program_id));
  return {
    ...r,
    ready: r.ready.filter((p) => !p.in_person && !click.has(p.program_id)),
    in_person: r.ready.filter((p) => p.in_person),
    you_send: r.ready.filter((p) => !p.in_person && click.has(p.program_id)),
  };
}

/** Whose ledger this find reads: the builder's once linked, else the installation's. Pure. */
const ownerOf = (ctx: FindContext) => ownerKey(ctx.installationId, ctx.builderId);

/** The money as the tile and the guide show it (`moneyOf` in programs-read), lowercase mid-sentence (#12, I2,
 *  v6.1.15): one reader, so a reply, a tile and a guide never disagree. Pure. */
export const moneyOf = (p: Program): string => moneyAt(tileMoney(p), 'mid');
/** The closes wording without "closes " (L23-9, v6.1.16): "in under an hour", "today", "tomorrow", "in 5 days", "Nov 20". */
const closesIn = (p: Program, now: Date) => (p.ends_at && Date.parse(p.ends_at) > now.getTime() ? closesWords(p.ends_at, now, programZone(p)).replace(/^closes /, '') : null);
const EMPTY_FACTS: RepoFacts = {
  name: '', description: '', repo_url: null, repo_url_basis: null, live_url_basis: null, demo_url_basis: null, public: false, as_reported: true, live_url: null, demo_url: null, chains: [], contracts: [],
  builder_codes: false, integrations: [], users: null, first_commit_at: null, last_commit_at: null, readme_excerpt: null, homepage: null,
};

/** A read that fails is the agent's report alone (repoFacts falls back the same way when GitHub fails). A code change
 *  the builder marked done since the cached read makes the read check for a push (v6.1.9 S4). */
async function factsOf(project: Project, ctx: FindContext, key: string, startedAt: Date | null = null): Promise<RepoFacts> {
  try {
    const done = await codeDoneAt(ownerOf(ctx), key);
    // L38-1 (v6.1.18 Task 11): a start since the read (`startedAt`) checks for a push too.
    const staleAfter = done && startedAt ? new Date(Math.max(done.getTime(), startedAt.getTime())) : (done ?? startedAt);
    return await repoFacts(project, { gh: ctx.gh, now: ctx.now, installationId: ctx.installationId, staleAfter });
  } catch {
    // v6.1.14 (L1f-1): the report alone, never marked private for a failed read (a private repo is a step from open source programs).
    return reportOnlyFacts(project);
  }
}

/** F3 (v6.1.10): the builder said real people use it to a program that asks (its own users item, or a used bar on a
 *  chainless project): that yes stands as a rule's does. Only the builder's own yes, relayed as gap_done users (final
 *  round, I2): a users: true the agent passed still settles the users item, but it is no yes to send. Pure. */
const usersYes = (p: Program, facts: RepoFacts, done: Set<string>): boolean =>
  (eligibilityOf(p).some((i) => i.kind === 'users') || (p.min_tier === 'used' && facts.chains.length === 0)) && done.has('users');

/** L38-28 (v6.1.18): the `todos` of a ready program, when a to-do differs from its need word. Pure. */
function todosOf(p: Program, fields: Field[], needYou: string[]): { todos?: string[] } {
  // Only the in-person Needs list of things ("a YC account") reads them, so no other program carries them (the full
  // list stays under its cap).
  if (!p.in_person || !/^(a|an|the|your)\s/i.test(p.setup[0] ?? '')) return {};
  const todo = new Map(p.submission_requirements.map((r) => [r.key, r.todo]));
  const todos = unvouchedRequired(fields).map((f, i) => todo.get(f.key) ?? needYou[i]);
  return todos.length === needYou.length && todos.some((t, i) => t !== needYou[i]) ? { todos } : {};
}

function readyOf(row: ProgramRow, v: Verdict, facts: RepoFacts, now: Date, side: RecordContext | null, done: Set<string> = new Set()): Omit<ReadyProgram, 'n'> {
  const p = row.file;
  const rec = side ? { record: side.record, projectId: side.projectId, verifiedUsage: side.verifiedUsage } : null;
  const { fields, filled, facts_from_repo, repo_required, from_record, total, need_you } = prefill(row, facts, rec);
  const ruleYes = (v.rules.length > 0 && [...done].some((k) => k.startsWith('rule:'))) || usersYes(p, facts, done);
  return {
    program_id: row.id, title: p.title, money: moneyOf(p), max_award_usd: p.max_award_usd ?? null, category: categoryOf(p),
    closes_at: p.ends_at, closes_in: closesIn(p, now), long_shot: v.long_shot, in_person: p.in_person, submission_url: p.submission_url,
    ...(p.form ? { form: p.form } : {}),
    fields, filled, facts_from_repo, repo_required, from_record, need_you, total,
    // Lane 8 #8 (v6.1.10): the builder's answers are need_you itself, so the line and the count never disagree.
    needs: [...p.setup, ...need_you],
    ...todosOf(p, fields, need_you),
    setup: p.setup,
    rules: v.rules,
    ...(ruleYes ? { rule_yes: true as const } : {}),
    ...withStep(manifestStep(p, facts, rec)),
    // v3.9.2 (`apply_ready`): whether the agent can send it now, what stops it and the one next step.
    ...(flagOn('apply_ready') ? sendState(row, v, facts, rec?.record ?? null, fields, need_you, ruleYes) : {}),
  };
}
/** Fix round 1 (M6): a ready program another agent holds, without its agent step. Pure. */
const withoutStep = (r: Omit<ReadyProgram, 'n'>, held: boolean): Omit<ReadyProgram, 'n'> => {
  if (!held) return r;
  const { agent_step: _step, ...rest } = r;
  return rest;
};
/** L38-1: the agent step, when there is one. Pure. */
const withStep = (step: ManifestStep | null): { agent_step?: ManifestStep } => (step ? { agent_step: step } : {});

const gapOf = (row: ProgramRow, v: Verdict, done: Set<string> = new Set(), now?: Date, hit = false, unlikelyHere = false): Omit<GapProgram, 'n'> => {
  const again = lookedAgain(v.gaps, done);
  const left = now && closesWithinDate(row.file, now) ? closesIn(row.file, now) : null;
  return {
    program_id: row.id, title: row.file.title, money: moneyOf(row.file), max_award_usd: row.file.max_award_usd ?? null,
    category: categoryOf(row.file), closes_at: row.file.ends_at, gap: v.gaps[0], also: v.gaps.slice(1), rules: v.rules,
    // L46-10 (v6.1.22, ruling 2): the contract address comes first; the program's own setup waits for it.
    in_person: row.file.in_person, setup: v.gaps.some((x) => x.item === CONTRACT_ADDRESS.item) ? [] : row.file.setup, ...(again.length > 0 ? { looked_again: again } : {}),
    ...(left ? { closes_in: left } : {}),
    ...(hit ? { keyword_hit: true as const } : {}),
    ...(v.gaps.some((x) => x.item === 'repo:public') ? { public_first: true as const } : {}),
    ...(unlikelyHere ? { unlikely: true as const } : {}),
  };
};

/** L24-2 (v6.1.16 Task 11): the kind of the `Say` a one-program gap action offers, null when it offers none. Pure. */
const actionOffer = (action: string | null): OfferKind | null => {
  // L38 big 1 (v6.1.18 Task 10): a sign-in first is read by the action after it.
  const a = action?.replace(/^Sign in\b[^,]*, then s/, 'S') ?? null;
  return a === null ? null : /^Say "?do"?\b/.test(a) ? 'do' : /^Say yes if /.test(a) ? 'draft' : /^Say yes/.test(a) ? 'apply' : null;
};

/**
 * The verdict as the find list would render it, without the number, then its one action (v6.1.8, 1b): ready, yes and
 * EarnKit applies (or drafts, when the builder presses submit); a gap, its action (`gapAction`); not a fit or in
 * person, the line alone. The rules list only when asked (`withRules`), between the line and the action. With the
 * lines, the kind of the `Say` they offer (L24-2, v6.1.16 Task 11): "Your yes stands" only after an apply offer
 * (`lastOffer`); a program on the standing-approval list (`standing`, L24-13) closes on STANDING_ONE. Pure.
 */
function verdictText(row: ProgramRow, v: Verdict, ready: () => Omit<ReadyProgram, 'n'>, o: { linked: boolean; now: Date; draftOnly: boolean; rules: string[]; signIn: string | null; link?: string | null; done: Set<string>; lastOffer: OfferKind | null; standing: boolean }): { lines: string[]; offer: OfferKind | null } {
  const p = row.file;
  // v6.1.20: the program by its short title, its money in parentheses, then one state sentence.
  const title = shortTitle(p.title, p.short_title);
  if (v.status === 'no') return { lines: [notFitLine(title, moneyOf(p), v.reason ?? 'does not fit'), ...o.rules], offer: null };
  if (v.status === 'gap') {
    const g = { ...gapOf(row, v, o.done, o.now), title, n: 0 };
    // Review Focus 2 (v6.1.14): the proof gap's sign-in is asked once. L38 big 1 (v6.1.18 Task 10): inside the action,
    // first ("Sign in at {link} so I can check the repo, then ..."), never a line of its own.
    // L18-3 (v6.1.18): a program the builder sends closes on the draft, never on apply.
    // L1n-7 (v6.1.23): the users question closes as the default's does.
    const users = o.signIn ? null : usersLookup(g, { linked: o.linked, link: o.link ?? null, draftOnly: o.draftOnly });
    const action = users?.text ?? gapAction(g, o.signIn, o.draftOnly);
    // FR-1 (final fix): the step the action closes on is said there only, as in the list reply.
    const head = oneHead(g.title, g.money, g.closes_in ? `closes ${g.closes_in}` : null);
    // Review I2 (v6.1.23): "I fill in everything else" only for a program with a form EarnKit fills.
    const state = gapState(g, gapActionStep(g, o.signIn, o.draftOnly), hasForm(row));
    // The worst reply 3 (v6.1.23): a state that starts "needs" continues the head's sentence.
    const line = !state ? head : /^needs /.test(state) ? `${head.replace(/\.$/, '')} ${state}` : `${head} ${state}`;
    return { lines: [line, ...o.rules, action].filter((l): l is string => l !== null), offer: users?.offer ?? actionOffer(action) };
  }
  const r = { ...ready(), title, n: 0 };
  // L1j-7 (v6.1.17): an in-person program closes on its one action too.
  // L38 big 2 (v6.1.18 Task 10): one with an online form ends on a real yes: EarnKit drafts it for the builder to send.
  if (r.in_person) return hasForm(row) ? { lines: [inPersonState(r), ...o.rules, IN_PERSON_DRAFT], offer: 'draft' } : { lines: [inPersonState(r), ...o.rules, IN_PERSON_ONE], offer: null };
  if (o.standing) return { lines: [readyState(r, { standing: true }), ...o.rules, STANDING_ONE], offer: 'stop' };
  // Fix round 1 (v6.1.10): the yes stands only for a fully ready program, nothing left in need you. L1e-3 (v6.1.13): one
  // the builder submits too, in the draft wording. L24-2 (v6.1.16 Task 11): only after an apply offer.
  const said = r.rule_yes && yesStands(o.lastOffer);
  const stands = said && r.need_you.length === 0 ? [r.title] : [];
  const yesStandsFor = o.draftOnly ? [] : stands;
  const draftStands = o.draftOnly ? stands : [];
  // N3 (v6.1.12): the yes stands for one that still needs answers too; the closing names them, never a second yes.
  const yesWaits = said && r.need_you.length > 0 ? [{ title: r.title, needs: r.need_you, ...(o.draftOnly ? { draft: true as const } : {}) }] : [];
  // Review Focus 1 (v6.1.14): the closing names the needs of a yes that waits, so the line does not.
  // L38-30 (v6.1.18): the builder's own setup steps go in the closing, said there only.
  const first = stands.length === 0 && yesWaits.length === 0 ? ownSteps(r) : [];
  const c = closingLine({ ready: 1, draftOnly: o.draftOnly, gaps: 0, firstRule: null, inPerson: 0, held: 0, yesStands: yesStandsFor, draftStands, yesWaits, title: r.title, ...(first.length > 0 ? { setupFirst: first } : {}) });
  const shown = first.length > 0 ? { ...r, needs: r.needs.filter((x) => !first.includes(x)) } : r;
  const needs = yesWaits.length > 0 ? [] : o.linked ? shown.need_you : shown.needs.filter((x) => !shown.setup.includes(x));
  return { lines: [readyState(shown, { click: o.draftOnly, needs, stands: stands.length > 0 || yesWaits.length > 0 }), ...o.rules, c.text], offer: c.offer };
}

/** L1j-7 (v6.1.17): the one action of an in-person program's own reply. L38 big 2 (v6.1.18 Task 10): only when it has
 *  no online form. */
export const IN_PERSON_ONE = 'You apply in person; the guide has the steps.';
/** L38 big 2 (v6.1.18 Task 10): the one action of an in-person program's own reply when it has an online form: the yes
 *  to attending, and EarnKit drafts the form for the builder to send. */
export const IN_PERSON_DRAFT = 'Say yes and I draft it for you to send.';
/** L38 big 2: an online form EarnKit can draft: a submission link with fields to fill (every program has the link). Pure. */
const hasForm = (row: ProgramRow): boolean => !!row.file.submission_url && row.file.submission_requirements.length > 0;
/** L1l-4 (v6.1.19): an in-person program's own reply with no project and a form says so before its closing. */
export const ATTEND_ONE = 'You attend in person.';
/** L1l-8 (v6.1.19): the closing of a closed program's own reply when it was not sent here. */
export const CLOSED_ONE = COPY_V37.closedOne;
/** Fix round 1 (v6.1.19 Task 3, M3): the same with a project given. */
export const CLOSED_PROJECT_ONE = COPY_V37.closedProjectOne;
/** L1k-4 (v6.1.18): the closing of an open online program's own reply with no project. L1n-5 (v6.1.23): the ask names
 *  what to tell. */
export const NO_PROJECT_ONE = COPY_V37.noProjectOne;
/** L1n-5 (v6.1.23): a file name or a camelCase identifier, never said to the builder. */
const CODE_WORD = /\b[\w-]+\.(json|toml|ya?ml|md|js|ts|sol)\b|\b[a-z]+[A-Z][A-Za-z]*\b/;
/** L1n-5 (v6.1.23): rules shown in short on a lookup with no project; the rest are the guide's. */
export const RULES_IN_SHORT = 3;
/** L1n-5 (v6.1.23): the first sentence of a text, its full stop kept; '' for none. Pure. */
export const firstSentence = (text: string): string => {
  const t = text.trim();
  if (t === '') return '';
  const m = /^(.+?[.!?])(?=\s+[A-Za-z(]|$)/s.exec(t);
  return (m ? m[1] : `${t}.`).replace(/\s+/g, ' ');
};
/** L1n-5 (v6.1.23): a rule's first sentence, to its first semicolon, as a clause after "In short:": no full stop, the first letter lower-cased
 *  unless the first word is the program's own name or an acronym. Pure. */
const ruleClause = (rule: string, own: string): string => {
  // Its first clause: a rule's own semicolons would read as the next rule.
  const t = firstSentence(rule).replace(/[.!?]$/, '').split(/;\s+/)[0];
  const word = /^[A-Za-z]+/.exec(t)?.[0] ?? '';
  return /^[A-Z][a-z]/.test(word) && !own.includes(word) ? `${t.charAt(0).toLowerCase()}${t.slice(1)}` : t;
};
/**
 * L1n-5 (v6.1.23): what a lookup with no project says after the head, each part with its leading space: the
 * description's first sentence, then "In short: {a}; {b}; {c}." (the first sentence of each of the first three rules,
 * "; and {k} more in the guide" past three). Pure.
 */
export function briefTail(p: Pick<Program, 'title' | 'organizer' | 'description'>, rules: string[]): string {
  const desc = firstSentence(p.description ?? '');
  const own = `${p.title} ${p.organizer ?? ''}`;
  // A clause naming a file or a code identifier ("farcaster.json", "accountAssociation") stays in the guide.
  const shown = rules.map((r) => ruleClause(r, own)).filter((r) => r !== '' && !CODE_WORD.test(r)).slice(0, RULES_IN_SHORT);
  const more = rules.length - shown.length;
  const short = shown.length > 0 ? ` In short: ${shown.join('; ')}${more > 0 ? `; and ${more} more in the guide` : ''}.` : '';
  return `${desc ? ` ${desc}` : ''}${short}`;
}

/** v3.9.3: the builder line once a program the catalog lacks is asked for. */
export const ADD_ASKED = (name: string) => `I asked EarnKit to add ${echoName(name)} from its official page. It is listed once that page is checked.`;
/** v3.9.3: the builder line when today's requests to add a program are spent. */
export const ADD_LIMITED = (name: string) => `${echoName(name)} is not in the EarnKit catalog yet, and today's requests to add programs are used up. Try again tomorrow.`;
/**
 * v3.9.3: the agent note beside ADD_ASKED: nothing is guessed, find again later. v3.9.4: with the private row saved
 * meanwhile (`private_rows`), its id and how to go on (`UNLISTED_NOTE`) in place of "nothing else was written".
 */
export const ADD_ASKED_NOTE = (already: boolean, privateId?: string, liveLine?: string): string => privateId
  ? [`${already ? 'A request to add this page to the catalog was already recorded' : 'Recorded a request to add this page to the catalog'}; saved it as private program ${privateId}, for this builder only.`, UNLISTED_NOTE(true, privateId, liveLine)].join(' ')
  : [
    already ? 'A request to add this page to the catalog was already recorded; nothing else was written.' : 'Recorded a request to add this page to the catalog; nothing else was written.',
    'EarnKit adds it once the official page is verified, never guessing its reward, deadline or form. Call find with it again after it is in the catalog.',
  ].join(' ');

/**
 * v3.9.3: find with a name the catalog lacks and its official page (no catalog program at that page: the resolver
 * looked): the request is recorded (`requestProgram`) and said, or refused over the day's limit. v3.9.4: with
 * `private_rows` on, the caller's private row is saved too, so its id exists at once; off, nothing but the request.
 */
async function askToAdd(ctx: FindContext, name: string, url: string): Promise<ProgramReply> {
  const out = await requestProgram(ownerOf(ctx), name, url, ctx.now);
  const base = { program: null, fields: [], guide: null, rules: [], linked: ctx.builderId !== null };
  if ('limited' in out)
    return refuse({ ...base, show_to_builder: ADD_LIMITED(name), agent_note: "Nothing was recorded: today's limit of requests to add a program is spent. Try again tomorrow." });
  const saved = flagOn('private_rows') ? await savePrivate(ownerOf(ctx), { title: cleanText(name, 120), url: requestUrlOf(url) }, ctx.now, { createOnly: true }) : null;
  // v3.9.5: the form's fields from the caller's own page (the draft check's flag), as a later find would read them.
  const live = flagOn('draft_check') ? await findForm(ctx, url) : null;
  const liveKeys = live?.ok ? { fields: liveFieldsAsFields(live.fields), ...liveReplyKeys(live) } : {};
  const unread = live && !live.ok ? [FIELDS_UNREAD(live.why)] : [];
  if (!saved || 'limited' in saved)
    return { ...base, ...liveKeys, show_to_builder: ADD_ASKED(name), agent_note: [ADD_ASKED_NOTE('already' in out), ...(saved ? [PRIVATE_NOT_SAVED] : []), ...(live?.ok ? [LIVE_FIELDS_NOTE(live, 'and the same name')] : unread)].join(' ') };
  return {
    ...base, ...liveKeys, show_to_builder: `${ADD_ASKED(name)}${ADD_HELD}`,
    agent_note: [ADD_ASKED_NOTE('already' in out, saved.program.id, live?.ok ? LIVE_FIELDS_NOTE(live, saved.program.id) : undefined), ...unread].join(' '),
    unlisted_program: unlistedOf(saved.program, saved.program, { pending: true, from: 'builder' }),
  };
}

/** v3.9.4: the agent line when the day's private rows are spent: the request stands, no id. */
const PRIVATE_NOT_SAVED = "Today's limit of new private programs is spent, so it was not saved as a private program; the request stands.";

/**
 * v3.9.4: find on a private or pending program (`resolveProgram`): not refused, nothing invented. It says the program
 * is not checked yet (or private), returns what the builder's row or the request holds as `unlisted_program`, and the
 * agent hears how to go on (`UNLISTED_NOTE`). With `program_url`, the request for that page is filed (one row per page:
 * an existing one is `already`); a private row found by name alone files none (its page may not be public).
 *
 * Review fixes: the caller's own name and page win over the request's (S1, S2a); a pending program becomes the caller's
 * private row (`private_rows`) only with the caller's own page (S2b: a request matched by name alone is ownerless,
 * unverified input, so it is returned marked as such and nothing is saved); the save only ever creates (B1).
 */
async function unlistedReply(ctx: FindContext, found: Extract<Resolved, { kind: 'private' | 'pending' }>, name: string, programUrl: string | undefined, problems: string[]): Promise<ProgramReply> {
  const owner = ownerOf(ctx);
  const base = { program: null, fields: [], guide: null, rules: [], linked: ctx.builderId !== null, ...(problems.length > 0 ? { problems } : {}) };
  let p = found.kind === 'private' ? found.program : null;
  const req = found.kind === 'pending' ? found : null;
  const named = name && !/^https:\/\//i.test(name) ? cleanText(name, 120) : '';
  const title = p?.title ?? (named || req!.title);
  const page = req?.page;
  const asked = programUrl ? await requestProgram(owner, title, programUrl, ctx.now) : null;
  const pending = found.kind === 'pending' || found.requested || (asked !== null && !('limited' in asked));
  let notes: string[] = [];
  if (req && !page) notes = [BY_NAME_ONLY(title)];
  // Re-review 2: by the page alone the title is the request's free text: no row is saved under it.
  else if (req && !named && flagOn('private_rows')) notes = [BY_PAGE_ONLY(title)];
  else if (req && page && flagOn('private_rows')) {
    const saved = await savePrivate(owner, { title, url: page }, ctx.now, { createOnly: true });
    if ('limited' in saved) notes = [PRIVATE_NOT_SAVED];
    else {
      p = saved.program;
      notes = [`${saved.created ? 'Saved it as' : 'It is'} private program ${p.id}, for this builder only.`];
    }
  }
  const show = pending ? `${PENDING_LINE(title)}${p ? PENDING_HELD : ''}` : PRIVATE_HELD_LINE(title);
  const lead = asked && 'already' in asked ? ['A request to add this page to the catalog was already recorded.'] : asked && 'recorded' in asked ? ['Recorded a request to add this page to the catalog.'] : [];
  // v3.9.5: the form's fields from the live page (the draft check's flag): the caller's own row's page, or the page they
  // gave; never the page of a request matched by name alone (ownerless, unverified input).
  const formPage = p?.url ?? page;
  const live = flagOn('draft_check') && formPage ? await findForm(ctx, formPage) : null;
  const checkId = p?.id ?? 'and the same name';
  return {
    ...base,
    ...(live?.ok ? { fields: liveFieldsAsFields(live.fields), ...liveReplyKeys(live) } : {}),
    show_to_builder: `${show}${givenLine(p, ctx.now)}`,
    agent_note: [...lead, ...notes, UNLISTED_NOTE(pending, p?.id, live?.ok ? LIVE_FIELDS_NOTE(live, checkId) : undefined), ...(live && !live.ok ? [FIELDS_UNREAD(live.why)] : [])].join(' '),
    unlisted_program: unlistedOf(p, { title, url: page ?? req?.url ?? '', urlFromRequest: !!req && !page }, { pending, from: found.kind === 'private' ? 'builder' : 'request' }),
  };
}

/** Fix round 1 (I1, v6.1.18 Task 8): a verdict's rule items, as a remembered gap's `rules` (left out when none). Pure. */
const ruleItemsOf = (gaps: Gap[]): { rules?: string[] } => {
  const items = gaps.filter((g) => g.kind === 'rule').map((g) => g.item);
  return items.length > 0 ? { rules: items } : {};
};

/**
 * One program: its file, its fields (for the project, when given) and the verdict, said as the find line says it.
 * v3.9.4: null for a page alone (no `id`) that names nothing, so the caller answers with the list.
 */
async function oneProgram(ctx: FindContext, id: string, project: Project | null, projectId: string | undefined, ask: string | undefined, key: string, given: string[] = [], programUrl?: string): Promise<ProgramReply | null> {
  // v6.1.9: the id, or what the builder calls it ("yc", "Y Combinator"), when it names one program; F4 (v6.1.12): its
  // organizer too, and several are asked about. L35-6 (v6.1.16.1 Task 2): a list reference ("#3", "3.", "No. 3",
  // "three") is the last list's program; any other reference falls to the name lookup.
  const lastList = await lastListIds(ctx.installationId);
  // L45-14 (v6.1.19): EarnKit's own program page link is that program's id.
  id = programIdOf(id);
  const ref = (await getProgram(id)) ? null : listRef(id, lastList);
  if (ref) id = ref;
  // v3.9.4: the catalog by id or name, the caller's private row, the catalog by page, a pending request
  // (`resolveProgram`, as track resolves it).
  let found = await resolveProgram(ownerOf(ctx), id, { url: programUrl, now: ctx.now, privateOn: flagOn('private_rows') });
  // Re-review 1: a private row by name with program_url where a catalog program already sits is answered as that
  // program, and no request is filed for a page the catalog holds (a later by-name request match could lead to it).
  const listedAt = found.kind === 'private' && programUrl ? await catalogAtPage(programUrl, ctx.now) : null;
  if (listedAt) found = { kind: 'catalog', row: listedAt, by: 'page' };
  const row = found.kind === 'catalog' ? found.row : null;
  const suggest = found.kind === 'none' ? found.suggest : [];
  if (!id && found.kind === 'none') return null;
  // M4 (v6.1.19): a bare number the last list does not hold says so, never the unknown-program line.
  const miss = row ? null : listMiss(id, lastList);
  // L24-2 (v6.1.16 Task 11): the last offer this installation showed, read before this reply replaces it.
  const lastOffer = await lastOfferOf(ctx.installationId);
  await markOffer(ctx.installationId, null, ctx.now);
  // v3.9.4: a private or pending program is returned as it is known, never refused.
  if (miss === null && (found.kind === 'private' || found.kind === 'pending')) return unlistedReply(ctx, found, id, programUrl, given);
  // v3.9.3: a name the catalog lacks, with its official page (no catalog program there: the resolver looked): the
  // request to add it is recorded.
  if (!row && miss === null && programUrl !== undefined && catalogMiss(suggest, id)) return askToAdd(ctx, id, programUrl);
  // L29-9, L29-15 (v6.1.16 Task 15): a refusal (isError), a question for the builder and the way on for the agent.
  if (!row)
    return refuse({
      // L1j-2 (v6.1.17), v3.9.3: with no program to offer, the name the builder gave is not in the catalog.
      show_to_builder: miss !== null ? LIST_GONE(miss) : unknownProgramLine(suggest, id),
      agent_note: [
        ...(miss === null && catalogMiss(suggest, id) ? [CATALOG_ADD_NOTE] : []),
        'program_id takes the id or the name; a list number maps to the id in the JSON. Call find with the project for the programs it fits.',
      ].join(' '), program: null, fields: [], guide: null, rules: [], linked: ctx.builderId !== null,
    });
  // Final fix (v6.1.12, I2): matched by another name, the first line names the program (every line here leads with it).
  const renamed = row.id !== id;
  id = row.id;
  const p = row.file;
  // v6.1.20: the builder reads the short title.
  const short = shortTitle(p.title, p.short_title);
  // reviewers_contact is the owner's only: never in a tool reply (security M1).
  const { reviewers_contact: _owner, ...pub } = p;
  // L38-1 (v6.1.18 Task 11): a manifest program the builder started is read again for a push since (the agent wrote the
  // funding file, pushed, then called track started), so its URL fills the field.
  const startedAt = project && wantsManifest(p) ? (await claimed(ownerOf(ctx), (x) => x === key || (x !== null && x === projectId))).get(id)?.since : undefined;
  const facts = project ? await factsOf(project, ctx, key, startedAt ? new Date(startedAt) : null) : EMPTY_FACTS;
  // Linked: the record fills first, as in the match. With a project, the same record side the list reads (the
  // 24-hour rule), so the two gate on the same tier (v6.1.8 final fix, I3); with none, the stored record alone.
  const side = ctx.builderId !== null && project
    ? await recordSide({ builderId: ctx.builderId, now: ctx.now, projectId, facts, read: readerOf(ctx) })
    : null;
  const rec: RecordContext | null = side ?? (ctx.builderId === null ? null : await storedRecordContext(ctx.builderId, projectId, facts.repo_url, null));
  const { fields } = prefill(row, facts, rec);
  const fitted = fields.some((f) => f.from === 'record');
  // Done steps are the project's own (v6.1.10 L1c-1); a track after this one without a project marks them on it.
  if (project) await rememberProject(ctx.installationId, key);
  // L1e-4 (v6.1.13): a project item (users) done on any program of the project counts here; a yes said is this program's own.
  const doneHere = project ? await doneOn(ownerOf(ctx), key) : null;
  const done = doneHere?.of(id) ?? new Set<string>();
  const ownDone = doneHere?.own.get(id) ?? new Set<string>();
  const verdict = project ? gateFor(side, facts)(evaluate(row, facts, done, ctx.now), row) : undefined;
  // L24-29 (v6.1.16 Task 11): the project's problems, as the list reply carries them.
  const problems = project ? [...given, ...(facts.problems ?? []), ...(side?.problems ?? [])] : [];
  const left = closesIn(p, ctx.now);
  // L23-2 (v6.1.16): open or closed from the clock (`isOpenAt`, `closedAt`), whatever status the daily run last wrote.
  const open = isOpenAt(p, ctx.now);
  const closed = closedAt(p, ctx.now);
  // Fix round 1 (M1): an upcoming program past its start reads open, as isOpenAt says.
  const upcoming = statusAt(p, ctx.now) === 'upcoming';
  const when = closed ? 'closed' : upcoming ? null : left ? `closes ${left}` : 'rolling';
  const read = guideText(row, ctx.now);
  // v3.9.2: an email program the record lets the agent send says the agent sends it.
  const guide = read.submit === 'You send it.' && rec && !builderPresses(p, rec.record.policy) ? { ...read, submit: 'Your agent sends it.' } : read;
  // The rules list stays in guide.rules; the builder sees it only with no project (no verdict to give) or on asking.
  const guideRules = !project || ask === 'rules' ? guideLines(guide) : [];
  // L1n-5 (v6.1.23): a lookup with no project and no ask for the rules reads short (`briefTail`).
  const brief = !project && ask !== 'rules';
  // Their rules: what the program requires that EarnKit cannot check, each its own line after the money (v6.1.6).
  const rules = ruleNotes(p);
  // Fix round 1 (I1, v6.1.18 Task 8): this look lists the program's open rules; a yes to it confirms those.
  if (project && verdict?.status === 'gap' && verdict.gaps.some((g) => g.kind === 'rule') && key === (await lastProjectKey(ctx.installationId)))
    await rememberGap(ctx.installationId, id, { what: verdict.gaps[0].what, kind: verdict.gaps[0].kind, item: verdict.gaps[0].item, rules: ruleItemsOf(verdict.gaps).rules });
  // L16-7 (v6.1.16): a program with a result shows the result, never a yes, a step or a sign-in.
  // L28-4 (v6.1.16 Task 14): this project's result only.
  const result = project ? await resultOf(ownerOf(ctx), id, key) : null;
  if (result) {
    const words = resultWords(result.status, result.amounts);
    return {
      show_to_builder: paragraphs(oneHead(short, moneyOf(p)), `${words[0].toUpperCase()}${words.slice(1)}.`),
      agent_note: 'This program already has a result; nothing to send.',
      program: pub, fields, guide, ...(verdict ? { verdict } : {}), rules, linked: ctx.builderId !== null,
    };
  }
  // An upcoming program opens with when it opens, and offers nowhere to apply yet (v6.1.7, C10).
  const opens = (p.opens_note ?? 'no date announced').trim().replace(/\.+$/, '');
  // The builder presses submit: yes drafts it for them to send (C44).
  // v3.9.2: an email program the record lets the agent send is drafted and sent by the agent.
  const draftOnly = builderPresses(p, rec?.record.policy);
  // Unlinked, with the proof among the gaps: the sign-in sentence with its link, once, as the list closes (v6.1.14); the
  // action itself when it is the one step left.
  const signStep = open && ctx.builderId === null && verdict?.status === 'gap' && !p.in_person && hasProof(verdict.gaps);
  // L1n-7 (v6.1.23): signed out, the users question carries the sign-in link too.
  const usersStep = open && ctx.builderId === null && verdict?.status === 'gap' && !p.in_person && verdict.gaps.some((x) => x.kind === 'users') && verdict.gaps.filter((x) => x.kind !== 'rule').every((x) => x.kind === 'users');
  const link = signStep || usersStep ? await linkOf(ctx) : null;
  // Fix round 1 (v6.1.14, F2): with no link to give, the sign-in is still said, without one.
  // Fix round 1 (M6): "the repo" only with a repo link; else the proof's bar.
  const signIn = signStep ? signInCheck(link, Boolean(project?.repo_url), proofBarOf(verdict.gaps) ?? 'used') : null;
  // L23-18 (v6.1.16): a closed program the builder sent says when, and when results come.
  const sent = closed ? await sentOf(ownerOf(ctx), id, key) : null;
  const due = sent ? resultsDateOf(row) : null;
  // L23-8 (v6.1.16): another agent of the builder's holds a live claim on it: that is said in place of the yes.
  const hold = open ? (await claimed(ownerOf(ctx), (x) => x === key || (x !== null && x === projectId))).get(id) : undefined;
  const heldSince = hold && !hold.held && hold.by !== ctx.installationId && Date.parse(hold.since) > ctx.now.getTime() - CLAIM_HOURS * 3_600_000 ? hold.since : null;
  // L24-13 (v6.1.16 Task 11): a ready program the standing approval sends alone (the list's tonightOf over this one).
  const policy = side?.record.policy ?? (ctx.builderId !== null ? rec?.record.policy : undefined);
  const standing = open && !heldSince && !hold?.held && verdict?.status === 'ready' && !p.in_person && policy?.auto_apply === true && rec !== null
    && tonightOf({
      auto_apply: true, max_per_night: policy.max_per_night,
      auto_sent_today: await autoSentSince(ownerOf(ctx), new Date(ctx.now.getTime() - 86_400_000)),
      ready: [{ ...readyOf(row, verdict, facts, ctx.now, rec, ownDone), n: 1 }], blockers: blockersOf([row], rec.record),
    }).list.length === 1;
  const said = !closed && !upcoming && verdict
    ? verdictText(row, verdict, () => withoutStep(readyOf(row, verdict, facts, ctx.now, rec, ownDone), heldSince !== null), { linked: ctx.builderId !== null, now: ctx.now, draftOnly, rules: guideRules, signIn, link, done, lastOffer, standing })
    : null;
  let offer: OfferKind | null = said?.offer ?? null;
  const show = closed
    // Low 20 (v6.1.13), L23-20 (v6.1.16): closed is said once, and a closed program's rules are not listed.
    ? sent
      ? [oneHead(short, moneyOf(p)), `Closed. You applied ${dayWords(sent, ctx.now)}; results ${due ? dayWords(due, ctx.now) : 'not announced'}.`]
      // L1l-8 (v6.1.19): a closed program not sent here ends on what to do next; closed is still said once.
      // Fix round 1 (M3): with a project given, the way on never asks for the project.
      : [oneHead(short, moneyOf(p)), project ? copy().closedProjectOne : copy().closedOne]
    : upcoming
      ? brief
        ? [`${oneHead(short, moneyOf(p))} Not open yet: ${opens}.${briefTail(p, guide.rules)}`]
        : [`${oneHead(short, moneyOf(p))} Not open yet: ${opens}.`, ...rules.map(ruleAsk), ...guideRules]
      : said
        ? said.lines
        // L1j-7 (v6.1.17 fix round 1 M1): an open in-person program ends on its one action with no project too. L1k-4
        // (v6.1.18): an online one ends on the ask for the project, never on a rules bullet.
        // L38 big 2 (v6.1.18 Task 10): an in-person one with an online form asks for the project, as an online one does.
        // L1l-4 (v6.1.19): an in-person one with a form still says so before the project ask.
        // L1n-5 (v6.1.23): with no project (and no ask for the rules), one line and the ask: the description's first
        // sentence and three rules in short; the guide holds the rest.
        : brief
          ? [`${oneHead(short, moneyOf(p), when)}${briefTail(p, guide.rules)}${p.in_person && hasForm(row) ? ` ${ATTEND_ONE}` : ''}`, p.in_person && !hasForm(row) ? IN_PERSON_ONE : copy().noProjectOne]
          : [oneHead(short, moneyOf(p), when), ...rules.map(ruleAsk), ...guideRules, ...(p.in_person && hasForm(row) ? [ATTEND_ONE] : []), p.in_person && !hasForm(row) ? IN_PERSON_ONE : copy().noProjectOne];
  if (heldSince) {
    const heldLine = `Another agent of yours started this one on ${dayWords(new Date(heldSince), ctx.now)}.`;
    // The yes line (the ready closing, last) gives way to it; any other reply gets it as its last line.
    // L38 big 2 (v6.1.18 Task 10): an in-person draft yes gives way too.
    if (verdict?.status === 'ready' && (!p.in_person || show.at(-1) === IN_PERSON_DRAFT)) {
      show[show.length - 1] = heldLine;
      offer = null;
    } else if (show.at(-1) === IN_PERSON_ONE || show.at(-1) === copy().noProjectOne) show.splice(show.length - 1, 0, heldLine);
    // Fix round 1 (N1, v6.1.17): the in-person action stays last, the held line before it (L1k-4: the project ask too).
    else show.push(heldLine);
  }
  const real = verdict?.status === 'gap' ? verdict.gaps.filter((g) => g.kind !== 'rule') : [];
  // L38-1 (v6.1.18 Task 11): a ready program whose form takes a manifest not yet in the repo: what the agent writes.
  const step = open && verdict?.status === 'ready' && !heldSince ? manifestStep(p, facts, rec) : null;
  // L47-6 (v6.1.22): a win from an earlier round is its own sentence after the program's state, never the reply's Say.
  const earlier = project ? await earlierWinOf(ownerOf(ctx), id, key) : undefined;
  if (earlier !== undefined) {
    const at = Math.min(closed ? 1 : 0, show.length - 1);
    const line = EARLIER_WIN(earlier ? amountsText(earlier) || null : null);
    if (at === show.length - 1 && show.length > 1) show.splice(at, 0, line);
    else show[at] = `${show[at]} ${line}`;
  }
  if (renamed && !show[0]?.includes(short)) show.unshift(`${short}.`);
  await markOffer(ctx.installationId, offer, ctx.now);
  const dropped = droppedNote(problems);
  return {
    // v6.1.20: a blank line before the one action.
    show_to_builder: show.length > 1 ? paragraphs(show.slice(0, -1), show.at(-1)) : show.join('\n'),
    agent_note: (open
      ? !project
        ? ['Call find with the project for whether you fit.', ...(copy().openNote ? [copy().openNote] : [])]
        : verdict?.status === 'no'
          ? ['It does not fit this project: draft nothing and submit nothing unless the builder asks again with a project it fits.']
          : [
              `Draft from fields: ${fitted ? `'record' and 'earnkit' values as given, ${CUT_NOTE}` : "'earnkit' values as given"}; ${AGENT_FIELDS}`,
              ...(fields.some((f) => f.from === 'earnkit' && f.fit === 'cut') ? [EARNKIT_CUT_NOTE] : []),
              ...(verdict?.gaps.some((g) => g.kind === 'rule') ? [RULE_NOTE] : []),
              ...(real.length === 0 && !verdict?.gaps.some((g) => g.kind === 'rule') ? [] : [SAME_PROJECT]),
              ...(link ? ['Show the sign-in link once as the reply gives it; once the builder has signed in, call find with program_id again.'] : []),
              ...(real.length === 0 || (link && signInOnly(real)) ? [] : canDo(real)
                ? ['On "do": make the gap\'s change (its details carry the docs), push, call track with gap_done and the gap\'s item, then call find with program_id again.']
                : ['The builder makes each change (never deploy a contract for them); when they say it is done, call track with gap_done and the gap\'s item, then call find with program_id again.']),
              // L46-10 (v6.1.22, ruling 2): the audit programs' contract address goes in the project.
              ...(real.some((g) => g.item === CONTRACT_ADDRESS.item) ? [CONTRACT_ADDRESS_NOTE] : []),
              // L1n-7 (v6.1.23): the users question's yes; review I4: with a rule beside it, the one yes is both.
              ...(/^Do real people use it\b/.test(show.at(-1) ?? '') || USERS_V38.test(show.at(-1) ?? '') ? [...(copy().usersOneNote ? [copy().usersOneNote] : []), USERS_NOTE] : []),
              ...(isUsersRuleSay(show.at(-1) ?? '') && verdict ? [USERS_RULE_NOTE(verdict.gaps.filter((x) => x.kind === 'rule').map((x) => x.item))] : []),
              ...(fitted ? ['Fit approved answers by cutting, never by adding; the style contract travels on each field.'] : []),
              ...(step ? [MANIFEST_NOTE] : []),
              ...(side?.problems.includes(NO_RECORD_PROJECT) ? [NO_PROJECT_NOTE] : []),
              ...(verdict?.status === 'gap' && contractLookedAgain(gapOf(row, verdict, done)) ? [CONTRACT_NOTE] : []),
              ...(ask === 'rules' ? [] : ["The program's rules are in guide.rules; show them only when the builder asks, or call again with ask 'rules'."]),
              ...(standing ? [standingNote([id]), STOP_NOTE] : []),
              ...(dropped ? [dropped] : []),
            ]
      : ['It takes no entries now: draft nothing and submit nothing. Call find with the project for what is open.']
    ).concat(heldSince ? ["Claimed by another of the builder's agents: do not submit it."] : [])
      // v3.8 E6 (decision 21): the label the official-page check set; the record already says the builder sends it.
      .concat(p.new_organizer ? [NEW_ORGANIZER_NOTE] : [], p.info_only ? [INFO_ONLY_NOTE] : []).join('\n'),
    program: pub,
    fields,
    guide,
    ...(verdict ? { verdict } : {}),
    ...withStep(step),
    rules,
    ...(problems.length > 0 ? { problems } : {}),
    ...(link ? { sign_in: link } : {}),
    linked: ctx.builderId !== null,
  };
}

/** L1i-6 (v6.1.16.1): a names-and-money line: "{title}, {money}, closes Dec 6, in person." (the close only when it has
 *  one, `closesWords`). Pure. */
export const openLine = (p: Program, now: Date): string => {
  const closes = closesIn(p, now) && closeDay(p, now) ? closesWords(p.ends_at!, now, programZone(p)) : null;
  // v6.1.20: the short title, then the money, the close and in person in parentheses.
  return `${shortTitle(p.title, p.short_title)} (${[moneyOf(p), ...(closes ? [closes] : []), ...(p.in_person ? ['in person'] : [])].join(', ')}).`;
};

/** v6.1.20: a program rule on its own reply, as one yes the builder gives (no "Their rule:" label). Pure. */
export const ruleAsk = (note: string): string => `It needs one yes from you: ${midSentence(note)}.`;
/** L46-4 (v6.1.20): a category filter with nothing to show. Pure. */
export const emptyFilterLine = (name: string, open: number): string =>
  `Nothing open fits that filter for ${name}. ${open} program${open === 1 ? ' is' : 's are'} open in all.`;
/** Review I4 (v6.1.20): the empty filter's one Say. */
export const EMPTY_FILTER_SAY = 'Say all and I list them.';
/** v6.1.20: the open list's ask with no project. */
export const OPEN_ASK = COPY_V37.openAsk;
/** L38-13 (v6.1.18): the agent line that maps the open full list's numbers to programs. Pure. */
export const openNumbersNote = (ids: string[]): string =>
  `The full list's numbers are these program_ids in order: ${ids.map((id, i) => `${i + 1} ${id}`).join(', ')}. When the builder says a number, call find with that program_id and the project.`;
/** L1i-5 (v6.1.16.1): the agent line beside the full list's number ask. */
export const FULL_NUMBER_NOTE = "When the builder says a number from the full list, call find with that item's program_id.";
/** The open programs as a list, for a find with no project. `name` (L1g-2, v6.1.15): the name a project that could not
 *  be read still gave, so the closing asks for what it does by that name. */
async function openList(ctx: FindContext, problem: string | null, name: string | null = null, all = false): Promise<FindReply> {
  const programs = await listOpenPrograms(ctx.now);
  // Fix round 1 (M4, L29-26 v6.1.16 Task 15): within the 10-line budget: the first OPEN_SHOWN, then the count (template
  // row 12, v6.1.15: its own sentence). L1i-4 (v6.1.16.1): filter.all lists every open program, no cap. L1i-6: each line
  // keeps its close and in person.
  const shown = all ? programs : programs.slice(0, OPEN_SHOWN);
  // L38-13 (v6.1.18): the full list numbers its rows, as every other list does; the agent note maps them.
  const lines = shown.map((r, i) => `${all ? `${i + 1}. ` : ''}${openLine(r.file, ctx.now)}`);
  const ledger = await summary(ownerOf(ctx), programs, ctx.now);
  // L29-1, L29-2 (v6.1.16 Task 15): the applications by name whenever there are any, project or not; then the ask for
  // the project is one line, in place of the open list.
  const applications = await applicationsOf(ownerOf(ctx));
  const appsLine = applicationsLine(applications, ctx.now);
  const link = ctx.builderId === null ? await linkOf(ctx) : null;
  const notice = await linkedNotice(ctx, link);
  // v3.8 E15: after an unlink the notice carries the sign-in link, so the closing does not ask it again.
  const signInShown = link !== null && notice !== null && notice.includes(link);
  const ask = name ? copy().describeName(name) : ctx.builderId !== null ? copy().openAskLinked : signInShown ? copy().openAskUnlinked : copy().openAsk;
  // v6.1.20: one opening with the count, then the nearest five (or every one in the full list), each a sentence.
  const count = `${programs.length} program${programs.length === 1 ? '' : 's'}`;
  const opening = all || programs.length <= OPEN_SHOWN ? `Open now: ${count}, nearest first:` : `Open now: ${count}. The ${OPEN_SHOWN === 5 ? 'five' : OPEN_SHOWN} nearest:`;
  const head = appsLine ? [appsLine] : programs.length > 0 ? [opening, '', ...lines] : [];
  const action = appsLine || programs.length > 0 ? ask : 'Nothing is open right now. Ask again any time and I show what is new.';
  // After an unlink the notice carries the link, in place of the plain sign-in line.
  const unlinkedNow = ctx.builderId === null && notice !== null;
  // Linked, the report a project find would give from this agent's last find (fix round 1): what moved, the answers
  // that wait again (C48) and what was sent under standing approval, in the closing block, since this find stamps.
  const report = ctx.builderId === null ? null : await linkedReport(ctx, programs);
  const closing = report ? [sinceLine(report, ctx.now), ...reportLines(report), notice].filter(Boolean).join(' ') : '';
  const extras = (unlinkedNow ? [notice] : report ? [closing] : [notice]).filter(Boolean) as string[];
  const before = [...head.filter(Boolean), ...extras];
  // L18-4 fix round 1 (v6.1.18 Task 4): a find with no project asks about every open sent question, as plain questions
  // before the ask (which stays last, L1j-6), within the 10 lines; only the ones shown are marked.
  const sentAll = await sentAsksOpen(ctx.installationId, await askSent(ownerOf(ctx), programs, ctx.now), ctx.now);
  // L41-11 (v6.1.19): one line for them all, three named; L41-7: each with its project.
  const sentShown = OPEN_LINES - 1 - before.length > 0 ? sentAll.slice(0, 3) : [];
  // L47-4 (v6.1.22): each ask is marked with its project.
  await markSentAsked(ctx.installationId, ownerOf(ctx), sentShown.map((a) => ({ program_id: a.program_id, project_id: a.project_id })), ctx.now);
  const sentAsk = sentQuestion(sentShown.map((a) => (a.project ? `${a.title} (${a.project})` : a.title)));
  const sentNoteOpen = sentNote({ ask_sent: sentShown, released: [] });
  const reply = {
    // One line each, no blank lines (fix round 1, M4).
    // L1j-6 (v6.1.17 fix round 1 I3): the ask is last; the sign-in, the notice or the report before it.
    // L38-31 (v6.1.18): no sign-in line: with no project, signing in buys the builder nothing yet (sign_in stays in the JSON).
    // L18-4 (v6.1.18 Task 4): the open sent questions after it, before the ask.
    // L41-7 (v6.1.19): the closing carries both answers in one Say.
    // v6.1.20: the list, then what else there is to say, then the ask, apart by blank lines.
    show_to_builder: paragraphs(head, extras, openListLines([], sentAsk, sentShown.length, action, action === ask)),
    agent_note: [
      ...(problem ? [`The project was not read: ${problem}.`] : []),
      'Pass the project next time (name, description, repo_url, chains, live_url) so EarnKit can match it and pre-fill each form.',
      ...(all && !appsLine && shown.length > 0 ? [openNumbersNote(shown.map((r) => r.id))] : []),
      ...(sentNoteOpen ? [`${sentNoteOpen} Pass the project each was started for.`] : []),
      // v3.8 E15: the agent passes the project it is in; the builder is not asked (empty on main's copy).
      ...(copy().openNote ? [copy().openNote] : []),
    ].join('\n'),
    since: report?.since ?? { from: null, new: [], changed: [], closing: [] },
    ready: [], gaps: [], ledger, applications, ask_outcome: [], ask_sent: sentShown, as_reported: false, ...unlinkedPart(), linked: ctx.builderId !== null,
    ...(report ? { applied_overnight: report.applied_overnight, ...(report.approvals_again ? { approvals_again: report.approvals_again } : {}) } : {}),
    ...(link && notice !== DELETED_NOTICE ? { sign_in: link } : {}), linked_notice: notice,
  };
  // A find with no project is a find too (v6.1.8 C47): the linked notice shows once. The gaps stay as they were.
  await markFind(ctx.installationId, ctx.now);
  await noticeTaken(ctx, notice);
  return reply;
}

/**
 * L41-7 (v6.1.19): the open list's lines: the sent question (if any) before one closing Say that carries both answers
 * ("Say sent, or tell me which project and I match it."); with nothing open (`asks` false) the action first and the
 * question with its own Say last. Pure.
 */
export function openListLines(before: string[], sentAsk: string | null, n: number, action: string, asks: boolean): string[] {
  if (!sentAsk) return [...before, action];
  if (asks) return [...before, sentAsk, copy().sentOr(n, lowerFirst(action))];
  return [...before, action, `${sentAsk} ${sentSay(n)}`];
}

/** A linked open list's report from this agent's last find: since, the overnight sends and the answers waiting again. */
async function linkedReport(ctx: FindContext, programs: ProgramRow[]) {
  const owner = ownerOf(ctx);
  const last = await lastFindAt(ctx.installationId);
  const record = await getRecord(ctx.builderId!);
  return {
    since: await since(owner, last, programs, [], ctx.now),
    ready: [] as ReadyProgram[],
    applied_overnight: await appliedOvernight(owner, last),
    approvals_again: unapprovedSince(record, last),
  };
}

/**
 * Linked since the last find: the sentence that says to which GitHub account. Unlinked on /me since (v6.1.7 B10):
 * the unlinked line with `link`; the account deleted since: DELETED_NOTICE (v6.1.8 C51); each shown once: `noticeTaken` clears it after the reply is built, so a throw on the way
 * keeps it for the next find. Else null. Read before markFind.
 */
const linkedNotice = async (ctx: FindContext, link: string | null) => {
  if (ctx.builderId === null) {
    // The account was deleted (v6.1.8 C51): that line alone; unlinked on /me: the line with the sign-in link.
    const why = await unlinkedReason(ctx.installationId);
    return why === 'deleted' ? DELETED_NOTICE : why === 'unlinked' ? unlinkedNoticeLine(link) : null;
  }
  const login = await newlyLinkedLogin(ctx.installationId);
  return login ? linkedNoticeLine(login) : null;
};

/** Clears the unlinked mark once its line is in a built reply (final round, task 6 review). */
const noticeTaken = async (ctx: FindContext, notice: string | null) => {
  if (ctx.builderId === null && notice !== null) await takeUnlinkedNotice(ctx.installationId);
};

/** The builder's own evidence reader: the context's, else the live read. */
// v3.9 proof-first: with `proof_first` the read takes the repo's own package downloads too (at most 3 registry calls).
const readerOf = (ctx: FindContext) => ctx.evidence ?? ((s: Subject) => readEvidence(s, { now: ctx.now, ...(ctx.gh ? { gh: ctx.gh } : {}), ...(flagOn('proof_first') ? { packages: true } : {}) }));

/** The unlinked installation's sign-in link, or null (never a failure). */
const linkOf = (ctx: FindContext) => (ctx.linkUrl ?? (() => signInLink(ctx.installationId, ctx.now)))().catch(() => null);

/** An unlinked find: every record field empty (find adds the blockers the empty record has). */
const unlinkedPart = (): Pick<FindReply, 'linked' | 'record_missing' | 'blockers' | 'evidence_summary' | 'applied_overnight' | 'released' | 'auto_apply'> & { released: Released[] } => ({
  linked: false, record_missing: [], blockers: [], evidence_summary: null, applied_overnight: [], released: [], auto_apply: false,
});

/** The record's part of the reply, for a linked find. */
function linkedPart(side: RecordSide, rows: ProgramRow[], released: Released[], overnight: FindReply['applied_overnight'], sentToday: number, repoPassed: boolean) {
  const policy = side.record.policy;
  return {
    linked: true,
    record_missing: missingFor(rows, side.record, side.verifiedUsage !== null, repoPassed),
    ...(proseToAgent() ? { record_optional: optionalFor(rows, side.record) } : {}),
    blockers: blockersOf(rows, side.record),
    evidence_summary: side.summary,
    applied_overnight: overnight,
    released,
    auto_apply: policy.auto_apply,
    ...(policy.auto_apply ? { max_per_night: policy.max_per_night, auto_sent_today: sentToday } : {}),
  };
}

/** The name a project report gave, as text and cut to 80 characters, or null (L1g-2, v6.1.15). Pure. */
function rawName(project: unknown): string | null {
  const name = project && typeof project === 'object' ? (project as { name?: unknown }).name : undefined;
  const t = typeof name === 'string' ? cleanText(name, 80) : '';
  return t || null;
}


/** Whether the project report gives a shortened link in any link field (L16-8, v6.1.16). Pure. */
function shortLinkIn(project: unknown): boolean {
  if (!project || typeof project !== 'object') return false;
  const o = project as Record<string, unknown>;
  return ['repo_url', 'live_url', 'demo_url'].some((k) => isShortener(o[k]));
}

/** L28-5 (v6.1.16 Task 14): a name-only project with sends or steps meets a repo by that name: asked, never merged. */
export const JOIN_QUESTION = (name: string, repo: string): string => `Is ${quoteName(name)} the same as ${repo}? Say yes and I join them.`;
/** L28-5: the agent note beside JOIN_QUESTION. */
export const JOIN_NOTE = (name: string) =>
  `Until the builder says yes the two stay apart. On yes, call track with program_id join, status gap_done, item join:${name} and this project, then call find again.`;
/** L28-7 (v6.1.16 Task 14): two record projects share the repo and no project_id was passed. */
export const WHICH_PROJECT = (a: string, b: string): string => `Which project: ${quoteName(a)} or ${quoteName(b)}?`;
export const WHICH_PROJECT_NOTE = 'Two record projects share this repo, so nothing was filled from either. Ask which, then call find with its project_id.';
/** L28-3 (v6.1.16 Task 14): the agent note when the signed-in login has no public tie to the repo. */
export const NOT_YOUR_REPO_NOTE = 'The signed-in GitHub account is not the repo owner, in its org, or among its committers: do not apply with this repo.';
/**
 * FR-1, M1 (fix round 1): a builder line that offers an apply (a yes that EarnKit sends on, or a standing-approval send):
 * the line that gives way when the repo is not shown to be the builder's. A draft for the builder to send, a rule or a
 * users question stays. L38-30 (v6.1.18): "{Setup step} first, then say yes and I apply." too.
 */
export const APPLY_OFFER = /^(Say yes\b.*\bI (also )?apply\b|Say yes again and I apply|Applying now to |Under your standing approval|Say stop and I hold|.*, then say yes\b.*\bI (also )?apply\b|.*\b[Ss]ay yes and I .+, then apply\b)/;
/** An apply offer closing a line that says something first ("X needs your amount; then I apply. Say yes and I apply."). */
// Fix round 1 (I1): and the users-plus-change closing ("Say yes and I add ..., then apply to {title}.").
const TAIL_OFFER = / Say yes\b.*\b(I (also )?|then )apply\b.*$/;
/** Whether the builder text offers an apply anywhere. Pure. */
// v6.1.20 polish (3): the users yes that already carries its sign-in ("Say yes, sign in at {link}, and I apply.") is gated.
const SIGNED_USERS = /Say yes, sign in\b|^Sign in (and|here: \S+\. Then) I'll check whether real people use it/;
/** v6.1.20 review C1, I1, M6: every apply wording EarnKit writes, in a closing, a ready row or the opening (not the
 *  not-yours sentence "I apply only with repos you commit to"). */
const APPLY_WORDS = /\bI (also )?apply\b(?! only with)|\bthen apply\b|\bapply to\b|\bI send (it|them) under your standing approval\b|\bApplying now to\b|\bstart the in-person applications\b|^Say do\b|, or say do \d+\b|\bSay yes to apply\b/;
const offersApply = (text: string): boolean => text.split('\n').some((l) => !SIGNED_USERS.test(l) && (APPLY_OFFER.test(l) || TAIL_OFFER.test(l) || APPLY_WORDS.test(l)));
/** v6.1.20 review C1: the offer kinds the gate holds back until the repo is shown to be the builder's. */
const GATED_OFFERS = new Set<OfferKind | null>(['apply', 'do', 'stop']);
/** v6.1.20 review I1: sentences that apply at once ("Your yes stands for X: I apply now."), dropped by the gate. */
const APPLY_NOW = /^(Your yes stands for .+: I (apply now|draft (it|them) for you to send)\.|Applying now to .+|Say go and I apply\.)$/;
/**
 * v6.1.20 review C1: the builder lines with every apply wording taken out: the closing when its offer is gated (it is
 * said again after the sign-in, `offer`), every apply line and tail, the sentences that apply at once, and each ready
 * row and the opening through `gatedRow`. Pure.
 */
export function gateLines(text: string, mode: 'strip' | 'draft', gatedOffer: boolean): { kept: string[]; offer: string | null } {
  const lines0 = text.split('\n');
  let last = lines0.length - 1;
  while (last > 0 && lines0[last].trim() === '') last--;
  const closes = gatedOffer && /\b[Ss]ay\b/.test(lines0[last] ?? '');
  const offer = closes ? lines0[last] : applyOfferOf(text);
  // L1m-4 (v6.1.22): when the gate drafts, the one ready row said quietly under the opening reads the draft and what the
  // builder gives: the funding file's link (the opening's shared action), or the answers the gated closing asked for.
  const quiet = (l: string) => /^\d+\. .+\)\.$/.test(l);
  const manifestOpen = /\bready to send now; I add the funding file to your repo, then apply\.$/.test(lines0[0] ?? '');
  const asked = /^Say yes and tell me (.+), and I (?:apply|add the funding file to your repo, then apply)(?: to [^.]+)?\.$/.exec(offer ?? '')?.[1] ?? null;
  const give = manifestOpen ? MANIFEST_GIVE : asked ? `You give ${asked.replace(/^the /, 'your ')}.` : null;
  const lines = mode === 'draft' && give && lines0.filter(quiet).length === 1 ? lines0.map((l) => (quiet(l) ? `${l} ${READY_DRAFT} ${give}` : l)) : lines0;
  let dropped: string | null = null;
  const kept = (closes ? lines.filter((_, i) => i !== last) : lines)
    .filter((l) => !APPLY_OFFER.test(l))
    .map((l) => l.replace(TAIL_OFFER, ''))
    .map((l) => l.split(/(?<=[.?!])\s+/).filter((x) => !APPLY_NOW.test(x)).join(' '))
    .map((l) => gatedRow(l, mode))
    // Review I1 (v6.1.23): a repo not shown to be theirs gets no change from EarnKit: the row names the change plainly.
    .map((l) => l.replace(/^(\d+\. .+ needs real users), and (.+) I can add\.$/, '$1 and $2.'))
    // v6.1.20 re-review O2: what still promises an apply is said without it: a step reads "and I look again", a yes that
    // waits names only what it waits on, and any other apply sentence goes.
    .map((l) => l.split(/(?<=[.?!])\s+/).map((x) => {
      const y = unapplied(x);
      // v6.1.20 re-review 3 (N1): a dropped sentence that held the Say is said again after the sign-in.
      if (y === '' && dropped === null && /\bSay\b/.test(x)) dropped = x;
      return y;
    }).filter((x) => x !== '').join(' '));
  return { kept: tidy(kept), offer: offer ?? dropped };
}
/** v6.1.20 re-review O2: one sentence without its apply promise (see `gateLines`). Pure. */
function unapplied(x: string): string {
  if (SIGNED_USERS.test(x) || !APPLY_WORDS.test(x) || /^\d+\. /.test(x)) return x;
  const step = /^(Tell me when .+) and I apply\.$/.exec(x);
  if (step) return `${step[1]} and I look again.`;
  const waits = /^(.+ needs your .+); then I apply\.$/.exec(x);
  if (waits) return `${waits[1]}.`;
  return '';
}
/** L38 big 1 (v6.1.18 Task 10): the last apply offer of the builder text (a whole line, or a line's closing sentence),
 *  which the signed-out gate says again after the sign-in; null when none. Pure. */
export const applyOfferOf = (text: string): string | null => {
  for (const l of text.split('\n').reverse()) {
    if (APPLY_OFFER.test(l)) return l;
    const tail = TAIL_OFFER.exec(l);
    if (tail) return tail[0].trim();
  }
  return null;
};
/** Fix round 1 (I1): a line without its sentences that start "Sign in" (a proof sign-in, the unlink notice's). Pure. */
export const withoutSignIn = (line: string): string => line.split(/(?<=[.?!])\s+/).filter((x) => !/^Sign in\b/.test(x)).join(' ');
/** v6.1.20: what a ready row says EarnKit does when it applies; the gate takes it away (`strip`, signed out) or makes it
 *  the draft for the builder to send (`draft`). Pure. */
export function gatedRow(line: string, mode: 'strip' | 'draft'): string {
  const draft = mode === 'draft';
  // v6.1.20 review C2: built from the row's shape, never from the words of its step (a step may hold a dot).
  // The opening: "For X, 2 programs are ready to send now; I apply once you say yes." (M5: ready for you to send).
  const open = /^(.*\bready) to send now(?:; .+|\.)$/.exec(line);
  if (open) return draft ? `${open[1]} for you to send.` : `${open[1]} to send now.`;
  // A ready row: "{n}. {title} ({money}). {what EarnKit does}".
  const row = /^(\d+\. .+?\))\. (.+)$/.exec(line);
  // L1m-4 (v6.1.22): a manifest row drafted keeps what the builder gives (off GitHub EarnKit adds no file).
  if (row && APPLY_ROW.test(row[2])) return draft ? `${row[1]}. ${READY_DRAFT}${row[2].includes(MANIFEST_LINE.replace(/^I /, '')) ? ` ${MANIFEST_GIVE}` : ''}` : `${row[1]}.`;
  // The one-program reply (v6.1.22 live check): "{title} ({money}) is ready to send. {rest}" or "{title} ({money}) is
  // ready: {what EarnKit does}. {rest}".
  const one = /^(.+?\)) is ready(?: to send|: (I apply once you say yes|I add the funding file to your repo, then apply|I send it under your standing approval))\.(.*)$/.exec(line);
  if (one && !/^\d+\. /.test(line)) {
    const give = one[2] === MANIFEST_LINE.slice(0, -1) && !one[3].includes(MANIFEST_GIVE) ? ` ${MANIFEST_GIVE}` : '';
    return draft ? `${one[1]} is ready: ${READY_DRAFT}${give}${one[3]}` : `${one[1]} is ready to send.${one[3]}`;
  }
  return line;
}
/** v6.1.20 review C2: a ready row's sentence that applies (its act, a step before it, a yes that stands). */
const APPLY_ROW = /\bI apply\b|\bthen apply\b|\bstanding approval\b|^Your yes stands\.$/;
/** FR-1 (fix round 1): the agent note when sign-in must come before any claim or send with the repo. */
export const SIGN_IN_FIRST_NOTE = 'Sign-in comes before any claim or send with this repo: show the sign-in link, then call find again once the builder has signed in.';
/** Fix round 1 (M1): the one action when the repo is not the builder's. */
export const SAY_WHICH_REPO = COPY_V37.sayWhichRepo;
/** L41-8 (v6.1.19): the one action when the repo is not the builder's and something was ready: they send it. Fix
 *  round 1 (I2): with several ready, the one drafted is named. Pure. */
export const DRAFT_TO_SEND = 'Say yes and I draft it for you to send.';
export const draftToSend = (title: string | null): string => (title ? `Say yes and I draft ${title} for you to send.` : DRAFT_TO_SEND);
/** Fix round 1 (I2): the agent's way through the draft yes: no claim with this repo, the builder's send recorded. */
export const DRAFT_NOTE = (programId: string | null): string =>
  `On the builder's yes, fill the form${programId ? ` of program_id ${programId}` : ''} from its fields for the builder to send; do not call track started with this repo. Once they say it is sent, call track applied with submitted_by builder.`;
/** Fix round 1 (I1): signed out with a repo not on GitHub, the sign-in checks users and the yes drafts (a GitHub
 *  sign-in can never show such a repo is theirs, so no apply is offered). */
export const SIGN_IN_DRAFT = (link: string | null, title: string | null, usersSaid = false): string =>
  // L1m-4 (v6.1.22): users the builder reported need no check, so the sign-in promises none.
  usersSaid ? `Sign in${link ? ` at ${link}` : ''} and say yes, and I draft ${title ?? 'it'} for you to send.`
    : `Sign in${link ? ` at ${link}` : ''} so I can check your users, then ${lowerFirst(draftToSend(title))}`;
/** Fix round 1 (I2): the program a draft yes is for: the one program, else the first ready row by its number; `named`
 *  only when several are ready. Pure. */
export function draftTarget(r: FindReply | ProgramReply): { id: string | null; named: string | null } {
  if ('program' in r) return { id: (r.program as { id?: string } | null)?.id ?? null, named: null };
  const rows = [...((r as FindReply).ready ?? [])].sort((a, b) => a.n - b.n);
  return { id: rows[0]?.program_id ?? null, named: rows.length > 1 ? rows[0].title : null };
}
/** v6.1.20 review M1: the draft yes names its program by the catalog's short title. */
const shortTarget = async (t: { id: string | null; named: string | null }) =>
  t.named && t.id ? { ...t, named: shortTitle(t.named, (await getProgram(t.id))?.file.short_title) } : t;
/** Fix round 1 (M1): the agent note when the builder's tie to the repo could not be confirmed (no evidence either way). */
export const CANT_CONFIRM_NOTE = "EarnKit could not confirm this repo is the builder's: do not apply with it; let the builder send it, then call track applied with submitted_by builder.";

/** What find asks or says before any send (L28-3, L28-5, L28-7, v6.1.16 Task 14), filled while the reply is built. */
type BeforeSend = { join: string | null };

/**
 * L28-6 (v6.1.16 Task 14): a repo read under a new link whose GitHub id the owner's applications hold under an old one
 * (a rename or a transfer): those rows, steps and rules move to the new key, and a record project on the old link takes
 * the new link and the id. Reads only the cache (no fetch).
 */
async function followRename(ctx: FindContext, project: Project | null): Promise<void> {
  const to = project ? projectKeyOf(project) : '';
  if (!repoKeyOf(to)) return;
  // Fix round 2 (C4): only for a signed-in builder whose tie to the repo is shown (cache only here; the reply's own check
  // reads the repo when it must).
  if (ctx.builderId === null) return;
  const login = await tieWhoOf(ctx.builderId);
  const facts = (await cachedRepoFacts(project!)) ?? { repo_url: to };
  if ((await repoTie(login, facts, { repoUrl: to, noFetch: true })) === null) return;
  // Fix round 1 (M3): only from the cached read's own (current) link, with the record projects that keep the id.
  if ((await cachedRepoLink(to)) !== to) return;
  const id = await cachedRepoId(to);
  if (id === null) return;
  const kept = ctx.builderId === null ? [] : (await getRecord(ctx.builderId)).projects.filter((p) => p.repo_id === id && p.repo_url).map((p) => projectKeyOf({ repo_url: p.repo_url }));
  const moved = await rekeyByRepoId(ownerOf(ctx), id, to, kept.filter(Boolean));
  if (ctx.builderId === null) return;
  await withRecord(ctx.builderId, ctx.now, (cur) => {
    let changed = false;
    for (const p of cur.projects) {
      const k = p.repo_url ? projectKeyOf({ repo_url: p.repo_url }) : '';
      if (k && moved.includes(k)) {
        p.repo_url = `https://github.com/${to.slice('https://github.com/'.length)}`;
        changed = true;
      }
      if (k && (k === to || moved.includes(k)) && p.repo_id !== id) {
        p.repo_id = id;
        changed = true;
      }
    }
    return { record: changed ? cur : null, result: null };
  });
}

export async function find(ctx: FindContext, input: unknown): Promise<FindReply | ProgramReply> {
  // v3.8 E9 (A4): the paged catalog read (`track_v2` on); off, `catalog` is an unknown argument as before.
  if (flagOn('track_v2') && input && typeof input === 'object' && 'catalog' in input)
    return (await catalogPage((input as { catalog?: unknown }).catalog, ctx.now)) as unknown as FindReply;
  const { i, unread, error } = findInputOf(input);
  if (error) return inputError(error) as unknown as FindReply;
  const parsed = i.project === undefined ? null : parseProject(i.project, ctx.now);
  const given = parsed?.ok ? parsed.project : null;
  await followRename(ctx, given);
  const pre: BeforeSend = { join: null };
  const r0 = await findWith(ctx, i, unread, pre);
  await followRename(ctx, given);
  const r = await beforeSend(ctx, i.project_id, given, pre, r0);
  // The one-program and open-list replies take the line here; the match's agent note has it in place.
  const withUnread = unread.length > 0 && !r.agent_note.includes(unreadNote(unread)) ? { ...r, agent_note: [r.agent_note, unreadNote(unread)].join('\n') } : r;
  // L16-8 (v6.1.16): a shortened link was dropped: the agent hears to send the real one, on every reply kind.
  const noted = shortLinkIn(i.project) && !withUnread.agent_note.includes(SHORT_LINK_NOTE) ? { ...withUnread, agent_note: [withUnread.agent_note, SHORT_LINK_NOTE].filter(Boolean).join('\n') } : withUnread;
  // L26-4 (v6.1.16 Task 12): every reply under its cap.
  return capFind(noted, i.filter?.all === true);
}

/** FR-5 (v6.1.17 deferred, v6.1.18): the cap find puts on every reply it returns. One program: FIND_CAP_ONE. The
 *  full list (`all`): slim fields under FIND_CAP_ALL. The default list: FIND_CAP_ALL with the ready programs' fields
 *  kept longest (`keepReady`, L35-9). Exported so the pin covers find's own call, not findReplyCap alone. v3.8 E13 fix:
 *  each cap leaves room for the `status` and `state` mcp.ts adds after (`replyFieldsBudget`, 0 with `reply_fields`
 *  off). Pure, apart from the flag read. */
export function capFind<T extends FindReply | ProgramReply>(reply: T, all: boolean): T {
  const budget = replyFieldsBudget();
  if ('program' in reply) return findReplyCap(reply, FIND_CAP_ONE - budget);
  return (all ? findReplyCap(slimLists(reply as FindReply), FIND_CAP_ALL - budget) : findReplyCap(reply as FindReply, FIND_CAP_ALL - budget, true)) as T;
}

/** L26-4 (v6.1.16 Task 12): a find reply's caps, serialized: the list (full or default) and one program. */
export const FIND_CAP_ALL = 30_720;
export const FIND_CAP_ONE = 20_480;
/** L26-4: the agent line when a list reply dropped field details to fit. */
export const MORE_THAN_FITS = 'More programs than fit here; ask for one by name for its details.';
/** L26-4: the agent line when a one-program reply dropped field details to fit. */
export const FIELDS_CUT_NOTE = (id: string) => `Some field details were left out to fit; the full form is on https://earnkit.com/programs/${id}.`;
/** L26-4: how many guide rules a one-program reply carries; the rest are on the guide page. */
export const GUIDE_RULES_SHOWN = 2;
export const RULES_REST_NOTE = (id: string) => `The rest of the rules are on https://earnkit.com/programs/${id}.`;

type ListKey = 'ready' | 'in_person' | 'you_send' | 'gaps';
const LIST_KEYS: ListKey[] = ['ready', 'in_person', 'you_send', 'gaps'];
/** A field as the full list carries it (L26-4): its key, label, value and source, no descriptions or sources. Pure. */
const slimField = (f: Field): Field => ({ key: f.key, label: f.label, value: f.value, from: f.from } as Field);

/** L26-4: the full list's programs keep their money and gap; each field only its key, label, value and source. Pure. */
export function slimLists(r: FindReply): FindReply {
  const out = { ...r };
  const lists = out as unknown as Record<ListKey, { fields?: Field[] }[] | undefined>;
  for (const k of LIST_KEYS) {
    const list = lists[k];
    if (Array.isArray(list)) lists[k] = list.map((p) => (p.fields ? { ...p, fields: p.fields.map(slimField) } : p));
  }
  return out;
}

const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

/**
 * L26-4 (v6.1.16 Task 12): a find reply under `cap` bytes serialized (show_to_builder, agent_note and data). A list
 * reply over it drops the field details of its lowest-ranked programs first (the highest number), never a program's
 * money or gap, and adds MORE_THAN_FITS to the agent note. A one-program reply carries the first GUIDE_RULES_SHOWN
 * guide rules (the rest on its guide page); over the cap it cuts long sources, the copies of its form (the program
 * file's to EarnKit's hints, the guide's), then its fields' sources and descriptions, the last fields first, never a
 * select's options, and names the guide page. Pure.
 */
export function findReplyCap<T extends FindReply | ProgramReply>(reply: T, cap: number, keepReady = false): T {
  if ('program' in reply) return programCap(reply, cap) as T;
  if (size(reply) <= cap) return reply;
  const out = { ...reply } as FindReply;
  const lists = out as unknown as Record<ListKey, { n: number; fields?: Field[] }[] | undefined>;
  const programs = LIST_KEYS.flatMap((k) => (lists[k] ?? []).map((p, at) => ({ k, at, n: p.n }))).sort((a, b) => b.n - a.n);
  for (const k of LIST_KEYS) if (lists[k]) lists[k] = lists[k]!.map((p) => ({ ...p }));
  const room = () => size(out) + Buffer.byteLength(`\n${MORE_THAN_FITS}`) <= cap;
  type Row = { fields?: Field[]; also?: unknown[]; rules?: unknown[]; setup?: unknown[]; needs?: unknown[]; gap?: Record<string, unknown>; form?: { platform: string; url: string; fields?: unknown } };
  // The lowest-ranked first, each step only as far as it must go: the fields, then (v3.9.3) the form's field ids, which
  // the one-program find carries, then the details past the money and the first gap (its other gaps, rules, setup and
  // needs, and the gap's own docs).
  const steps: ((row: Row) => void)[] = [
    (row) => { if (row.fields && row.fields.length > 0) row.fields = []; },
    (row) => { if (row.form?.fields) row.form = { platform: row.form.platform, url: row.form.url }; },
    (row) => {
      for (const k of ['also', 'rules', 'setup', 'needs'] as const) if (Array.isArray(row[k]) && row[k]!.length > 0) row[k] = [];
      if (row.gap) row.gap = Object.fromEntries(Object.entries(row.gap).filter(([k]) => ['kind', 'item', 'what', 'effort', 'agent_can'].includes(k)));
    },
  ];
  // L35-9 (v6.1.17 fix round 1 I2): in the default list (`keepReady`) every ready program the yes covers keeps its
  // fields longest: the other lists' fields and details go first, then the ready ones'. filter.all trims as before (its
  // fields are already slim; its yes is the default list's).
  const groups = keepReady ? [programs.filter((p) => p.k !== 'ready'), programs.filter((p) => p.k === 'ready')] : [programs];
  for (const group of groups) {
    for (const step of steps) {
      for (const p of group) {
        if (room()) break;
        step(lists[p.k]![p.at] as Row);
      }
      if (room()) break;
    }
    if (room()) break;
  }
  out.agent_note = [out.agent_note, MORE_THAN_FITS].filter(Boolean).join('\n');
  return out as T;
}

function programCap(reply: ProgramReply, cap: number): ProgramReply {
  // L43-13 (v6.1.19): who can apply stands in for the rules on the guide page only; the JSON carries the rules once.
  // The page's flag stays off the JSON.
  let out: ProgramReply = reply;
  if (reply.guide) {
    const { eligibility_from_rules: fromRules, ...guide } = reply.guide;
    out = { ...reply, guide: { ...guide, eligibility: fromRules ? [] : guide.eligibility } as Guide };
  }
  const id = reply.program?.id;
  if (reply.guide && reply.guide.rules.length > GUIDE_RULES_SHOWN && id) {
    const told = reply.agent_note.includes('guide.rules');
    out = { ...out, guide: { ...out.guide!, rules: reply.guide.rules.slice(0, GUIDE_RULES_SHOWN) }, ...(told ? { agent_note: [out.agent_note, RULES_REST_NOTE(id)].join('\n') } : {}) };
  }
  // v3.9.5: a live form's fields are cut first (an unlisted program has no guide page to point at).
  if (reply.fields_source === 'live_form' && size(out) > cap) out = liveCap(out, cap);
  if (size(out) <= cap || !id) return out;
  const note = FIELDS_CUT_NOTE(id);
  const room = () => size(out) + Buffer.byteLength(`\n${note}`) <= cap;
  const fields = out.fields.map((f) => ({ ...f }));
  out = { ...out, fields };
  // The last fields first, each step only as far as it must go: long sources cut, the program file's copy of the
  // form cut to EarnKit's hints, the guide's copy of the form dropped, then sources, then descriptions; never options.
  const eachField = (step: (f: Field) => void) => () => {
    for (let k = fields.length - 1; k >= 0 && !room(); k--) step(fields[k]);
  };
  const steps: (() => void)[] = [
    eachField((f) => { if (f.sources) f.sources = f.sources.map((s) => (s.length > 280 ? `${s.slice(0, 277)}...` : s)); }),
    // The fields carry the form; the program file's copy keeps only EarnKit's own hint for each (`todo`, `need`).
    () => {
      if (out.program) {
        const slim = out.program.submission_requirements.map((r) => ({ key: r.key, ...(r.todo ? { todo: r.todo } : {}), ...(r.need ? { need: r.need } : {}) }));
        out = { ...out, program: { ...out.program, submission_requirements: slim as typeof out.program.submission_requirements } };
      }
    },
    // Fix round 1 (M1): the guide's copy of the form goes before anything a field needs; a select's options never go.
    () => { if (out.guide) out = { ...out, guide: { ...out.guide, fields: [] } }; },
    eachField((f) => { delete f.sources; }),
    eachField((f) => { delete f.guidance; delete f.style; }),
  ];
  for (const step of steps) {
    if (room()) break;
    step();
  }
  return { ...out, agent_note: [out.agent_note, note].filter(Boolean).join('\n') };
}

/** v3.9.5: the agent line when a live form's details were cut to fit. */
export const LIVE_CUT_NOTE = (url: string) => `Some of the live form's details were left out to fit (required fields are kept first; the check reads the whole form and names, by key, any required field missing); the form itself is at ${url}.`;
/** v3.9.5: options a live field keeps, and fields a reply keeps, when the reply is over its cap. */
const LIVE_OPTIONS_KEPT = 20;
const LIVE_FIELDS_KEPT = 30;

/**
 * v3.9.5: a reply with live form fields under `cap`, each step only as far as it must go: the fields' descriptions (the
 * last fields first), then options past LIVE_OPTIONS_KEPT a field (`options_total` keeps the count), then fields past
 * LIVE_FIELDS_KEPT (`fields_more` counts them); LIVE_CUT_NOTE names the form. Review S6: the check reads the whole read
 * form, so a field it can report missing (required, not conditional) is cut last, and a cut sets `fields_complete`
 * false. Pure.
 */
function liveCap(reply: ProgramReply, cap: number): ProgramReply {
  const note = LIVE_CUT_NOTE(reply.form_url ?? '');
  let out: ProgramReply = { ...reply, fields: reply.fields.map((f) => ({ ...f })) };
  const room = () => size(out) + Buffer.byteLength(`\n${note}`) <= cap;
  for (let k = out.fields.length - 1; k >= 0 && !room(); k--) delete out.fields[k].description;
  for (let k = out.fields.length - 1; k >= 0 && !room(); k--) {
    const f = out.fields[k];
    if (f.options && f.options.length > LIVE_OPTIONS_KEPT) out.fields[k] = { ...f, options: f.options.slice(0, LIVE_OPTIONS_KEPT), options_total: f.options_total ?? f.options.length };
  }
  if (!room() && out.fields.length > LIVE_FIELDS_KEPT) {
    const kept = out.fields.filter((f, k) => k < LIVE_FIELDS_KEPT || (f.required && !f.conditional));
    out = { ...out, fields: kept, fields_more: (out.fields_more ?? 0) + out.fields.length - kept.length, fields_complete: false };
  }
  // Still over: required ones go too (the check names any it finds missing, by key).
  if (!room() && out.fields.length > LIVE_FIELDS_KEPT)
    out = { ...out, fields: out.fields.slice(0, LIVE_FIELDS_KEPT), fields_more: (out.fields_more ?? 0) + out.fields.length - LIVE_FIELDS_KEPT, fields_complete: false };
  return { ...out, agent_note: [out.agent_note, note].filter(Boolean).join('\n') };
}

/**
 * L28-7, L28-5, L28-3 (v6.1.16 Task 14), in that order: two record projects on the repo with no project_id ask which
 * (nothing was filled from either); a name-only project with sends or steps meeting a repo by its name asks to join
 * (only when signed in and the repo is the builder's); a linked builder whose login has no public tie to the repo hears so
 * first. A question replaces the builder text and offers no apply yes.
 */
async function beforeSend<T extends FindReply | ProgramReply>(ctx: FindContext, projectId: string | undefined, project: Project | null, pre: BeforeSend, given: T): Promise<T> {
  const key = project ? projectKeyOf(project) : '';
  if (!repoKeyOf(key)) return given;
  // Final fix (M3): every branch below that takes the apply offer away also takes the agent step and its note away,
  // so no agent writes and pushes a funding file for a send the gate holds back.
  const offHost = !repoKey(project!.repo_url);
  // v6.1.20 re-review O3: off GitHub no sign-in confirms the repo, so the users yes drafts for the builder to send.
  // v3.8 E15: the new copy's users line (`USERS_V38`) the same way.
  const usersDraft = (t: string) => t.replace(/(Do real people use it(?:, and [^?]+)?\? Say yes(?:, sign in(?: at \S+)?,)? and I) apply\./, '$1 draft it for you to send.')
    .replace(/(I'll check whether real people use it),? (then|and) apply if they do\./, '$1, then draft it for you to send if they do.');
  const drafted = offHost && usersDraft(given.show_to_builder) !== given.show_to_builder;
  if (drafted) await markOffer(ctx.installationId, 'draft', ctx.now);
  const r = withoutSteps(drafted ? { ...given, show_to_builder: usersDraft(given.show_to_builder) } : given);
  // v6.1.20 review C1: the gate reads the offer this reply made (find keeps it) as well as its words.
  // A draft for the builder to send and the users question that carries its own sign-in are no apply offer.
  const closingLine = r.show_to_builder.split('\n').filter((l) => l.trim() !== '').at(-1) ?? '';
  const gatedOffer = GATED_OFFERS.has(await lastOfferOf(ctx.installationId)) && !SIGNED_USERS.test(closingLine) && !/\bI draft\b[^.]* for you to send\.$/.test(closingLine);
  // Fix round 1: a reply within the 10-line budget (the default view, a one-program reply) stays within it once the gate
  // adds its line; the full list has no budget.
  const fit = (lines: string[]): string[] => (countedLines(r.show_to_builder) <= 10 ? withinLines(lines) : tidy(lines));
  const ask = async (line: string, note: string): Promise<T> => {
    await markOffer(ctx.installationId, null, ctx.now);
    return { ...r, show_to_builder: line, agent_note: [note, r.agent_note].filter(Boolean).join('\n') };
  };
  if (ctx.builderId !== null) {
    const shared = sharedRepoProjects(await getRecord(ctx.builderId), projectId, project!.repo_url ?? null);
    if (shared.length >= 2) return ask(WHICH_PROJECT(shared[0], shared[1]), WHICH_PROJECT_NOTE);
  }
  if (ctx.builderId === null) {
    // FR-1 (fix round 1): signed out with a repo, sign-in comes first: no apply offer until linked.
    // v6.1.20 review C1: the agent step goes whatever the gate says (`withoutSteps`).
    if (!gatedOffer && !offersApply(r.show_to_builder)) return r;
    await markOffer(ctx.installationId, null, ctx.now);
    // Fix round 2 (N5): one sign-in line: the reply's own sign-in sentence gives way to this one, its link kept.
    // Fix round 3 (N5a): the closing always carries the sign-in link when one can be made, a proof gap or not.
    // Never after the record was deleted (final review M8: that reply offers no link).
    const link = (r as { sign_in?: string }).sign_in ?? (r.show_to_builder.includes(DELETED_NOTICE) ? null : await linkOf(ctx));
    // N5b: one sign-in sentence: the unlink notice keeps only its first sentence, and the closing carries the link.
    // L38 big 1 (v6.1.18 Task 10): the apply offer is said again after the sign-in, in one sentence.
    // Fix round 1 (I1): every sign-in sentence, wherever it sits in a line, gives way to the one this line carries.
    const offGitHub = offHost;
    const gated = gateLines(r.show_to_builder, offGitHub ? 'draft' : 'strip', gatedOffer);
    // v6.1.20 re-review O2: a sign-in closing only for an offer the reply made or a ready program it lists.
    const anyReady = /\bready to send now\b/.test(r.show_to_builder);
    const kept = gated.kept.map((l) => (l === '' ? l : withoutSignIn(l))).filter((l, i, xs) => l !== '' || (xs[i - 1] ?? '') !== '');
    // v6.1.20 review C1: another line keeps the Say (a sent, not-sent or started line): no second ask.
    const said = kept.some((l) => /\bSay\b/.test(l));
    // L1l-6 (v6.1.19): a repo not on GitHub: the sign-in checks users, never that the repo is theirs. Fix round 1 (I1):
    // signing in can never confirm it, so the yes drafts for the builder to send, never "I apply".
    const target = await shortTarget(draftTarget(r));
    if (offGitHub) await markOffer(ctx.installationId, 'draft', ctx.now);
    return {
      ...r,
      show_to_builder: fit([...kept, ...(said || (gated.offer === null && !anyReady) ? [] : ['', offGitHub ? SIGN_IN_DRAFT(link, target.named, project!.users === true) : signInFirst(link, gated.offer)])]).join('\n'),
      ...(link ? { sign_in: link } : {}),
      agent_note: [r.agent_note, offGitHub ? DRAFT_NOTE(target.id) : SIGN_IN_FIRST_NOTE].filter(Boolean).join('\n'),
    };
  }
  const login = await tieWhoOf(ctx.builderId);
  const facts = await cachedRepoFacts(project!);
  // Fix round 1 (M1): a GitHub repo with no contributor list cached is read first (`repoTie` reads it), so find and
  // track judge the same evidence.
  const { tie, against } = await repoEvidence(login, facts ?? { repo_url: key }, { repoUrl: key, ...(ctx.gh ? { gh: ctx.gh } : {}) });
  if (pre.join && tie !== null) return ask(pre.join, JOIN_NOTE(project!.name));
  if (tie !== null) return sentByAnother(ctx, key, tie, given);
  // Not shown to be theirs: no apply yes. Evidence against them says so; none says it could not confirm, never "not yours".
  const gate = gatedOffer || offersApply(r.show_to_builder);
  if (!against && !gate) return r;
  // L41-8 (v6.1.19): EarnKit applies with neither repo, so a ready heading says the builder sends; under "not yours"
  // the apply offer becomes the draft for them to send (never "I apply").
  // Fix round 1 (I2): the draft yes names its program when several are ready, and the agent hears the way through it.
  const target = await shortTarget(draftTarget(r));
  // L47-9, L47-11 (v6.1.22): off GitHub no read confirms the repo, yet EarnKit can still draft the form for the builder
  // to send: the draft yes stays (the kept Say, else the draft offer when a row is ready), never "Send it yourself".
  // That line stays only where EarnKit cannot draft: a GitHub repo it could not read, or a program with no form.
  const targetRow = target.id ? await getProgram(target.id) : null;
  const offDraft = !against && offHost && (targetRow === null || hasForm(targetRow));
  // Review M3 (v6.1.23): the in-person draft row promises the draft only while its Say stays.
  const kept = gateLines(r.show_to_builder, 'draft', gatedOffer).kept.filter((l) => !(against && /^Say /.test(l)))
    .map((l) => (against ? l.replace(/, so I can draft it today\.$/, '.') : l));
  const keptSay = kept.some((l) => /\bSay\b/.test(l));
  const readyHere = target.id !== null && !!targetRow && ('program' in r ? (r as { verdict?: { status?: string } }).verdict?.status === 'ready' : ((r as FindReply).ready ?? []).length > 0);
  const offDraftSay = offDraft && !keptSay && readyHere;
  const drafts = (against && gate) || offDraftSay;
  // A kept Say off GitHub (the users question, a sent ask) keeps the offer the reply made; fix round 1 (M1): never a
  // gated offer (apply, do, stop) whose closing the gate took away.
  if (!(offDraft && keptSay) || GATED_OFFERS.has(await lastOfferOf(ctx.installationId))) await markOffer(ctx.installationId, drafts ? 'draft' : null, ctx.now);
  // Fix round 1 (M2): off GitHub with nothing to draft and the gated closing taken away, the reply still ends on an action:
  // the could-not-confirm line (the users question, when the reply asked it, is a kept Say).
  const offClosed = offDraft && !keptSay && !offDraftSay && /\bSay\b/.test(closingLine);
  const body = against ? [NOT_YOUR_REPO, '', ...kept, '', drafts ? draftToSend(target.named) : copy().sayWhichRepo]
    : offDraft ? (offDraftSay ? [...kept, '', draftToSend(target.named)] : offClosed ? [...kept, '', CANT_CONFIRM_REPO(key)] : kept)
    // v6.1.20 review C1: a line that keeps the Say stays last; the could-not-confirm sentence goes before it.
    : keptSay ? [...kept.slice(0, -1), CANT_CONFIRM_REPO(key), '', kept.at(-1)!] : [...kept, '', CANT_CONFIRM_REPO(key)];
  return {
    ...r,
    show_to_builder: fit(body).join('\n'),
    // The could-not-confirm reply asks the builder to send it; the agent may still draft it for them (fix round 1, I1).
    agent_note: [r.agent_note, against ? NOT_YOUR_REPO_NOTE : CANT_CONFIRM_NOTE, ...(drafts || (!against && gate) ? [DRAFT_NOTE(target.id)] : [])].filter(Boolean).join('\n'),
  };
}

/** L41-8 (v6.1.19): the gate's added line keeps the default within 10 lines: the more line goes first (the JSON keeps
 *  more_count), then the Before line. Pure. */
export function withinLines(lines: string[], max = 10): string[] {
  // v6.1.20: blank lines do not count; the Also line holding only the count goes first, then the Before line.
  let out = tidy(lines);
  const n = () => out.filter((l) => l.trim() !== '').length;
  for (const drop of [/^Also: \d+ more in the full list\b/, /^Before applying: /]) {
    if (n() <= max) break;
    const at = out.findIndex((l) => drop.test(l));
    if (at >= 0) out = tidy(out.filter((_, i) => i !== at));
  }
  // Fix round 1: as a last resort, the lines before the closing go from the end of the body; the first and the last stay.
  while (n() > max) {
    const at = out.slice(0, -1).map((l, i) => [l, i] as const).filter(([l, i]) => l.trim() !== '' && i > 0).at(-1)?.[1];
    if (at === undefined) break;
    out = tidy(out.filter((_, i) => i !== at));
  }
  return out;
}
/** v6.1.20: lines with no blank line first or last and never two together. Pure. */
export const tidy = (lines: string[]): string[] => {
  const out = lines.filter((l, i, xs) => l.trim() !== '' || (i > 0 && xs[i - 1].trim() !== ''));
  while (out.length > 0 && out[0].trim() === '') out.shift();
  while (out.length > 0 && out.at(-1)!.trim() === '') out.pop();
  return out;
};

/** Final fix (M3): a reply without its agent steps (the one program's, and every ready row's in each JSON list) and
 *  without the manifest note. Pure. */
function withoutSteps<T extends FindReply | ProgramReply>(r: T): T {
  const { agent_step: _step, ...rest } = r as T & { agent_step?: ManifestStep };
  const bare = (xs: unknown) => (Array.isArray(xs) ? xs.map((x: { agent_step?: ManifestStep }) => {
    const { agent_step: _s, ...p } = x;
    return p;
  }) : xs);
  const lists = Object.fromEntries((['ready', 'in_person', 'you_send'] as const).filter((k) => k in r).map((k) => [k, bare((r as Record<string, unknown>)[k])]));
  return { ...rest, ...lists, agent_note: r.agent_note.split('\n').filter((l) => l !== MANIFEST_NOTE).join('\n') } as T;
}

/**
 * L35-10 (v6.1.16.1 Task 2): a one-program reply for a repo another builder already sent to that program (and this
 * builder has not): L28-1's line in place of everything after the program's first line, and no apply offer. The login
 * only on a strong tie and a match by this repo's key (L35-20). Any other reply is unchanged.
 */
async function sentByAnother<T extends FindReply | ProgramReply>(ctx: FindContext, key: string, tie: NonNullable<Awaited<ReturnType<typeof repoTie>>>, r: T): Promise<T> {
  const id = 'program' in r ? (r.program as { id?: string } | null)?.id : undefined;
  if (!id) return r;
  const owner = ownerOf(ctx);
  if ((await sentOf(owner, id, key)) || (await resultOf(owner, id, key))) return r;
  const other = await sentForRepo(sql(), id, key, owner, await cachedRepoId(key), await cachedRepoParent(key));
  if (!other) return r;
  await markOffer(ctx.installationId, null, ctx.now);
  const login = (tie === 'owner' || tie === 'committer') && other.by === 'key' ? other.login : null;
  // Final fix (M3): no apply offer, so no agent step either.
  const bare = withoutSteps(r);
  return {
    ...bare,
    show_to_builder: [r.show_to_builder.split('\n')[0], ALREADY_SENT_REPO(dayWords(other.at, ctx.now), login)].join('\n'),
    agent_note: ['Do not submit this one: another EarnKit account already sent this repo to the program.', bare.agent_note].filter(Boolean).join('\n'),
  };
}

/** L35-1 (v6.1.16.1 Task 2): the builder's answer to the join question for this name and this repo: the one kept with
 *  the name's report, else the record project with this repo's; null while undecided. Fix round 1 (I1): an answer
 *  given for another repo is no answer here. */
async function joinDecided(ctx: FindContext, fromName: string, toRepo: string): Promise<'joined' | 'kept_apart' | null> {
  const kept = await joinDecision(ownerOf(ctx), fromName, toRepo);
  if (kept || ctx.builderId === null) return kept;
  // Fix round 2 (M3): the record project with this repo and this name.
  const p = (await getRecord(ctx.builderId)).projects.find((x) => x.repo_url && projectKeyOf({ repo_url: x.repo_url }) === toRepo && nameKeyOf(x) === fromName);
  return p?.join ?? null;
}

/**
 * Fix round 1 (I1): after a joined answer for this repo, new rows under the name move onto it only through the gate a
 * send takes: the signed-in builder's tie to the repo (cache only, as `followRename`), then `joinRows` with its locks
 * and the cross-builder check. Not tied, nothing is read or written. When another builder already sent the repo, no row
 * moves and `joinRows` marks the builder's own name sends kept off that repo (`off_repo`); nothing is said (no login).
 */
async function joinAgain(ctx: FindContext, fromName: string, toRepo: string, project: Project): Promise<void> {
  if (!(await tiedTo(ctx, toRepo, project))) return;
  await joinRows(ownerOf(ctx), fromName, toRepo, await cachedRepoId(toRepo), await cachedRepoParent(toRepo));
}

/** Fix round 1 (M7): the call clears the demo link: `demo_url` given as empty, or as a word that says there is none. Pure. */
export function demoCleared(project: unknown): boolean {
  const v = typeof project === 'object' && project !== null ? (project as Record<string, unknown>).demo_url : undefined;
  return typeof v === 'string' && /^\s*(none|no|n\/a|remove|removed|clear|delete|deleted)?\s*\.?\s*$/i.test(v);
}

/**
 * L41-4, M3 (v6.1.19): a demo link once given stays with the project: the call's, else the report kept for the project
 * (its resolved key, or its name key), else the record project's. Read before this find saves its report.
 */
async function withDemo(ctx: FindContext, project: Project, projectId: string | undefined): Promise<Project> {
  if (project.demo_url) return project;
  const owner = ownerOf(ctx);
  const keys = [...new Set([await resolvedKey(owner, projectKeyOf(project)), projectKeyOf(project), nameKeyOf(project)].filter(Boolean))];
  for (const k of keys) {
    const kept = (await reportOf(owner, k))?.demo_url;
    if (kept) return { ...project, demo_url: kept };
  }
  if (ctx.builderId === null) return project;
  const stored = pickProject(await getRecord(ctx.builderId), projectId, project.repo_url ?? null, project.name)?.demo_url;
  return stored ? { ...project, demo_url: stored } : project;
}

/** Fix round 2 (I3): whether the signed-in builder is tied to the repo by the cached read (no fetch), as `followRename`. */
async function tiedTo(ctx: FindContext, toRepo: string, project: Project): Promise<boolean> {
  if (ctx.builderId === null) return false;
  const login = await tieWhoOf(ctx.builderId);
  const facts = (await cachedRepoFacts(project)) ?? { repo_url: toRepo };
  return (await repoTie(login, facts, { repoUrl: toRepo, noFetch: true })) !== null;
}

async function findWith(ctx: FindContext, i: z.infer<typeof FindInput>, unread: string[], pre: BeforeSend = { join: null }): Promise<FindReply | ProgramReply> {
  const parsed = i.project === undefined ? null : parseProject(i.project, ctx.now);
  // Fix round 1 (M7): a demo link passed as empty or "none" clears the kept one (and is no problem to name).
  const clearDemo = demoCleared(i.project);
  const project = parsed?.ok ? (clearDemo ? parsed.project : await withDemo(ctx, parsed.project, i.project_id)) : null;
  const problems = parsed?.ok ? parsed.problems.filter((x) => !(clearDemo && x.startsWith('demo_url dropped'))) : [];
  // B4 (v6.1.13): the first find that adds the repo to a project found by name moves its steps and claims to the repo key.
  // L28-5 (v6.1.16 Task 14): only when the name holds no send or step; else the builder is asked, and both stay.
  const fromName = project ? nameKeyOf(project) : '';
  const toRepo = project ? projectKeyOf(project) : '';
  // L35-1 (v6.1.16.1 Task 2): asked only while the builder has not answered; kept apart, nothing moves.
  if (project?.repo_url && fromName && toRepo !== fromName) {
    const decided = await joinDecided(ctx, fromName, toRepo);
    const held = await heldUnder(ownerOf(ctx), fromName);
    if (decided === 'kept_apart') {
      // The builder said yes and another builder holds the repo: the name keeps its sends.
    } else if (decided === 'joined') {
      // Fix round 1 (I1): rows under the name since the yes move only through the send's tie gate.
      if (held) await joinAgain(ctx, fromName, toRepo, project);
    } else if (held) pre.join = JOIN_QUESTION(project.name, toRepo.replace(/^https:\/\//, ''));
    // The name holds nothing: the B4 silent re-key, only behind the builder's tie and under the owner's locks, the name
    // read again there (fix round 2, I3: `quietRekey`).
    else if (await tiedTo(ctx, toRepo, project)) await quietRekey(ownerOf(ctx), fromName, toRepo);
  }
  // W2 (final round): a project by name alone whose report names a repo is read under that repo's key (steps, claims, report).
  const key = project ? await resolvedKey(ownerOf(ctx), projectKeyOf(project)) : '';
  // The report as parsed, so a send on this project is judged on no less (v6.1.13, Task 1 review I1).
  // Fix round 1 (I1): with a repo, under its name key too, so a name-only send reads it. A name-only find of a project
  // known by its repo keeps that repo link in the report, so the name keeps resolving.
  if (project) {
    const report = key !== projectKeyOf(project) && !project.repo_url ? { ...project, repo_url: (await reportOf(ownerOf(ctx), nameKeyOf(project)))?.repo_url } : project;
    // L28-5: a name awaiting the join question keeps its own report, so it never resolves to the repo meanwhile.
    for (const k of new Set([key, projectKeyOf(project), ...(pre.join ? [] : [nameKeyOf(project)])])) await saveReport(ownerOf(ctx), k, report as Project, ctx.now, { clearDemo });
  }
  if (i.program_id || i.program_url) {
    const one = await oneProgram(ctx, i.program_id ?? '', project, i.project_id, i.ask, key, problems, i.program_url);
    if (one) return one;
    // v3.9.3: a page with no name to add it under, naming no private or pending program, is named, never read.
    unread.push('program_url was not read: pass it with the name as program_id');
  }
  // L24-2 (v6.1.16 Task 11): the open list offers no yes.
  if (!project) await markOffer(ctx.installationId, null, ctx.now);
  if (!project) return openList(ctx, parsed && !parsed.ok ? parsed.problem : null, rawName(i.project), i.filter?.all === true);

  const facts = await factsOf(project, ctx, key);
  problems.push(...(facts.problems ?? []));
  const open = await listOpenPrograms(ctx.now);
  const owner = ownerOf(ctx);
  // The record is read only for a linked installation.
  const side = ctx.builderId === null ? null : await recordSide({ builderId: ctx.builderId, now: ctx.now, projectId: i.project_id, facts, read: readerOf(ctx) });
  if (side) problems.push(...side.problems);
  // A project_id the record does not hold is named, and the match goes on by the repo (v6.1.7, C17).
  if (i.project_id !== undefined && !side?.record.projects.some((p) => p.id === i.project_id)) problems.push('project_id not known; matched without it');
  // L23-7, L23-19 (v6.1.16): stale claims are released on every project find, linked or not, and said by title.
  const releasedAll = await releaseStale(owner, ctx.now);
  // L18-4, L36-1 (v6.1.18 Task 4): a program the builder sends themselves, started on this project (or on none) over an
  // hour ago with nothing recorded, is asked about (once per installation every 7 days, marked only when the builder
  // text shows it: fix round 1) and, while the ask is open, never listed to draft again on this project.
  const sentHere = (p: string) => p === key || p === i.project_id || p === side?.projectId;
  const sentOpen = await askSent(owner, open, ctx.now, sentHere);
  const sentDue = await sentAsksOpen(ctx.installationId, sentOpen, ctx.now);
  const sentIds = new Set(sentOpen.map((a) => a.program_id));
  const dueIds = new Set(sentDue.map((a) => a.program_id));
  // L36-2: a kept claim's release line is its ask; said only when the ask is due, and then not asked twice.
  const released = releasedAll.filter((p) => !p.ask || dueIds.has(p.program_id));
  // L46-1 (v6.1.20): signed out, the release lines are not said (`unlinkedPart`), so a kept builder-sent claim past the
  // claim hours is asked through the sent ask itself.
  const askSentNow = sentDue.filter((a) => !(side && released.some((p) => p.program_id === a.program_id)));
  // L28-4 (v6.1.16 Task 14): a send leaves only its own project's list (`here`, below).
  const skip = await excluded(owner, (p) => p === key || p === i.project_id || p === side?.projectId);
  const all = i.filter?.all === true;
  // The never list is the only policy that hides a program; the approval's limits only stop the agent sending alone.
  const listed = side ? notNever(side.record) : () => true;
  // L41-2 (v6.1.19): this agent's own live start, under the hour, on a program the builder sends: the draft is out with
  // the builder, so it leaves the Ready rows and the need line and is said as drafted, until the sent ask takes over.
  const draftedAll = [...(await claimed(owner, (p) => p !== null && sentHere(p)))].filter(([id, h]) => h.by === ctx.installationId && !h.held && h.project !== null && sentHere(h.project)
    && Date.parse(h.since) > ctx.now.getTime() - SENT_ASK_AFTER_HOURS * 3_600_000 && !sentIds.has(id));
  const draftedIds = new Set(draftedAll.map(([id]) => id).filter((id) => open.find((r) => r.id === id)?.file.submit === 'builder'));
  const programs = open.filter((r) => !skip.has(r.id) && !sentIds.has(r.id) && listed(r) && (!i.filter?.category || categoryOf(r.file) === i.filter.category));
  const byId = new Map(programs.map((r) => [r.id, r]));
  const done = await doneOn(owner, key);
  // The builder's own tier when one was read; else (unlinked, or linked before any read: R3c) the tier the public code
  // read alone supports; not read, the tier the report supports (B20, v6.1.8), none for nothing reported, where no
  // program with a bar fits. Bars apply only to a project with a chain (B20b). The provisional tier is never shown as evidence.
  const gate = gateFor(side, facts);
  const verdicts = programs
    .map((r) => evaluate(r, facts, done.of(r.id), ctx.now))
    .map((v) => gate(v, byId.get(v.program_id)!));

  // L41-2: a ready program this agent drafted under the hour for the builder to send leaves the Ready rows.
  const drafted = verdicts.filter((v) => v.status === 'ready' && draftedIds.has(v.program_id)).map((v) => ({ program_id: v.program_id, title: byId.get(v.program_id)!.file.title }));
  const readyV = rankReady(verdicts.filter((v) => v.status === 'ready' && !draftedIds.has(v.program_id)), byId);
  const mainnets = new Set(facts.chains.filter((c) => c.mainnet).map((c) => c.chain));
  // The project's own chains: the reported ones in order, then the ones the code read found (fix round 3, N-4).
  const projectChains = [...new Set([...(project.chains ?? []).map((c) => c.chain), ...facts.chains.map((c) => c.chain)])];
  // R18e tie-break (v6.1.7): the chain the agent reported first, not the repo's first read. N-4 (v6.1.9): a program on
  // the project's own chain ranks first.
  // N1 (v6.1.12): a rule-bearing program whose rule keyword the project names competes as a rule-free step.
  const hit = (v: Verdict) => keywordHit(byId.get(v.program_id)!, facts, v.gaps);
  // Review I5 (v6.1.23): an address-only audit row ranks after the money rows unless the builder's own words name contracts.
  const gapV = rankGaps(verdicts.filter((v) => v.status === 'gap'), byId, mainnets, project.chains?.[0]?.chain, projectChains, hit, hasContracts(facts));
  // N-3 (v6.1.9): a program the builder acted on (a step marked done, or a live claim of theirs) heads its group in the
  // default list until it is applied or skipped (both leave the list).
  // L1d-1 (v6.1.11): only a claim on this project counts, by its stored project (the record id or the project key).
  const here = (p: string | null) => p !== null && (p === key || p === i.project_id || p === side?.projectId);
  const allClaims = await claimed(owner, here);
  const claims = new Map([...allClaims].filter(([, h]) => here(h.project)));
  const live = [...claims].filter(([, h]) => Date.parse(h.since) > ctx.now.getTime() - CLAIM_HOURS * 3_600_000).map(([id]) => id);
  const acted = new Set([...done.own.keys(), ...live]);
  const pinned = (v: Verdict) => acted.has(v.program_id);
  // Remote and in-person ready programs are capped apart, each in rank order (acted-on first), so the default list
  // always leads with something the builder can apply to now.
  // O1 (v6.1.10): a program closing within 7 days that the project fits is always listed, ahead of the caps.
  const soon = (v: Verdict) => closingSoon(byId.get(v.program_id)!.file, ctx.now);
  const attending = (v: Verdict) => byId.get(v.program_id)!.file.in_person;
  // L1c-2 (v6.1.10): a rule the project names none of the keywords of is unlikely: the full list only.
  const unlikelyV = (v: Verdict) => unlikely(byId.get(v.program_id)!, facts, v.gaps);
  // L38 big 3 (v6.1.18 Task 10): the full list lists every in-person program with gaps in the In person block (the
  // Monad Blitz bug: only rule-only ones moved); the default list keeps only the rule-only ones there.
  const attendIn = (every: boolean) => (v: Verdict) => attending(v) && (every || rulesOnly(v.gaps));
  /** What the list shows, by default or (`every`) in the full list: one function for both (fix round 1, M1). */
  const selectionOf = (every: boolean) => {
    const readyOrder = every ? readyV : [...readyV.filter(pinned), ...readyV.filter((v) => !pinned(v))];
    const shownReady = shownReadyOf(readyOrder, every, attending, soon);
  // Acted-on programs first, then those closing soon, then real changes and at most one rule-bearing program by default
  // (R18b): the one on the project's chains if any (R18e, fix round 3) in its rank place (L1c-3), else the first, in
  // the last slot only (N-2); a keyword hit takes its own slot in rank order (N1, v6.1.12). In-person programs are
  // never in the default step list (R18d, R18f); `more` counts them.
  // L12-7 (v6.1.14): a project with a chain never sees a deploy on another chain by default; filter.all shows it.
    const stepGaps = shownGapsOf(gapV, every, MAX_GAPS, attending, projectChains,
      (v, chain) => byId.get(v.program_id)!.file.chains.includes(chain), pinned,
      { unlikely: unlikelyV, soon, hit, offChain: (v) => offChain(v, byId, projectChains) });
    // O2 (v6.1.10): an in-person program that needs only a rule to confirm lists in the In person block, in the slots
    // the in-person ready ones leave (all of them with filter.all), each closing soon past the cap.
    const inBlock = attendIn(every);
    const attendV = gapV.filter((v) => inBlock(v) && (every || !unlikelyV(v)));
    const attendShown = every ? attendV : cappedOf(attendV, Math.max(0, MAX_IN_PERSON - shownReady.filter(attending).length), soon);
    return { shownReady, shownGaps: [...stepGaps.filter((v) => !inBlock(v)), ...attendShown] };
  };
  const { shownReady, shownGaps } = selectionOf(all);
  // L18-1 (v6.1.18): the rows the rank cap left out of the default view, and those of them closing within 7 days (in
  // closing order, at most two), for the builder's more line. The full list leaves none out.
  const nearIds = new Set([...readyV, ...gapV.filter((v) => v.gaps.length === 1 || rulesOnly(v.gaps))].map((v) => v.program_id));
  const rankCapped = new Set([...readyV.filter((v) => !shownReady.includes(v)), ...gapV.filter((v) => !shownGaps.includes(v))].map((v) => v.program_id));
  /** L1i-5 (v6.1.16.1): the programs the default view lists (for the full list's closing Say). */
  const defaultIdsOf = (): Set<string> => {
    const d = selectionOf(false);
    return new Set([...d.shownReady, ...d.shownGaps].map((v) => v.program_id));
  };
  // In display order with the numbers the builder sees: ready, gaps, then in person.
  // Only another installation's claim marks a program: this agent's own claim is its to send. A claim on another
  // project marks it too, by that project's name (C1, v6.1.13), never pinning it (L1d-1); a claim with no project holds
  // it on every project's list, by default and in the full list (L13-8, L12-1, v6.1.14).
  // L24-1 (v6.1.16 Task 11): never another project's name (ruling 12). L24-4: a claim the builder held is theirs, not
  // another agent's: it is marked `held`, from any installation.
  const holds = side
    ? new Map([...allClaims].filter(([, h]) => h.by !== ctx.installationId && !h.held))
    : new Map<string, { since: string; project: string | null }>();
  const builderHeld = new Set([...allClaims].filter(([, h]) => h.held).map(([id]) => id));
  const marked = (id: string, r: Omit<ReadyProgram, 'n'>): Omit<ReadyProgram, 'n'> => {
    const hold = holds.get(id);
    // Fix round 1 (M6): a program another agent holds carries no agent step, as on the one-program reply.
    if (hold) {
      const { agent_step: _step, ...rest } = r;
      // v3.9.2 (review NB4): never ready for this agent, nor "Draft ... then send".
      return { ...rest, claimed_since: hold.since, ...stoppedState(rest, 'claimed') };
    }
    return builderHeld.has(id) ? { ...r, held: true, ...stoppedState(r, 'held') } : r;
  };
  // L47-6 (v6.1.22): a program won in an earlier round says so after its row.
  const hereProject = (p: string | null) => p === key || p === i.project_id || p === side?.projectId;
  const earlierHere = await earlierWins(owner, hereProject);
  const withEarlier = <T extends { program_id: string }>(r: T): T => {
    const w = earlierHere.get(r.program_id);
    return w === undefined ? r : { ...r, earlier_win: w ? amountsText(w) || null : null };
  };
  const { ready, gaps } = numbered(
    shownReady.map((v) => withEarlier(marked(v.program_id, readyOf(byId.get(v.program_id)!, v, facts, ctx.now, side, done.own.get(v.program_id))))),
    shownGaps.map((v) => withEarlier(gapOf(byId.get(v.program_id)!, v, done.of(v.program_id), ctx.now, hit(v), all && unlikelyV(v)))),
    // L38 big 3 (v6.1.18 Task 10): every in-person gap shown is numbered in the In person block.
    (g) => g.in_person,
  );

  /** Every ready program in `order` as the list would show it (the shown one when it is shown), held ones marked. */
  const tonightAll = (side: RecordSide, given: Verdict[], shown: ReadyProgram[]) => {
    // L23-9 (v6.1.16): a program closing within 24 hours goes first; one closing within the hour is never left out.
    const day = (v: Verdict) => {
      const e = byId.get(v.program_id)!.file.ends_at;
      return e !== null && Date.parse(e) - ctx.now.getTime() <= 86_400_000;
    };
    const order = [...given.filter(day), ...given.filter((v) => !day(v))];
    const rows = order.map((v) => byId.get(v.program_id)!);
    const every = order.map((v) => {
      const own = shown.find((p) => p.program_id === v.program_id);
      if (own) return own;
      return { ...marked(v.program_id, readyOf(byId.get(v.program_id)!, v, facts, ctx.now, side, done.own.get(v.program_id))), n: 0 };
    });
    const t = tonightOf({ auto_apply: true, max_per_night: side.record.policy.max_per_night, auto_sent_today: sentToday, ready: every, blockers: blockersOf(rows, side.record) });
    return { programs: t.list.map((p) => ({ program_id: p.program_id, title: p.title })), limit_used: t.limitUsed };
  };
  const last = await lastFindAt(ctx.installationId);
  const link = side ? null : await linkOf(ctx);
  const notice = await linkedNotice(ctx, link);
  const overnight = side ? await appliedOvernight(owner, last) : [];
  const sentToday = side?.record.policy.auto_apply ? await autoSentSince(owner, new Date(ctx.now.getTime() - 86_400_000)) : 0;
  // L13-9 (v6.1.14): tonight's list is one computation over every ready program (acted-on first), the same by default
  // and in filter.all: the cap of what is shown never decides what goes.
  const tonight = side?.record.policy.auto_apply ? tonightAll(side, [...readyV.filter(pinned), ...readyV.filter((v) => !pinned(v))], ready) : undefined;
  const again = side ? unapprovedSince(side.record, last) : 0;
  const moved = await since(owner, last, open, ready.map((r) => r.program_id), ctx.now, gaps.map((g) => g.program_id));
  const ledger = await summary(owner, open, ctx.now);
  const hiddenRows = all ? undefined : {
    count: rankCapped.size,
    // Task 7 (v6.1.18, Task 1 review minor): every one; the more line drops the shown ones by id, then names two.
    // L1n-12 (v6.1.23): named only when its own fit is ready, a rule or one gap away; the rest count in the number.
    closing: ledger.closing_soon.filter((c) => rankCapped.has(c.program_id) && nearIds.has(c.program_id))
      .map((c) => ({ program_id: c.program_id, title: c.title, closes_at: c.closes_at, closes_in: closesIn(byId.get(c.program_id)!.file, ctx.now) })),
  };
  // L23-4 (v6.1.16): every applied program past its results date with no result, asked once a day by each installation.
  const ask = await outcomeAsksDue(ctx.installationId, owner, await askOutcome(owner, open, ctx.now), ctx.now);
  await markAsked(owner, ask.map((a) => a.program_id), ctx.now);
  // L23-1 (v6.1.16): a standing-approval line over 24 hours old whose programs have no application since: said once.
  const promise = side ? await promisedOf(ctx.installationId) : null;
  const promiseDue = promise !== null && ctx.now.getTime() - promise.at.getTime() > 86_400_000;
  const sentSince = promiseDue ? await excluded(owner, here) : new Set<string>();
  const notSent = promiseDue ? promise.programs.filter((p) => !sentSince.has(p.program_id)) : [];
  if (promiseDue) await clearPromised(ctx.installationId);
  // L23-16 (v6.1.16): the shown list's hash against the last project find's.
  // L46-12 (v6.1.20): a program that moved from a step to ready is news, so the hash keeps each row's state.
  const hash = listHash([...ready.map((p) => `ready:${p.program_id}`), ...gaps.map((g) => g.program_id)]);
  const prevList = await lastList(ctx.installationId);

  const r0: Omit<FindReply, 'show_to_builder' | 'agent_note'> = {
    since: moved, ready, gaps,
    ...(all ? { not_fit: verdicts.filter((v) => v.status === 'no').map((v) => ({ program_id: v.program_id, title: byId.get(v.program_id)!.file.title, reason: v.reason ?? 'does not fit' })) } : {}),
    ledger, applications: await applicationsOf(owner, hereProject), ask_outcome: ask, ask_sent: askSentNow, as_reported: facts.as_reported,
    ...(drafted.length > 0 ? { drafted } : {}),
    ...(again > 0 ? { approvals_again: again } : {}),
    ...(problems.length > 0 ? { problems } : {}),
    ...(facts.notes && facts.notes.length > 0 ? { repo_notes: facts.notes } : {}),
    ...(side
      ? linkedPart(side, ready.map((p) => byId.get(p.program_id)!), released, overnight, sentToday, Boolean(project.repo_url || project.live_url))
      : { ...unlinkedPart(), blockers: blockersOf(ready.map((p) => byId.get(p.program_id)!), EMPTY_RECORD, false), ...(link && notice !== DELETED_NOTICE ? { sign_in: link } : {}) }),
    linked_notice: notice,
    ...(tonight ? { tonight } : {}),
    ...(notSent.length > 0 ? { not_sent: { programs: notSent, since: promise!.at.toISOString() } } : {}),
    ...(prevList && prevList.hash === hash ? { nothing_new_since: prevList.at.toISOString() } : {}),
  };
  // L1i-2 (v6.1.16.1): the numbers the builder sees are the numbers the JSON and track read.
  // The default view numbers its shown rows 1, 2, 3 (the rest after them). L1k-2 (v6.1.18): the full list numbers its
  // own rows 1..N in the order it shows them (ready, one step, in person), never the default view's numbers under its
  // other headings. Passes: `laid` lays the view out once for its shown order; `defaultSay` (full list only) writes
  // the default view's Say; `said` writes the reply from the final numbers.
  const lastOffer = await lastOfferOf(ctx.installationId);
  const byN = [...r0.ready, ...r0.gaps].sort((a, b) => a.n - b.n).map((x) => x.program_id);
  // Fix round 1 (M6): whether the project has a repo link, for what a sign-in checks.
  // v6.1.20: the project's name for the opening, and the catalog's short titles.
  const repoOpt = { repo: Boolean(project.repo_url), name: project.name, shorts: new Map(open.filter((x) => x.file.short_title).map((x) => [x.id, x.file.short_title!])) };
  const laid = replyParts(r0, last === null, ctx.now, lastOffer, all ? { all: true, ...repoOpt } : { ...repoOpt, ...(hiddenRows ? { hidden: hiddenRows } : {}) }).shown;
  // Task 7 review (v6.1.18): plain 1..N in that order.
  const stable = new Map([...laid, ...byN.filter((id) => !laid.includes(id))].map((id, k) => [id, k + 1]));
  const renum = <X extends { program_id: string; n: number }>(x: X): X => ({ ...x, n: stable.get(x.program_id)! });
  const r: Omit<FindReply, 'show_to_builder' | 'agent_note'> = { ...r0, ready: r0.ready.map(renum), gaps: r0.gaps.map(renum) };
  // L1i-5: the full list closes on the default view's Say, from the programs the default view lists.
  const defaultSay = all ? (() => {
    const ids = defaultIdsOf();
    return replyParts({ ...r, ready: r.ready.filter((p) => ids.has(p.program_id)), gaps: r.gaps.filter((g) => ids.has(g.program_id)) }, last === null, ctx.now, lastOffer, { asShown: true, ...repoOpt }).say;
  })() : undefined;
  // Every gap of this find (not only the shown ones), in rank order, so track started can say what is still missing.
  // An unfiltered find and filter.all write them; a category filter sees only part of the list and leaves them (v6.1.7, C24a).
  const remembered = i.filter?.category === undefined
    // Fix round 1 (I1, v6.1.18 Task 8): with the rule items the row lists, so one rule yes confirms those only.
    ? Object.fromEntries(gapV.slice(0, MAX_REMEMBERED_GAPS).map((v) => [v.program_id, { what: v.gaps[0].what, kind: v.gaps[0].kind, item: v.gaps[0].item, ...ruleItemsOf(v.gaps) }]))
    : undefined;
  // C58: a description left out is the README's first sentence, or nothing when the README was not read.
  const description = project.description ? null : facts.description ? 'readme' : 'none';
  // L24-2 (v6.1.16 Task 11): read the last offer, then keep this reply's.
  // L1i-6 (v6.1.16.1): the full list says every close, beyond the gap lines' own window (the JSON keeps closes_at).
  const closes = all ? new Map(shownGaps.map((v) => [v.program_id, closesIn(byId.get(v.program_id)!.file, ctx.now) && closeDay(byId.get(v.program_id)!.file, ctx.now) ? closesIn(byId.get(v.program_id)!.file, ctx.now)! : ''])) : undefined;
  const said = replyParts(r, last === null, ctx.now, lastOffer, { all, ...repoOpt, ...(defaultSay ? { defaultSay } : {}), ...(closes ? { closes } : {}), ...(hiddenRows ? { hidden: hiddenRows } : {}) });
  await markOffer(ctx.installationId, said.offer, ctx.now);
  // L18-4 fix round 1 (v6.1.18 Task 4): a sent question is asked only when the builder text shows it; one the full view
  // or the line cap left out is not marked, not named to the agent, and comes back on the next find.
  // L41-11 (v6.1.19): one sent line; a program is shown when that line names it (three named, the rest counted).
  // Fix round 1 (M2): the exact question the reply builds, and the programs it names, never a title's substring.
  // L46-4 (v6.1.20): a category filter with no rows says so and offers the whole list, with no more line; review I4:
  // it asks no sent question, so none is marked asked.
  const emptyFilter = !all && i.filter?.category !== undefined && r.ready.length === 0 && r.gaps.length === 0;
  const sentAsk = sentAskOf(shortened(r, repoOpt.shorts));
  const asked = !emptyFilter && sentAsk.question !== null && said.text.split('\n').some((l) => l.startsWith(sentAsk.question!));
  const namedIn = (id: string) => asked && sentAsk.named.includes(id);
  const shownSent = (r.ask_sent ?? []).filter((a) => namedIn(a.program_id));
  const shownRel = r.released.filter((p) => p.ask && namedIn(p.program_id));
  // L47-4 (v6.1.22): each with its project; a kept claim's release line its own (fix round 1, Minor 4; '' for none).
  await markSentAsked(ctx.installationId, owner, [
    ...shownSent.map((a) => ({ program_id: a.program_id, project_id: a.project_id })),
    ...shownRel.map((p) => ({ program_id: p.program_id, project_id: p.project_id ?? null })),
  ], ctx.now);
  const unshown = [...(r.ask_sent ?? []).filter((a) => !shownSent.includes(a)), ...r.released.filter((p) => p.ask && !shownRel.includes(p))];
  const rOut = { ...r, ask_sent: shownSent, released: r.released.filter((p) => !p.ask || shownRel.includes(p)) };
  const hiddenOut = said.hidden.filter((l) => !(l.startsWith('Did you send ') && unshown.some((a) => l.includes(shortTitle(a.title, repoOpt.shorts.get(a.program_id))))));
  // L29-26 (v6.1.16 Task 15): what the default view left out goes to the agent, and `more` says so.
  const reply = {
    // Review I4: the account notice (and its sign-in link) stays; the Say is its own sentence, last.
    show_to_builder: emptyFilter ? paragraphs(emptyFilterLine(project.name, open.length), r.linked_notice ?? null, EMPTY_FILTER_SAY) : said.text,
    agent_note: [agentNote(rOut, { more: said.more, description, hidden: hiddenOut, all, say: said.say }), said.say.includes(FULL_RULE_SAY) ? FULL_NUMBER_NOTE : '', unreadNote(unread), rOut.ready.some((p) => p.agent_step) ? MANIFEST_NOTE : ''].filter(Boolean).join('\n'),
    ...jsonLists(rOut),
    more: said.more > 0 || said.hidden.length > 0,
    more_count: said.more,
  };
  await markFind(ctx.installationId, ctx.now, remembered, key);
  // L29-15 (v6.1.16 Task 15): the numbers the builder sees, so track takes "3" for the program numbered 3.
  const byNumber: string[] = [];
  for (const p of [...r.ready, ...r.gaps]) byNumber[p.n - 1] = p.program_id;
  await markList(ctx.installationId, hash, ctx.now, Array.from(byNumber, (x) => x ?? ''));
  // L29-11 (v6.1.16 Task 15): what the next send needs from the builder, for record's note (an unfiltered linked find).
  // L45-1 (v6.1.19): each need with the form field it fills, so a record set that saves it clears it at once.
  if (side && i.filter?.category === undefined) {
    const first = sendableOf(r)[0];
    const fields = first ? unvouchedRequired(first.fields) : [];
    await markNextNeeds(ctx.installationId, (first?.need_you ?? []).map((words, n) => (fields.length === first!.need_you.length ? { words, key: fields[n].key, program_id: first!.program_id, project_id: side.projectId } : words)));
  }
  // L23-1 (v6.1.16): the programs the standing-approval line named, kept with the first time a still-open promise was made.
  if (tonight && tonight.programs.length > 0) {
    const kept = promise && !promiseDue ? promise : null;
    const merged = [...(kept?.programs ?? []), ...tonight.programs.filter((p) => !kept?.programs.some((k) => k.program_id === p.program_id))];
    await markPromised(ctx.installationId, merged.map((p) => ({ program_id: p.program_id, title: p.title })), kept?.at ?? ctx.now);
  }
  // L13-7 (v6.1.14): whether standing approval was on, so a send after it is turned off says so.
  if (side) await markFindAuto(ctx.installationId, side.record.policy.auto_apply);
  await noticeTaken(ctx, notice);
  return reply;
}

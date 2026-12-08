/**
 * The track tool: validates the input, writes the ledger (or, for started, the claim), and answers
 * with one line for the builder, one for the agent, and the updated ledger.
 */
import { COPY_V37, copy } from './copy';
import { z } from 'zod';
import { getBuilder, getRecord, ownerKey, takeUnlinkedNotice, tieWhoOf, unlinkedReason, withRecord } from '../v6/builders';
import { DELETED_NOTICE, shortTitle } from '../v6/reply-words';
import { CLAIM_HOURS, UNLINKED_MEANWHILE, UNLINKED_SEND_NOTE, claim, stillLinked } from '../v6/claims';
import { INFO_ONLY_SEND, NEW_ORGANIZER_SEND } from './official-page';
import { APPROVAL_OFF, HAD_CLOSED, NIGHT_LIMIT, NOT_OPENED, REQUIRED_MISSING, STEP_AWAY, blockersOf, builderPresses, outsideApproval, readyAtSend, requiredLeftOut, storedRecordContext, storedSide } from '../v6/find-record';
import { prefill, unvouchedRequired } from './prefill';
import { wantsManifest } from './funding-manifest';
import { cachedRepoFacts, cachedRepoMiss, cachedRepoId, cachedRepoLink, cachedRepoParent, repoEvidence, repoKey, repoTie, reportOnlyFacts, type RepoTie } from './repo-facts';
import { findAutoWas, forgetGap, lastGaps, lastListIds, lastProjectKey, markOffer, rememberGap, unmarkNightFind } from './installations';
import { PROJECT_DESCRIPTION, ProjectArg, identityOf, nameKeyOf, parseProject, projectKeyOf, unknownProjectKeys, type Project } from './project-input';
import { UNKNOWN_PROJECT, pickProject, recordProjectKey, recordProjectOf } from './track-project';
import { CATALOG_ADD_NOTE, catalogMiss, closedAt, echoName, isOpenAt, statusAt, getProgram, listOpenPrograms, LIST_GONE, listMiss, listRef, looksLikeListRef, programIdOf, unknownProgramLine } from './programs';
import { closeDay, dayWords } from './deadline';
import { ALREADY_SENT_PROJECT, ALREADY_SENT_REPO, ALREADY_SENT_UNLINKED, CANT_CONFIRM_NAME_NOTE, COFOUNDER_CLAIM_NOTE, COFOUNDER_SENT_NOTE, COFOUNDER_STARTED, HELD_SENT_NOTE, OFF_HOST_SENT_NOTE, KEPT_APART, NAME_ONLY_NOTE, NAME_ONLY_SENT_NOTE, NOT_YOUR_REPO, OTHER_CLAIM_NOTE, OWN_CLAIM_NOTE, CANT_CONFIRM_REPO, SENT_TWICE, SIGN_IN_FIRST, SIGN_IN_USERS, SIGN_IN_USERS_NOTE, claimed, doneItems, gapItemOf, isEarlierRound, type EarlierWin, heldUnder, joinRows, pickRow, projectWords, rekeyByRepoId, repoKeyOf, record, reportOf, saveJoinDecision, saveReport, resolvedKey, resultOf, summary, titleOf, type Ledger, type ParentRepo, type Status } from './ledger';
import { clock, midSentence, unreadNote } from './reply';
import { codeChecked, evaluate, itemKey, licenseRead, repoGaps, unlikely } from './eligibility';
import { PRIVATE_PREFIX, eligibilityOf } from './program-file';
import { sql } from './db';
import { PaymentKeyInput, inputDetail, inputError, readLoosely, refuse as refused, type LooseRules } from './tool-input';
import { AMOUNT_DOT, AMOUNT_UNREAD, KNOWN_CURRENCIES, UNKNOWN_CURRENCY, isUnknownCurrency, readAmount, type UnknownCurrency } from './amount';
import { amountsText, moneyAt, moneyOf as tileMoney, moneyText } from './programs-read';
import { cleanText, quoteName } from './controls';
import { flagOn } from './flags';
import { TRACK_DESCRIPTION } from './tool-text';
import { CheckInput, DraftFields, FieldOptions, draftGate, runCheck, storeDraft, storeFinal } from '../v6/drafts';
import type { DraftCheck } from '../v6/draft-check';
import { refileRow } from '../v6/refile';
import { correctSentAt, type SentAtFix } from '../v6/sent-at-fix';
import { DATE_FIELDS, DateReportInput, reportDate } from '../v6/date-reports';
import type { PageReader, RedirectReader } from './official-page';
import { NUMBER_RULE_NOTE } from '../v6/draft-numbers';
import { FIELDS_UNREAD, LIVE_CHECKED, liveForm, liveReplyKeys, liveRequirements, type LiveForm } from '../v6/live-form';
import type { WriteDeps } from './programs-api';
import { PRIVATE_LIMIT, PRIVATE_SAVED, PRIVATE_UPDATED, PrivateProgramInput, privateIdOf, privateProgramOf, privateSavedNote, savePrivate, trackPrivate, type PrivateProgram } from '../v6/private-programs';
import { BY_NAME_ONLY, BY_PAGE_ONLY, CHECK_NOTHING, PENDING_LINE, genericCheckNote, genericProgramOf, resolveProgram, type Resolved } from '../v6/program-resolve';
import { EMPTY_RECORD } from '../v6/record';
import { AFTER_SEND, BEFORE_SEND, LIST_MAX, ListInput, UnitField, V2Fields, reasonNeeded, zoneUnstated, afterWrite, deadlineZoneUnknown, listTracked, sentAtOf, sentAtProblem, splitV2, stageAfterSend, stageLine, type TrackedItem, type V2 } from '../v6/track-states';

/** The most field keys a send keeps (v6.1.13, B6); the rest are dropped, never refused. */
export const FIELDS_KEPT = 200;
/** The most characters of a send's note the ledger keeps (L13-3, v6.1.14). */
export const NOTE_KEPT = 280;

export const TrackInput = z
  .object({
    // Fix round 1 (N3): `join` with gap_done and item join:{name} is the builder's yes to find's join question.
    program_id: z.string().min(1).max(80).describe("The program's id or name; join with gap_done and item join:{name} for the yes to the join question"),
    status: z.enum(['started', 'applied', 'won', 'rejected', 'no_result', 'skipped', 'unskip', 'gap_done', 'held']),
    /** L13-5 (v6.1.14): no ceiling here; the ledger answers a win over the program's pay with its own line. L22-6
     *  (v6.1.16): US dollars, cents kept; an alias of `amount` with currency USD. */
    // L29-3 (v6.1.16 Task 15): the schema words.
    amount_usd: z.number().finite().min(0).optional().describe('dollars as a number (5000 or 1234.56)'),
    /** L22-2, L22-6 (v6.1.16): won only: the amount as a number or text ("5k", "$2,500.50", "2000 EUR", "€2000"). */
    amount: z.union([z.number().finite(), z.string().trim().max(40)]).optional(),
    /** L22-2 (v6.1.16): won only: the amount's three-letter currency code, default USD (or the win's own currency). */
    currency: z.string().trim().max(10).optional(),
    /** T8-F1 (v6.1.14): won only: a further payment of a win already recorded, with the caller's own key (a repeat adds nothing). */
    payment: PaymentKeyInput.optional(),
    /** L45-20 (v6.1.19): won only: the win came from outside EarnKit (an earlier round), so a program not open yet takes it. */
    outside: z.boolean().optional().describe('won only: true when the win came from outside EarnKit, such as an earlier round'),
    /** L13-3 (v6.1.14): the form already went out, so a long note is cut to NOTE_KEPT characters, never refused. */
    // L25-24 (v6.1.16): described, and kept on started too.
    // L24-7 (v6.1.16 Task 11): cleaned like every other written text.
    note: z.string().transform((x) => cleanText(x, NOTE_KEPT)).optional().describe('What you want remembered about this send.'),
    item: z.string().max(80).optional(),
    project_id: z.string().max(40).optional(),
    /** L29-23 (v6.1.16 Task 15): agent when left out. */
    submitted_by: z.enum(['agent', 'builder']).optional().describe('Who pressed submit: agent (the default) or builder'),
    /** B6 (v6.1.13): the form already went out, so a long list is never refused: the first FIELDS_KEPT keys, each cut to 60. */
    // L45-21 (v6.1.19): a key named twice is kept once; the keys past FIELDS_KEPT are named as dropped (`fieldsPast`).
    fields_used: z.array(z.string()).transform((xs) => [...new Set(xs.map((x) => x.slice(0, 60)))].slice(0, FIELDS_KEPT)).optional(),
    /** The project find was called with (v6.1.10 L1c-1), find's own schema (v6.1.14 T5), read by find's parser and limits (v6.1.13 B5): cut and dropped, never refused. */
    project: ProjectArg.loose().describe(PROJECT_DESCRIPTION).meta({ required: ['name'] }).optional(),
  })
  .strict();

/** v3.8 E8: saving a private program row: `action: add_private` with the program in `private`. */
const AddPrivateInput = z.object({ action: z.literal('add_private'), private: PrivateProgramInput }).strict();

/**
 * v3.8: the track arguments advertised to agents, by the flags on. Flag off is `TrackInput` itself, so the tool list is
 * unchanged. `track_v2` (E9) adds `action: list` with `limit` and `cursor`, the five new statuses, `held_reason`,
 * `proof`, `round` and `application_id`; `draft_check` (E11) adds `action: check` with `fields` and `proof_links`,
 * and `final` on an agent's applied; `private_rows` (E8) adds `action: add_private` with `private`. With any, program_id
 * and status are not required (an action names neither). Pure given `env`.
 */
export function trackAdvertised(env: Record<string, string | undefined> = process.env): z.ZodObject {
  const v2 = flagOn('track_v2', env);
  const draft = flagOn('draft_check', env);
  const priv = flagOn('private_rows', env);
  if (!v2 && !draft && !priv) return TrackInput;
  const actions = [...(priv ? ['add_private'] : []), ...(v2 ? ['list', 'refile', 'report_date'] : []), ...(draft ? ['check'] : [])] as [string, ...string[]];
  return TrackInput.extend({
    action: z.enum(actions).optional().describe([
      ...(priv ? ['add_private: save a program the catalog cannot list (apply by email, a page EarnKit cannot check), visible to this builder only; pass it in private'] : []),
      ...(v2 ? ['list: every tracked application, limit at a time; pass next_cursor as cursor until it is null',
        'refile: the application of program_id filed under the wrong project moves to project (or project_id), state, sent_at, proof and history kept; a row already there merges into one (from_project picks which when several)',
        "report_date: the catalog's date for program_id is wrong: field (ends_at or starts_at), date as the page gives it, quote (the official page's own words for it) and source_url; EarnKit checks the official page and corrects it, or keeps it for the operator"] : []),
      ...(draft ? ['check: the draft check on fields (form key to text) for program_id, before an agent sends'] : []),
    ].join('. ')),
    ...(priv ? {
      private: PrivateProgramInput.optional(),
      // v3.8 G-B F
      program_url: z.string().url().max(500).optional().describe("A program the catalog lacks: its https page; with the program's name as program_id, it is saved as the builder's private program and tracked"),
    } : {}),
    ...(draft ? {
      fields: DraftFields.optional().describe('check only: the draft, form key to text'),
      field_options: FieldOptions.optional().describe("check only, private or pending programs: a choice field's options as the form shows them (key to options), for a key with no form field; an answer that is exactly one short option is not read as a claim, but a traction figure always needs proof"),
      proof_links: z.array(z.string().url().max(500)).max(20).optional().describe('check only: links the draft may cite beyond the record'),
      final: DraftFields.optional().describe("applied by the agent: the fields as sent, the text the check passed"),
    } : {}),
    ...(v2 ? {
      status: z.enum([...TrackInput.shape.status.options, ...BEFORE_SEND, ...AFTER_SEND]),
      ...V2Fields,
      ...UnitField,
      limit: z.number().int().min(1).max(LIST_MAX).optional().describe('list only: rows per page'),
      field: z.enum(DATE_FIELDS).optional().describe('report_date only: the date that is wrong'),
      date: z.string().max(40).optional().describe('report_date only: the date the page gives (an ISO date, or a date-time with its offset)'),
      quote: z.string().max(300).optional().describe("report_date only: the official page's own words stating that date"),
      source_url: z.string().url().max(500).optional().describe('report_date only: where the builder saw it'),
      from_project: z.string().max(500).optional().describe("refile only: the project key the row is under now (track list's project_id), when the program has several"),
      cursor: z.string().max(400).optional().describe("list only: the last page's next_cursor"),
    } : {}),
  }).partial({ program_id: true, status: true });
}

/** v3.8 E9: the words `track_v2` adds. */
export const V2_TRACK_TEXT =
  " applied needs proof (proof.url: the confirmation page or entry link, or proof.confirmation: the confirmation message reference); held needs held_reason, except on a deadline with no time zone, where EarnKit sets deadline_timezone_unknown itself; a builder's past send takes sent_at. found, registered and needs_build park a program before a send; interview and delivered follow a send and a win. action list reads every tracked application with its state and deadline in the builder's timezone.";

/** v3.8 E11: the words `draft_check` adds. */
export const DRAFT_TRACK_TEXT =
  ' Before an agent sends, call track with action check, program_id and fields (form key to text); it lists unsupported numbers and links, claims the builder record contradicts, length, filler and never-claim phrases. An agent\'s applied then needs final, the same text the check passed. On a private or pending program (its private- id, name or page as program_id) the check is generic: no rules, and the keys of the form find read from the live page (else your own snake_case keys, with field_options for its choice fields). Each flagged number says why, and accepted lists each number a rule passed.';

/** v3.9 proof-first (#159): the words `proof_first` adds to the check's. */
export const PROOF_TRACK_TEXT =
  ' The check also lists a traction or team claim the record holds no proof for (unproven_claim): record the proof with record set proof, or cut the sentence. Its proof list is the record\'s proof, the strongest first; lead with it.';
/** v3.9 proof-first: the check's agent line when a claim has no proof. */
export const UNPROVEN_NOTE = 'For each unproven claim, collect its proof from the repo or environment and save it with record set proof, or cut the sentence.';

/** v3.8 E8: the words `private_rows` adds. */
export const PRIVATE_TRACK_TEXT =
  " With action add_private and private { title, url, organizer, reward, ends_at, tz, note }, save a program the catalog cannot list, for this builder only; track it by the id the reply gives. A private program is never sent by an agent: record the builder's own send with submitted_by builder. A program EarnKit was asked to add resolves by its name or page too.";

/** The track description by the flags on (`trackAdvertised`). Pure given `env`. */
export const trackDescription = (env: Record<string, string | undefined> = process.env): string =>
  TRACK_DESCRIPTION + (flagOn('private_rows', env) ? PRIVATE_TRACK_TEXT : '') + (flagOn('track_v2', env) ? V2_TRACK_TEXT : '') + (flagOn('draft_check', env) ? DRAFT_TRACK_TEXT + (flagOn('proof_first', env) ? PROOF_TRACK_TEXT : '') : '');

/** `application_id` (L13-1, T5-F1 v6.1.14): on a claim and on a send recorded, the application's own id; a program's screen matches its outcome by it. */
type Result = {
  show_to_builder: string; agent_note: string; ledger: Ledger; already_started?: true; application_id?: string; refused?: true; next?: NextReady;
  /** v3.8 E9: track list's page. */
  applications?: TrackedItem[]; total?: number; next_cursor?: string | null;
  /** v3.8 E11: track check's result. */
  check?: DraftCheck;
  /** v3.8 E8: the id a private program was saved under (add_private). */
  program_id?: string;
};
/** L36-12 (v6.1.18): the next ready program after a send, so the next started needs no find. */
/** L41-3 (v6.1.19): `rules` are the rules still to confirm when the next program is one yes away; empty when ready. */
type NextReady = {
  program_id: string; title: string; money: string; draft: boolean; fields: { key: string; from: string; value: string | null; required: boolean }[]; rules: { item: string; what: string }[];
  /** L47-S1 (v6.1.22): the second one-yes program, for the agent when the builder says no (never on the builder line). */
  alt?: { program_id: string; title: string; money: string; draft: boolean; rules: { item: string; what: string }[]; keys: string };
};
/** The track input with its project parsed as find parses it (`parseProject`, partial: v6.1.13 B5). */
/** `picked_key` (v3.8 G-B C): the project key `pickProject` chose for a call that named none. */
type TrackIn = Omit<z.infer<typeof TrackInput>, 'project'> & { project?: Project; picked_key?: string };

/** Whether a project key (projectKeyOf) names no repo: a name alone, or no project. Pure. */
const repoLess = (key: string) => key === '' || key.startsWith('name:');
/** A passed project fact as text, or null. Pure. */
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** The owner's row for the program and project key (L28-4, v6.1.16 Task 14: `pickRow`; `anyProject` for a result). */
async function rowsHere(owner: string, programId: string) {
  return sql()<{ project_id: string | null; off_repo: string | null; status: string; application_id: string | null; claimed_by: number | null; claimed_at: Date | null; earlier_win: EarlierWin | null }[]>`
    SELECT project_id, off_repo, status, application_id, claimed_by, claimed_at, earlier_win FROM applications WHERE owner = ${owner} AND program_id = ${programId}`;
}
async function rowHere(owner: string, programId: string, key: string, anyProject = false) {
  return pickRow(await rowsHere(owner, programId), key, anyProject);
}

/** True when the owner's row for the program and project is an application already sent (applied or with a result).
 *  L47-6 (v6.1.22): a win from an earlier round (`isEarlierRound`) is no send of this round. */
async function sentHere(owner: string, programId: string, key: string, anyProject = false): Promise<boolean> {
  const r = await rowHere(owner, programId, key, anyProject);
  return r !== undefined && r.status !== 'started' && r.status !== 'skipped' && !isEarlierRound(r);
}


/**
 * L28-3 (v6.1.16 Task 14): whether a project key is a repo that is not the builder's: no login (unlinked), or no
 * public tie by the cached read (`ownsRepo`). A key that names no repo is never "not theirs".
 */
async function repoNotMine(ctx: TrackContext, key: string): Promise<boolean> {
  return repoKeyOf(key) !== null && (await tieOf(ctx, key)) === null;
}

/** L28-3 (v6.1.16 Task 14, controller ruling: fails closed): the builder's tie to the repo a project key names, or null. */
async function tieOf(ctx: TrackContext, key: string): Promise<RepoTie> {
  const repo = repoKeyOf(key);
  if (!repo || ctx.builderId === null) return null;
  const facts = (await cachedRepoFacts({ name: '', description: '', repo_url: repo } as Project)) ?? { repo_url: repo };
  // v3.8 G-B B: the builder's login, X handle and record logins, so the public signals are read before any sign-in ask.
  return repoTie(await tieWhoOf(ctx.builderId), facts, { repoUrl: repo, ...(ctx.gh ? { gh: ctx.gh } : {}) });
}
/** L28-1 (controller ruling): the other builder's login is said only on the caller's strong tie (owner or committer). */
const strong = (t: RepoTie) => t === 'owner' || t === 'committer';

/** L28-3 (fix round 1, M1): the builder's tie to the repo a key names and whether the evidence is against them. */
async function evidenceOf(ctx: TrackContext, key: string) {
  const repo = repoKeyOf(key);
  if (!repo) return { tie: null, against: false };
  const facts = (await cachedRepoFacts({ name: '', description: '', repo_url: repo } as Project)) ?? { repo_url: repo };
  return repoEvidence(await tieWhoOf(ctx.builderId), facts, { repoUrl: repo, ...(ctx.gh ? { gh: ctx.gh } : {}) });
}

/**
 * Fix round 1 (M3): when `key` is the current link of a cached GitHub read with a repo id, the owner's rows, steps,
 * confirmed rules and report under the repo's old links move to it (`rekeyByRepoId`, with the record projects that
 * keep that id).
 */
async function followRepoId(ctx: TrackContext, owner: string, key: string): Promise<void> {
  const repo = repoKeyOf(key);
  if (!repo || (await cachedRepoLink(repo)) !== repo) return;
  const id = await cachedRepoId(repo);
  if (id === null) return;
  const kept = ctx.builderId === null ? [] : (await getRecord(ctx.builderId)).projects.filter((p) => p.repo_id === id && p.repo_url).map((p) => projectKeyOf({ repo_url: p.repo_url }));
  await rekeyByRepoId(owner, id, repo, kept.filter(Boolean));
}

/** L28-5 (v6.1.16 Task 14): the item a builder's yes to the join question is tracked with: `join:` and the name. */
export const JOIN_ITEM = /^join:(.+)$/s;
/** L28-5: the builder line after a join. L35-1 (v6.1.16.1 Task 2): said only when something moved. */
export const JOINED = (name: string, repo: string): string => `Joined ${quoteName(name)} with ${repo}.`;
/** L35-1 (v6.1.16.1 Task 2): a yes to the join question when the name holds nothing apart from the repo. */
export const ALREADY_JOINED = (name: string, repo: string): string => `${quoteName(name)} and ${repo} are already one project.`;

/**
 * L28-5 (v6.1.16 Task 14): the builder's yes to the join question: the name-only project's sends, steps and confirmed
 * rules move to the repo's key, and the name reads as the repo from now on. Never for a repo that is not the
 * builder's; the program id is not read. L35-1 (v6.1.16.1 Task 2): in one transaction under the locks (`joinRows`):
 * when another builder already sent the repo, nothing moves and the send stays under its name (`KEPT_APART`); either
 * way the answer is kept with the project for this repo (its report, and the record project with this repo), so the
 * question is not asked again for this repo (fix round 1, I1: another repo is undecided).
 */
async function joinProject(ctx: TrackContext, owner: string, name: string, project: Project | undefined, refuse: (note: string, agentNote?: string) => Promise<Result>, programs: Awaited<ReturnType<typeof listOpenPrograms>>): Promise<Result> {
  const passed = projectKeyOf(project);
  const to = repoKeyOf(passed) ? passed : await lastProjectKey(ctx.installationId);
  const from = nameKeyOf({ name });
  if (!repoKeyOf(to) || !from) return refuse(copy().joinRepoAsk, 'Nothing was joined. Call track with program_id join, status gap_done, item join:<name> and the project with its repo_url.');
  if (await repoNotMine(ctx, to)) return refuse(NOT_YOUR_REPO, 'Nothing was joined: the repo is not the builder\'s.');
  const repo = to.replace(/^https:\/\//, '');
  const res = await joinRows(owner, from, to, await repoIdOf(to), await parentOf(to));
  const decision = 'taken' in res ? 'kept_apart' as const : 'joined' as const;
  if (decision === 'joined') {
    const report = await reportOf(owner, to);
    if (report) await saveReport(owner, from, report, ctx.now);
  }
  // Fix round 1 (I1): the answer is this name's for this repo only.
  await saveJoinDecision(owner, from, to, name, decision, ctx.now);
  if (ctx.builderId !== null)
    await withRecord(ctx.builderId, ctx.now, (cur) => {
      // Fix round 2 (M3): the record project with this repo and this name.
      const p = cur.projects.find((x) => x.repo_url && projectKeyOf({ repo_url: x.repo_url }) === to && nameKeyOf(x) === from);
      if (!p || p.join === decision) return { record: null, result: null };
      p.join = decision;
      return { record: cur, result: null };
    });
  const ledger = await summary(owner, programs, ctx.now);
  if ('taken' in res)
    return refused({ show_to_builder: KEPT_APART(dayWords(res.taken, ctx.now), name), agent_note: 'Nothing was joined: another EarnKit account already sent this repo. The send stays under its name; do not ask again.', ledger });
  return { show_to_builder: res.moved > 0 ? JOINED(name, repo) : ALREADY_JOINED(name, repo), agent_note: 'Call find again with the project.', ledger };
}

/** L28-6 (v6.1.16 Task 14): the GitHub id of the project's repo from its cached read (no fetch), or null. */
const repoIdOf = async (key: string): Promise<number | null> => (repoKeyOf(key) ? await cachedRepoId(key) : null);
/** L35-3 (v6.1.16.1 Task 2): a fork's parent from the project's cached read (no fetch), or null. */
const parentOf = async (key: string): Promise<ParentRepo | null> => (repoKeyOf(key) ? await cachedRepoParent(key) : null);

/** T5-F1 (v6.1.14): the agent note a claim adds, so the id goes in the form. */
export const APPLICATION_ID_NOTE = "If the form has a reference field, put application_id in it, so the program's result reaches these applications.";

/** The sent application's own id (L13-1, v6.1.14), as the reply field; none for a row without one. */
async function applicationIdOf(owner: string, programId: string, key: string): Promise<{ application_id?: string }> {
  const r = await rowHere(owner, programId, key);
  return r?.application_id ? { application_id: r.application_id } : {};
}

/** v6.1.18.1 (review M1): how old a cached read track's license check trusts, as find re-reads after 7 days. */
const LICENSE_READ_MS = 7 * 86_400_000;

/**
 * v6.1.18.1 (L41-1, review M4): what a license-check rule is at started or a send, as `evaluate` has it on the facts
 * find last read for this project (the report kept for its key, the repo's cached read under 7 days, never a fetch):
 * `ask` (the rule question), or `skip` when a repo step hides it (a public repo, code, a live repo), an OSI license on
 * a live repo confirms it, or no license file makes it the license file step. A name-only project reads its kept report
 * alone, as find does (v6.1.19).
 */
async function licenseRule(owner: string, file: ProgramRowOf['file'], projectKey: string, now: Date): Promise<'ask' | 'skip'> {
  const repo = repoKeyOf(projectKey);
  const kept = await reportOf(owner, projectKey);
  // v6.1.19 (v6.1.18.1 minor): a name-only project: find read its kept report alone, so a repo step that stands there
  // hid the rule; started never asks it either.
  // v6.1.20 review I3: a license no read has seen is unknown, never a rule to confirm (as `evaluate`).
  if (!repo) return 'skip';
  const project: Project = { ...(kept ?? { name: '', description: '' }), repo_url: repo };
  // A repo the read found private merges as private, as find merges it (v6.1.14 fix round 1, M1).
  const hidden = project.private === true || (await cachedRepoMiss(repo, now)) === 'private';
  const facts = hidden ? reportOnlyFacts({ ...project, private: true }) : await cachedRepoFacts(project, { now, ms: LICENSE_READ_MS });
  if (!facts) return 'skip';
  if (repoGaps(file, facts).length > 0) return 'skip';
  if ((facts.notes ?? []).includes('archived')) return 'ask';
  return facts.license !== undefined && licenseRead(facts) === 'unknown' ? 'ask' : 'skip';
}

/** The program's rules the owner has not confirmed yet on this project, by item key with its note. A license rule
 *  is asked only as find asks it (`licenseRule`, v6.1.18.1). */
async function openRules(owner: string, programId: string, projectKey: string, now: Date): Promise<{ item: string; note: string }[]> {
  const program = await getProgram(programId);
  if (!program) return [];
  const done = await doneItems(owner, programId, projectKey);
  const rules = eligibilityOf(program.file).filter((y) => y.kind === 'rule');
  const license = rules.some((x) => x.check === 'license') ? await licenseRule(owner, program.file, projectKey, now) : 'ask';
  const out: { item: string; note: string }[] = [];
  for (const x of rules) {
    const item = itemKey(x);
    if (x.check === 'license' && license === 'skip') continue;
    if (!done.has(item) && !out.some((o) => o.item === item)) out.push({ item, note: x.note ?? item });
  }
  return out;
}

/** The program's rules the owner has not confirmed yet. */
async function rulesLeft(owner: string, programId: string, projectKey: string, now: Date): Promise<number> {
  return (await openRules(owner, programId, projectKey, now)).length;
}

/** `gh`: tests' GitHub fetch for the repo-tie reads (v3.8 G-B B); the global fetch otherwise. */
export type TrackContext = {
  installationId: number; builderId: number | null; now: Date; gh?: typeof fetch;
  /** v3.8 G-B I F2 (tests): the official-page reader and the write's link probe for report_date. v3.9.5: the reader and
   *  the redirect reader the draft check's live form read uses (default the guarded readers). */
  readPage?: PageReader; write?: WriteDeps; readRedirect?: RedirectReader;
};

/** The statuses a ledger row may take after its program left the catalog. */
const RESULT_STATUSES: readonly string[] = ['won', 'rejected', 'no_result'];

/** L12-4, L13-4 (v6.1.14): how track reads wrong-typed arguments before TrackInput (`readLoosely`). */
const TRACK_LOOSE: LooseRules = { text: ['program_id', 'project_id', 'item'], objects: ['project'] };
/** L29-21 (v6.1.16 Task 15): status and submitted_by read in any case ("Applied", "APPLIED", "Agent"); any other
 *  value stays as given, so the strict check refuses it. */
function caseFolded(args: Record<string, unknown>): Record<string, unknown> {
  const out = { ...args };
  for (const k of ['status', 'submitted_by']) if (typeof out[k] === 'string') out[k] = (out[k] as string).trim().toLowerCase();
  return out;
}

/** L24-3 (v6.1.16 Task 11), L29-15 (Task 15): a name that is no one program by the strict lookup; nothing is written. */
export const WHICH_PROGRAM = unknownProgramLine([]);
/** L29-15 (v6.1.16 Task 15): the agent note beside WHICH_PROGRAM. */
export const WHICH_PROGRAM_NOTE = 'Nothing was recorded. program_id takes the id or the name; a list number maps to the id in the JSON.';
/** v3.9.3: a builder's own send to a program the catalog lacks (`private_rows`): the catalog add (find) and the private
 *  row (here) side by side, the catalog first. */
export const PRIVATE_OR_CATALOG = `${CATALOG_ADD_NOTE} To keep it as the builder's private program now, pass program_url (its https page) with the name as program_id here.`;
/** L29-23 (v6.1.16 Task 15): an applied with no fields_used is accepted, and the agent hears it. */
export const NO_FIELDS_NOTE = 'Pass fields_used next time; nothing was checked against your record.';
/** L29-7 (v6.1.16 Task 15): an agent's applied on an in-person program. */
export const IN_PERSON_SEND = (title: string) => `${title} is applied for in person; nothing to send.`;
/** L29-8 (v6.1.16 Task 15): a started or an agent's applied on a program whose rule is not confirmed for this project. */
// v6.1.20: the rule as one yes, in the reply's voice (no "Confirm the rule" label).
export const CONFIRM_RULE = (rule: string, title = 'It') => `${title} needs one yes from you first: ${midSentence(rule)}. Say yes if that is you.`;
/** L36-5 (v6.1.18): several rules still to confirm are one ask. */
export const CONFIRM_RULES = (rules: string[], title = 'It') =>
  rules.length === 1 ? CONFIRM_RULE(rules[0], title) : `${title} needs one yes from you first: ${rules.map(midSentence).join('; ')}. Say yes if all of that is you.`;
/** L36-5 (v6.1.18): a gap_done on a row's first rule item confirmed every rule that row listed. */
export const RULES_CONFIRMED = 'Tracked: those rules fit you.';
/** L29-3 (v6.1.16 Task 15): a win on a program with no application here, recorded as the builder's own send. L47-14
 *  (v6.1.22): a win outside EarnKit, never said as a send. */
export const OUTSIDE_WIN = (title: string, money: string) => `Recorded: ${title} won, ${money}. Noted: a win outside EarnKit.`;
/** L29-27 (v6.1.16 Task 15): the agent note wherever the builder hears "Say unskip" (L47-15, v6.1.22: one phrase). */
export const BRING_BACK_NOTE = 'On "unskip", call track with unskip.';
/** L47-8 (v6.1.22): gap_done on the rules a Next line named, after the builder's yes: the yes covers the send. */
export const NEXT_NOTED = COPY_V37.nextNoted;
/** L47-8 (v6.1.22, controller ruling): the same for a program the builder sends themselves. */
export const NEXT_NOTED_DRAFT = 'Noted; I draft it for you to send.';
/** L47-8 (v6.1.22): the agent note after it: no find. */
export const NEXT_GAP_NOTE = (id: string) =>
  `The builder's yes to the Next line covers the send: call track started with program_id ${id} and fill the form from next.fields; no find needed.`;
/** Final fix round (v6.1.22, I3): the same yes when the send cannot go now (signed out, a repo not shown to be theirs,
 *  the program closed or taken): no apply promise. */
export const NEXT_NOTED_LATER = 'Noted.';
export const NEXT_LATER_NOTE = 'Nothing is started; call find again and say what it shows before anything is sent.';
/** L45-20 (v6.1.19): started on a program the builder skipped. */
export const SKIPPED_START = (title: string) => `${title} is skipped. Say unskip and I bring it back.`;
export const SKIPPED_START_NOTE = 'Do not submit this one. When the builder says unskip, call track with unskip.';
/** L45-20 (v6.1.19): a win on a program that has not opened, unless the builder says it came from outside EarnKit. */
export const NOT_OPENED_WIN = (title: string) => `${title} has not opened; nothing to record.`;
/** L45-15 (v6.1.19): gap_done with no item on a program the agent named. */
export const WHICH_CHANGE_ON = (title: string): string => copy().whichChangeOn(title);
/** L24-4 (v6.1.16 Task 11): the agent note after track held. */
export const HELD_NOTE = 'Held: do not send it. When the builder says go, call track started and then send.';
/** L24-27 (v6.1.16 Task 11): the claim's 24 hours, in the agent note only. */
export const CLAIM_HOURS_NOTE = 'Other agents of this builder leave it alone for 24 hours.';
export { AMOUNT_DOT, AMOUNT_UNREAD };

/**
 * A win's amount for the ledger (L22-2, L22-6, v6.1.16): read by the shared reader, its currency left out when the
 * builder named none (so the win's own currency is kept). Pure.
 */
export function trackAmount(i: { amount_usd?: number; amount?: number | string; currency?: string }): { value: number; currency?: string } | null | 'bad' | 'ambiguous' | UnknownCurrency {
  const a = readAmount(i);
  if (a === null || a === 'bad' || a === 'ambiguous' || isUnknownCurrency(a)) return a;
  const named = i.currency !== undefined || i.amount_usd !== undefined || (typeof i.amount === 'string' && /[$€£]|[A-Za-z]{3}/.test(i.amount));
  return named ? a : { value: a.value };
}

/**
 * The project this track is about (projectKeyOf, v6.1.10 L1c-1): the project passed, else the record project named by
 * project_id, else the installation's last find with a project. `given` is false for the last find's. A name key whose
 * report names a repo is that repo's key (`resolvedKey`, W1 final round), as find reads it.
 */
async function projectOf(ctx: TrackContext, i: { project?: Project; project_id?: string; picked_key?: string }): Promise<{ key: string; given: boolean }> {
  const p = await givenProjectOf(ctx, i);
  return { ...p, key: await currentLink(await resolvedKey(ownerKey(ctx.installationId, ctx.builderId), p.key)) };
}

/**
 * Fix round 1 (M1): a repo key whose cached read now answers with another link (GitHub renamed or moved it, same id) is
 * that link, so a send by the name alone or with no project after a rename finds the renamed row, find or no find.
 * Cache only; any other key is itself.
 */
async function currentLink(key: string): Promise<string> {
  if (!repoKeyOf(key)) return key;
  const now = await cachedRepoLink(key);
  return now && now !== key && (await cachedRepoId(now)) !== null ? now : key;
}

async function givenProjectOf(ctx: TrackContext, i: { project?: Project; project_id?: string; picked_key?: string }): Promise<{ key: string; given: boolean }> {
  const passed = projectKeyOf(i.project);
  if (passed) return { key: passed, given: true };
  if (i.picked_key) return { key: i.picked_key, given: true };
  if (i.project_id !== undefined && ctx.builderId !== null) {
    const p = (await getRecord(ctx.builderId)).projects.find((x) => x.id === i.project_id);
    const key = projectKeyOf(p);
    if (key) return { key, given: true };
  }
  return { key: await lastProjectKey(ctx.installationId), given: false };
}

/** Whether `projectId` is one of the linked builder's record projects (an unlinked installation has none). */
async function knownProject(builderId: number | null, projectId: string): Promise<boolean> {
  return builderId !== null && (await getRecord(builderId)).projects.some((p) => p.id === projectId);
}

/**
 * A gap_done refused for its item (v6.1.8, 3.10). L45-10, L45-15 (v6.1.19): an item that matches none of a known
 * program's is the agent's copy, said to the agent only (an input error naming the items); with no item, the builder is
 * asked which change on that program (`WHICH_CHANGE_ON`), the note naming the rule item when every open item is a rule
 * (L24-17). Only an unknown program keeps the general line (`note`). The item keys go to the agent only.
 */
async function gapItemRefusal(owner: string, i: TrackIn, projectKey: string, note: string, items: string[], refuse: (note: string, agentNote?: string) => Promise<Result>, ledger: () => Promise<Ledger>): Promise<Result> {
  const program = await getProgram(i.program_id);
  if (!program) return refuse(note, `Items for this program: ${items.join(', ')}. Call track gap_done with one of them.`);
  if (i.item !== undefined)
    return { ...inputError(`Nothing was recorded. item did not match any gap of ${program.id}; the items are ${items.join(', ')}`), ledger: await ledger() };
  const done = await doneItems(owner, program.id, projectKey);
  const open = eligibilityOf(program.file).filter((x) => !done.has(itemKey(x)));
  const rules = [...new Set(open.filter((x) => x.kind === 'rule').map(itemKey))];
  if (rules.length > 0 && open.every((x) => x.kind === 'rule'))
    return refuse(WHICH_CHANGE_ON(program.file.title), `${rules.length === 1 ? `The rule item is ${rules[0]}.` : `The rule items are ${rules.join(', ')}.`} Call track gap_done with it once the builder says it fits.`);
  return refuse(WHICH_CHANGE_ON(program.file.title), `Items for this program: ${items.join(', ')}. Call track gap_done with one of them.`);
}

/** The agent's next step on a program the builder presses submit on (in person, or builder-only; v6.1.9). */
export const BUILDER_SUBMITS = 'The builder presses submit; prepare the answers and hand them over.';
/** v3.9.2 (review NB2): an email program the agent sends (`builderPresses` false): there is no form to submit, and
 *  it is outside any standing approval, so it goes only on the builder's yes. */
export const AGENT_EMAILS = 'Draft the email from the fields, run track check, and send it to the address once the builder says yes; then call track with applied, submitted_by agent and fields_used.';
/** After track started: fill and submit, or (`builderSubmits`) fill and hand over, or (`email`) the agent's email. */
const sendNote = (builderSubmits: boolean, email = false) =>
  builderSubmits
    ? `Fill the form from the fields. ${BUILDER_SUBMITS} Once it is sent, call track with applied, submitted_by builder and fields_used.`
    : email ? AGENT_EMAILS : 'Fill the form from the fields, submit, then call track with applied, submitted_by and fields_used.';

export async function track(ctx: TrackContext, input: unknown): Promise<Result> {
  // v6.1.9: a send tracked as the first call after the account was deleted writes nothing; the notice alone answers.
  const sending = (input as { status?: unknown } | null)?.status === 'applied';
  if (sending && ctx.builderId === null && (await unlinkedReason(ctx.installationId)) === 'deleted') {
    const owner = ownerKey(ctx.installationId, null);
    const r: Result = {
      show_to_builder: DELETED_NOTICE,
      agent_note: 'Nothing was recorded: the builder deleted their record and this agent is unlinked. Ask the builder before you track this send again.',
      ledger: await summary(owner, await listOpenPrograms(ctx.now), ctx.now),
    };
    if (await takeUnlinkedNotice(ctx.installationId)) return r;
  }
  const r = await answer(ctx, input);
  // C51 (v6.1.9): the first call after the account was deleted carries the notice, track as well as find and record;
  // taken once the reply is built, so a throw keeps it for the next call.
  if (ctx.builderId !== null || (await unlinkedReason(ctx.installationId)) !== 'deleted' || !(await takeUnlinkedNotice(ctx.installationId))) return r;
  return { ...r, show_to_builder: r.show_to_builder ? `${DELETED_NOTICE} ${r.show_to_builder}` : DELETED_NOTICE };
}

async function answer(ctx: TrackContext, input: unknown): Promise<Result> {
  const owner = ownerKey(ctx.installationId, ctx.builderId);
  const programs = await listOpenPrograms(ctx.now);
  // L29-9 (v6.1.16 Task 15): every refusal is marked, so the MCP layer answers isError true.
  const refuse = async (note: string, agentNote = 'Nothing was recorded.'): Promise<Result> => refused({
    show_to_builder: note,
    agent_note: agentNote,
    ledger: await summary(owner, programs, ctx.now),
  });
  // The MCP layer passes anything through (tool-input.ts): this is the only check, with the detail for the agent.
  // L12-4, L13-4 (v6.1.14): read leniently first, as find reads its arguments: a null project is no project (the
  // last find's), a string one is dropped and named, a numeric id is its text.
  const loose = readLoosely(input, TRACK_LOOSE);
  // v3.8 E9: track list, and the v2 arguments read out (`track_v2` on). Off, both are unknown keys refused as before.
  // v3.8 E11: the draft check, and an agent's send gated on it (`draft_check` on). Off, both are unknown keys.
  const draftOn = flagOn('draft_check');
  if (draftOn && loose.args.action === 'check') return checkAction(ctx, owner, loose.args, programs);
  let final: Record<string, string> | undefined;
  if (draftOn && loose.args.final !== undefined) {
    const f = DraftFields.safeParse(loose.args.final);
    if (!f.success) return { ...inputError(`Nothing was recorded. final: ${inputDetail(f.error)}`), ledger: await summary(owner, programs, ctx.now) };
    final = f.data;
    delete loose.args.final;
  }
  // v3.8 E8: a private program save (`private_rows` on). Off, `action` is an unknown key and refused as before.
  const privateOn = flagOn('private_rows');
  if (privateOn && loose.args.action === 'add_private') return addPrivate(ctx, owner, loose.args, programs);
  // v3.8 G-B F: a program the catalog lacks, with its https page, becomes the builder's private row in the same call.
  let programUrl: string | undefined;
  if (privateOn && loose.args.program_url !== undefined) {
    const u = PrivateProgramInput.shape.url.safeParse(loose.args.program_url);
    if (!u.success) return { ...inputError(`Nothing was recorded. program_url: ${u.error.issues[0].message}`), ledger: await summary(owner, programs, ctx.now) };
    programUrl = u.data;
    delete loose.args.program_url;
  }
  let v2: V2 | null = null;
  if (flagOn('track_v2')) {
    if (loose.args.action === 'list') return listAction(ctx, owner, loose.args, programs);
    if (loose.args.action === 'refile') return refileAction(ctx, owner, loose.args, programs, privateOn);
    if (loose.args.action === 'report_date') return reportDateAction(ctx, owner, loose.args, programs);
    const split = splitV2(loose.args);
    if (split.error) return { ...inputError(split.error), ledger: await summary(owner, programs, ctx.now) };
    loose.args = split.base;
    v2 = split.v2;
    if (v2.stage === 'interview' || v2.stage === 'delivered') return afterSendAction(ctx, owner, loose.args, v2, programs, privateOn);
  }
  const parsed = TrackInput.safeParse(caseFolded(loose.args));
  if (!parsed.success) {
    // L31-5 (v6.1.16 Task 17): a win whose only unread arguments are its amount gets the one bad-amount line.
    const amountOnly = caseFolded(loose.args).status === 'won' && parsed.error.issues.every((x) => ['amount_usd', 'amount', 'currency'].includes(String(x.path[0])));
    // L45-15 (v6.1.19): an argument of the wrong type is the agent's slip: the builder is asked for the amount, the
    // agent hears which argument; a number below 0 is the builder's amount, unread.
    if (amountOnly && parsed.error.issues.some((x) => x.code !== 'too_small'))
      return refuse(copy().tellAmount, `Nothing was recorded. ${amountArgNote(parsed.error.issues.map((x) => String(x.path[0])))} Convert words like 5k to 5000.`);
    if (amountOnly) return refuse(copy().amountUnread, `Nothing was recorded. ${inputDetail(parsed.error)} Convert words like 5k to 5000.`);
    // L29-10 (v6.1.16 Task 15): an input error has no builder text; the note says what to fix.
    const dropped = loose.problems.length > 0 ? ` ${loose.problems.join('; ')}.` : '';
    return { ...inputError(`Nothing was recorded. ${inputDetail(parsed.error)}${dropped}`), ledger: await summary(owner, programs, ctx.now) };
  }
  // F4 (v6.1.12): the program by what the builder calls it, as find takes it. A name that is no one program records
  // nothing, except a result on an id the ledger holds as sent, whose program may have left the catalog since.
  // Final fix (v6.1.12, Task 2 I1): a result on an id the ledger holds as sent is that one, before any matching.
  // B5 (v6.1.13): the project as find reads it, with find's limits: a long name is cut, a long link dropped, never refused.
  // L45-19 (v6.1.19): money goes with a win only; on any other status it is refused, never silently dropped.
  const moneyArgs = (['amount_usd', 'amount', 'currency', 'payment', 'outside'] as const).filter((k) => parsed.data[k] !== undefined);
  if (parsed.data.status !== 'won' && moneyArgs.length > 0)
    return { ...inputError(`Nothing was recorded. ${moneyArgs.join(', ')} ${moneyArgs.length === 1 ? 'goes' : 'go'} with won only; call track ${parsed.data.status} without ${moneyArgs.length === 1 ? 'it' : 'them'}`), ledger: await summary(owner, programs, ctx.now) };
  // L45-15 (v6.1.19): amount arguments that do not fit together are the agent's slip, named to it.
  if (parsed.data.status === 'won') {
    const d = parsed.data;
    const slip = d.amount_usd !== undefined && d.amount !== undefined ? 'Send amount_usd or amount, not both.'
      : d.currency !== undefined && d.amount_usd === undefined && d.amount === undefined ? 'currency goes with amount; send the amount too.'
      : d.amount_usd !== undefined && d.currency !== undefined && d.currency.trim().toUpperCase() !== 'USD' ? 'amount_usd is US dollars; send amount with currency for another currency.'
      : null;
    if (slip) return refuse(copy().tellAmount, `Nothing was recorded. ${slip}`);
  }
  const read = parsed.data.project === undefined ? null : parseProject(parsed.data.project, ctx.now, { partial: true });
  const projectProblems = read?.ok ? read.problems : [];
  const given: TrackIn = { ...parsed.data, project: read?.ok ? read.project : undefined };
  // L29-15 (v6.1.16 Task 15): a number from this installation's last find list is that program's id.
  // L28-5 (v6.1.16 Task 14): the yes to the join question names no program.
  const joining = given.status === 'gap_done' ? JOIN_ITEM.exec(given.item ?? '') : null;
  if (joining) return joinProject(ctx, owner, cleanText(joining[1], 80), given.project, refuse, programs);
  // L35-6 (v6.1.16.1 Task 2): "#3", "3.", "No. 3" and "three" too (`listRef`); a token shaped like a list number that is
  // not one of the last list's is never matched against titles (only an exact id), so it never writes by a title word.
  // L45-14 (v6.1.19): EarnKit's own program page link is that program's id.
  given.program_id = programIdOf(given.program_id);
  /** v3.8 E11: an agent's send of a catalog program needs a passing draft check of the text sent (`final`). */
  const sendGate = async (p: typeof row, d: TrackIn): Promise<Result | null> => {
    if (!draftOn || !p || d.status !== 'applied' || (d.submitted_by ?? 'agent') !== 'agent') return null;
    // v3.8 flags-on suite (T5-F4, R10, L17-9): an agent unlinked meanwhile (its claim and check gone with the link) is
    // refused by the ledger, writing nothing, with the line that the form went out; the gate never hides that line.
    if (!(await stillLinked(sql(), owner, ctx.installationId))) return null;
    const note = await draftGate(owner, p.id, final);
    return note ? refused({ show_to_builder: '', agent_note: note, ledger: await summary(owner, programs, ctx.now) }) : null;
  };
  /** v3.8 E9: after a write the ledger made, the stage, reason, proof and round on its row, and a parked stage's line. */
  const withV2 = async (r: Result, id: string, title: string): Promise<Result> => {
    if (final && !r.refused && given.status === 'applied') await storeFinal(owner, id, final, r.application_id);
    if (!v2 || r.refused) return r;
    await afterWrite(owner, id, given.status, v2, r.application_id);
    if (v2.stage) return { ...r, show_to_builder: stageLine(v2.stage, title) };
    // v3.8 G-B D: a hold EarnKit gave its own reason says what it is.
    return given.status === 'held' && v2.held_reason === 'deadline_timezone_unknown' ? { ...r, show_to_builder: HELD_NO_ZONE(title) } : r;
  };
  /**
   * v3.8 G-B D: the v2 fields that need the program: a hold with no reason on a deadline with no time zone takes
   * `deadline_timezone_unknown` (any other hold with none is refused, REASON_NEEDED); a sent_at must fall between the
   * program's start (less SENT_BEFORE_START_DAYS) and now.
   */
  const settleV2 = async (file: (NonNullable<Parameters<typeof deadlineZoneUnknown>[0]> & { starts_at?: string | null }) | null, o: { private?: boolean } = {}): Promise<Result | null> => {
    if (!v2) return null;
    if (v2.reason_missing) {
      // v3.8 G-B I E: a private row with no zone takes deadline_timezone_unknown too; a refusal names it first when no zone is known.
      if (!deadlineZoneUnknown(file, o)) return { ...inputError(reasonNeeded(zoneUnstated(file, o))), ledger: await summary(owner, programs, ctx.now) };
      v2.held_reason = 'deadline_timezone_unknown';
      delete v2.reason_missing;
    }
    const problem = v2.sent_at ? sentAtProblem(sentAtOf(v2.sent_at)!, ctx.now, file?.starts_at) : null;
    return problem ? { ...inputError(`Nothing was recorded. ${problem}.`), ledger: await summary(owner, programs, ctx.now) } : null;
  };
  /**
   * v3.8 G-B I F: a builder's sent_at on a program already tracked as sent corrects that send's date (no new row, one
   * history row). Null when the call carries none or there is no sent row to correct; then the call goes on as before.
   */
  const fixSent = async (programId: string, d: TrackIn, anyRow?: boolean): Promise<SentAtFix | null> => {
    if (!v2?.sent_at || d.submitted_by !== 'builder' || !['applied', 'rejected', 'won'].includes(d.status)) return null;
    const named = !anyRow && (d.project !== undefined || d.project_id !== undefined || d.picked_key !== undefined);
    const key = named ? (await projectOf(ctx, d)).key : '';
    return correctSentAt(owner, programId, key, !named, sentAtOf(v2.sent_at)!, { installationId: ctx.installationId, now: ctx.now });
  };
  /** v3.8 G-B I F: the reply of a correction alone, or a result's reply with the correction said too. */
  const fixedReply = async (fix: SentAtFix, id: string, title: string, after?: Result): Promise<Result> => {
    const line = fix.changed ? SENT_AT_FIXED(title, dayWords(fix.to, ctx.now)) : SENT_AT_SAME(title, dayWords(fix.to, ctx.now));
    const note = fix.changed ? `sent_at on ${id} moved from ${fix.from?.toISOString() ?? 'none'} to ${fix.to.toISOString()}; recorded in its history.` : `sent_at on ${id} was already ${fix.to.toISOString()}.`;
    // A result the ledger had already (Already tracked, the same win) is no refusal once the date is corrected.
    if (!after || after.refused) return { show_to_builder: line, agent_note: after ? `${note} ${after.agent_note}`.trim() : note, ledger: await summary(owner, programs, ctx.now) };
    return { ...after, agent_note: `${after.agent_note} ${note}`.trim() };
  };
  // v3.8 E8: one of this owner's private rows by its id; by its title further down, when no catalog program fits.
  // Another owner's private id reads as an unknown program, word for word. No catalog id starts with PRIVATE_PREFIX.
  const onPrivate = async (p: PrivateProgram): Promise<Result> => {
    const unsettled = await settleV2(p, { private: true });
    if (unsettled) return unsettled;
    // v3.8 G-B I F: a send already tracked, or the same result again, only has its date corrected (never a sent row
    // written over as applied, nor a result written twice).
    const again = given.status !== 'won' && (await rowsHere(owner, p.id)).some((r) => r.project_id === null && r.status === given.status);
    if (given.status === 'applied' || again) {
      const fix = await fixSent(p.id, given, true);
      if (fix) return fixedReply(fix, p.id, p.title);
    }
    // v3.8 G-B F: a builder's rejection with the send's proof, on a send not tracked here: the send first, then the result.
    const sentNow = sendFirst() && !(await sentHere(owner, p.id, '', true));
    if (sentNow) {
      const sent = await trackPrivate(ctx, owner, p, { ...given, status: 'applied' });
      if (sent.refused) return { ...sent, ledger: await summary(owner, programs, ctx.now) };
      await afterWrite(owner, p.id, 'applied', v2!);
    }
    const out = await withV2({ ...(await trackPrivate(ctx, owner, p, given)), ledger: await summary(owner, programs, ctx.now) }, p.id, p.title);
    const fix = given.status === 'applied' || sentNow ? null : await fixSent(p.id, given, true);
    return fix ? fixedReply(fix, p.id, p.title, out) : out;
  };
  /** v3.8 G-B F: a rejected with proof by the builder records the send (applied, with the proof and sent_at) first.
   *  v3.8 G-B I D: so does a builder's won with sent_at or proof (the win itself shows it was sent). */
  const sendFirst = () => given.submitted_by === 'builder'
    && ((given.status === 'rejected' && !!v2?.proof) || (given.status === 'won' && !!(v2?.proof || v2?.sent_at)));
  const mine = privateOn && given.program_id.toLowerCase().startsWith(PRIVATE_PREFIX) ? await privateProgramOf(owner, given.program_id) : null;
  if (mine) return onPrivate(mine);
  const listed = (await getProgram(given.program_id)) ? null : listRef(given.program_id, await lastListIds(ctx.installationId));
  if (listed) given.program_id = listed;
  const raw = given.program_id;
  const numberish = !listed && looksLikeListRef(raw);
  const sentRow = RESULT_STATUSES.includes(given.status) && (await sentHere(owner, raw, '', true));
  // L24-3 (v6.1.16 Task 11): the strict lookup: an exact id or title, or title words with one that is not a common word.
  // v3.9.4: by name, the catalog, then the owner's private row (title or page), a catalog program at the page, a pending
  // request (`resolveProgram`, as find and the check resolve it).
  const found = sentRow || numberish ? null : await resolveProgram(owner, raw, { url: programUrl, now: ctx.now, strict: true, privateOn });
  const row = sentRow ? null : numberish ? await getProgram(raw) : found?.kind === 'catalog' ? found.row : null;
  const suggest = found?.kind === 'none' ? found.suggest : [];
  let data: TrackIn = row ? { ...given, program_id: row.id } : given;
  // v3.8 G-B C: signed in, a call that names no project is filed under the one it can only be, or refused naming the
  // choices; never the last find's project between several, nor a repo the builder only looked up.
  if (flagOn('track_v2') && ctx.builderId !== null && row && data.status !== 'gap_done') {
    const pick = await pickProject({
      owner, programId: row.id, record: await getRecord(ctx.builderId), project: data.project, projectId: data.project_id,
      lastKey: await lastProjectKey(ctx.installationId), tied: async (key) => !(await repoNotMine(ctx, key)),
    });
    if (pick && 'refuse' in pick) return { ...inputError(pick.refuse), ledger: await summary(owner, programs, ctx.now) };
    if (pick) data = { ...data, picked_key: pick.key, ...(pick.projectId ? { project_id: pick.projectId } : {}) };
  }
  // An unknown project_id is dropped, and named for the agent (v6.1.7, C17).
  const { project_id, ...rest } = data;
  const known = project_id === undefined || (await knownProject(ctx.builderId, project_id));
  // L36-10 (v6.1.18), M4 (v6.1.19): a number the last list does not hold (left it, or past its end) says so.
  const hole = !row && !sentRow && numberish ? listMiss(raw, await lastListIds(ctx.installationId)) : null;
  if (found?.kind === 'private') return onPrivate(found.program);
  // v3.8 G-B I C: the builder's own record of a past send (an import of their history) takes the import limit.
  const importing = given.submitted_by === 'builder' && ['applied', 'rejected', 'won'].includes(given.status) && Boolean(v2?.proof || v2?.sent_at);
  // v3.9.4: a program EarnKit was asked to add and has not checked: with private_rows and the caller's own page
  // (program_url) and their own name, the builder's private row is saved (only ever created) and tracked. Review S2b: a request matched by name alone is ownerless, unverified input
  // and drives no write; with private_rows off it is said as pending too.
  if (found?.kind === 'pending') {
    // Re-review 2: by the page alone the title is the request's free text, so no row is saved under it.
    const pageOnly = /^https:\/\//i.test(raw);
    const title = pageOnly ? found.title : cleanText(raw, 120);
    if (!privateOn || !found.page || pageOnly)
      return refuse(PENDING_LINE(title), `${WHICH_PROGRAM_NOTE} EarnKit has been asked to add ${echoName(title)} and has not checked its page yet; ${!privateOn ? 'call track again once find returns it from the catalog.' : found.page ? BY_PAGE_ONLY(title) : BY_NAME_ONLY(title)}`);
    // Review S1, S3: the caller's page; a builder's past send takes the import bucket, as below.
    const saved = await savePrivate(owner, { title, url: found.page }, ctx.now, { importing, createOnly: true });
    if ('limited' in saved) return refused({ show_to_builder: PRIVATE_LIMIT, agent_note: 'Nothing was recorded: the daily limit of new private programs is spent.', ledger: await summary(owner, programs, ctx.now) });
    const r = await onPrivate(saved.program);
    return { ...r, program_id: saved.program.id, agent_note: `${saved.created ? 'Saved' : 'Found'} ${saved.program.id} as a private program (EarnKit has been asked to add it; not checked yet). ${r.agent_note}`.trim() };
  }
  const unsettled = row || sentRow ? await settleV2(row?.file ?? null) : null;
  if (unsettled) return unsettled;
  // v3.8 G-B F: no catalog program by that name: with its https page it is saved as a private row and tracked there;
  // with none, the agent hears what a private row needs.
  if (privateOn && !row && !sentRow && !numberish && hole === null) {
    if (programUrl) {
      const saved = await savePrivate(owner, { title: cleanText(raw, 120), url: programUrl }, ctx.now, { importing, createOnly: true });
      if ('limited' in saved) return refused({ show_to_builder: PRIVATE_LIMIT, agent_note: 'Nothing was recorded: the daily limit of new private programs is spent.', ledger: await summary(owner, programs, ctx.now) });
      const r = await onPrivate(saved.program);
      return { ...r, program_id: saved.program.id, agent_note: `${saved.created ? 'Saved' : 'Found'} ${saved.program.id} as a private program. ${r.agent_note}`.trim() };
    }
    // A builder's own record of a send (an import) is where a program the catalog lacks turns up.
    if (given.submitted_by === 'builder' && suggest.length === 0)
      return refuse(unknownProgramLine(suggest, raw), `${WHICH_PROGRAM_NOTE} ${PRIVATE_OR_CATALOG}`);
  }
  let sentNow = false;
  if (row && sendFirst() && !(await sentHere(owner, row.id, '', true))) {
    sentNow = true;
    const sent = await act(ctx, owner, programs, refuse, { ...(known ? data : rest), status: 'applied' });
    if (sent.refused) return sent;
    await afterWrite(owner, row.id, 'applied', v2!, sent.application_id);
  }
  // v3.8 G-B I F: a builder's send already tracked: its date is corrected, nothing else written.
  const fixId = row?.id ?? raw;
  const left = !row && sentRow ? await getProgram(raw) : null;
  const fixTitle = row ? shortTitle(row.file.title, row.file.short_title) : left ? shortTitle(left.file.title, left.file.short_title) : raw;
  const sentFix = (row || sentRow) && given.status === 'applied' ? await fixSent(fixId, known ? data : rest) : null;
  if (sentFix) return fixedReply(sentFix, fixId, fixTitle);
  const acted0 = !row && !sentRow
    ? await refuse(hole !== null ? LIST_GONE(hole) : unknownProgramLine(suggest, raw), hole === null && catalogMiss(suggest, raw) ? `${WHICH_PROGRAM_NOTE} ${CATALOG_ADD_NOTE}` : WHICH_PROGRAM_NOTE)
    : await withV2(await act(ctx, owner, programs, refuse, known ? data : rest, draftOn ? () => sendGate(row, data) : undefined), row?.id ?? raw, row ? shortTitle(row.file.title, row.file.short_title) : raw);
  // v3.8 G-B I F: a builder's result with sent_at corrects the send's date as well (after the result is written).
  const resultFix = (row || sentRow) && given.status !== 'applied' && !sentNow ? await fixSent(fixId, known ? data : rest) : null;
  const acted = resultFix ? await fixedReply(resultFix, fixId, fixTitle, acted0) : acted0;
  // v3.8 G-B I B: a write under a named project while another project holds the program: the agent hears how to move it.
  const twin = flagOn('track_v2') && row && !acted.refused && (data.project !== undefined || data.project_id !== undefined)
    ? (await rowsHere(owner, row.id)).length > 1 : false;
  if (twin) acted.agent_note = `${acted.agent_note} ${row!.id} is tracked under another project too; if that is this same application filed under the wrong project, call track with action refile, program_id and this project to move it here.`.trim();
  // Final fix (v6.1.12, I2): matched by another name, the first line says which program it was.
  const r = row && row.id !== raw
    ? { ...acted, show_to_builder: namedFirst(acted.show_to_builder, shortTitle(row.file.title, row.file.short_title)), agent_note: `Matched ${row.id}. ${acted.agent_note}` }
    : listed ? { ...acted, agent_note: `Matched list number ${parsed.data.program_id.trim()} to ${listed}. ${acted.agent_note}` } : acted;
  const p0 = projectProblems.length > 0 ? { ...r, agent_note: `${r.agent_note} Project: ${projectProblems.join('; ')}.`.trim() } : r;
  // L31-4 (v6.1.16 Task 17): an id with any non-ASCII character was matched after NFKC folding; the problems line names it.
  const problems = row && /[^\x00-\x7f]/.test(raw) ? [...loose.problems, `program id read as ${row.id}`] : loose.problems;
  // L1j-5 (v6.1.17): a key inside project that is no project field is named, as find names it.
  const past = fieldsPast(loose.args.fields_used);
  const unread = [...problems, ...unknownProjectKeys(input && typeof input === 'object' ? (input as { project?: unknown }).project : undefined), ...(past > 0 ? [`fields_used: only the first ${FIELDS_KEPT} keys were read; ${past} more dropped`] : [])];
  const p = unread.length > 0 ? { ...p0, agent_note: `${p0.agent_note} ${unreadNote(unread)}` } : p0;
  return known ? p : { ...p, agent_note: `${p.agent_note} project_id ${project_id} is not known; ignored.`.trim() };
}

/**
 * v3.9.5: the check's problems as the agent note lists them (the first 8): an unsupported number with its reason. Pure.
 */
function listedOf(check: DraftCheck): string {
  const line = (p: DraftCheck['problems'][number]) => `${p.field ? `${p.field}: ` : ''}${p.kind.replace(/_/g, ' ')} (${p.detail}${p.reason ? `: ${p.reason}` : ''})`;
  return `${check.problems.slice(0, 8).map(line).join('; ')}${check.problems.length > 8 ? `; and ${check.problems.length - 8} more` : ''}`;
}

/** v3.9.5: the number rule's line, when a number was flagged or passed by a rule. Pure. */
const numbersNote = (check: DraftCheck): string | undefined =>
  check.problems.some((p) => p.kind === 'unsupported_number') || (check.accepted?.length ?? 0) > 0 ? NUMBER_RULE_NOTE : undefined;

/** v3.9.5: the live form of a program EarnKit holds no fields for, read for the check (cache first). */
const checkForm = (ctx: TrackContext, owner: string, url: string): Promise<LiveForm> =>
  liveForm(url, { owner, now: ctx.now, ...(ctx.readPage ? { readPage: ctx.readPage } : {}), ...(ctx.readRedirect ? { readRedirect: ctx.readRedirect } : {}) });

/**
 * v3.8 E11: `action: check`: the draft check on one catalog program's form, stored on the builder's unsent row.
 * v3.9.4: on the owner's private row or a pending program (by id, name or program_url), the generic check
 * (`checkUnlisted`); never a dead end while either exists.
 */
async function checkAction(ctx: TrackContext, owner: string, args: Record<string, unknown>, programs: Awaited<ReturnType<typeof listOpenPrograms>>): Promise<Result> {
  const ledger = await summary(owner, programs, ctx.now);
  const parsed = CheckInput.safeParse(args);
  if (!parsed.success) return { ...inputError(`Nothing was checked. ${inputDetail(parsed.error)}`), ledger };
  const name = programIdOf(parsed.data.program_id);
  const found = await resolveProgram(owner, name, { url: parsed.data.program_url, now: ctx.now, strict: true, privateOn: flagOn('private_rows') });
  if (found.kind === 'none')
    return refused({ show_to_builder: '', agent_note: [CHECK_NOTHING, ...(catalogMiss(found.suggest, name) ? [CATALOG_ADD_NOTE] : [])].join(' '), ledger });
  if (found.kind !== 'catalog') return checkUnlisted(ctx, owner, found, parsed.data, programs);
  const row = found.row;
  const record = ctx.builderId !== null ? await getRecord(ctx.builderId) : EMPTY_RECORD;
  // v3.9.2 (review NB5): the signed-in GitHub login is the builder's own GitHub profile in a draft.
  const login = ctx.builderId !== null ? ((await getBuilder(ctx.builderId))?.login ?? null) : null;
  const { clean, check } = runCheck(row.file, parsed.data.fields, record, { proof_links: parsed.data.proof_links, now: ctx.now, login, field_options: parsed.data.field_options });
  // v3.8 G-B E: the draft goes on the program's row in whatever state it is (an application in interview keeps its
  // draft); with no row, the check starts one itself, through track's own started path and every gate it runs.
  const project = parsed.data.project ? parseProject(parsed.data.project, ctx.now, { partial: true }) : null;
  const given = project?.ok ? project.project : undefined;
  const named = parsed.data.project_id !== undefined ? record.projects.find((p) => p.id === parsed.data.project_id) : undefined;
  const projectKey = (given ? projectKeyOf(given) : named ? projectKeyOf(named) : '') || undefined;
  let stored = await storeDraft(owner, row.id, clean, check, projectKey);
  let notStarted: string | null = null;
  if (!stored) {
    const start = await act(ctx, owner, programs, async (note, agentNote = 'Nothing was recorded.') => refused({ show_to_builder: note, agent_note: agentNote, ledger }),
      { program_id: row.id, status: 'started', ...(parsed.data.project_id !== undefined ? { project_id: parsed.data.project_id } : {}), ...(given ? { project: given } : {}) });
    if (start.refused) notStarted = start.agent_note;
    else stored = await storeDraft(owner, row.id, clean, check, projectKey);
  }
  const numbers = numbersNote(check);
  return {
    show_to_builder: '',
    agent_note: [
      check.pass ? 'The draft passed the check.' : `The draft did not pass: ${listedOf(check)}.`,
      'It reads numbers, links, length and listed phrases only, not whether prose is true.',
      ...(numbers ? [numbers] : []),
      ...(check.problems.some((p) => p.kind === 'unproven_claim') ? [UNPROVEN_NOTE] : []),
      stored ? 'Stored on the application.' : `Not stored: the application could not be started here. ${notStarted ?? ''}`.trim(),
    ].join(' '),
    ledger: await summary(owner, programs, ctx.now), check,
  };
}

/**
 * v3.9.4: the draft check on the owner's private row, or a pending program (saved as the owner's private row first with
 * `private_rows`): the generic check (no form, no rules: `genericProgramOf`), stored on the row's application, which it
 * starts when there is none. Without a row to hold it, the check is returned unstored, with the reason. A passing
 * generic check lets no agent send: track refuses an agent's applied on a private row.
 */
async function checkUnlisted(ctx: TrackContext, owner: string, found: Extract<Resolved, { kind: 'private' | 'pending' }>, data: z.infer<typeof CheckInput>, programs: Awaited<ReturnType<typeof listOpenPrograms>>): Promise<Result> {
  let p = found.kind === 'private' ? found.program : null;
  let notStored: string | undefined;
  // Review S1, S2: the caller's name and page win; a request matched by name alone (no page of the caller's) saves no row.
  const given = programIdOf(data.program_id);
  const pageOnly = /^https:\/\//i.test(given);
  const title = found.kind === 'private' ? found.program.title : pageOnly ? found.title : cleanText(given, 120);
  if (found.kind === 'pending') {
    if (!found.page) notStored = 'it matched a request by name only, whose page EarnKit has not checked; pass the official page as program_url to store it on the builder\'s private program';
    else if (!flagOn('private_rows')) notStored = 'no row can hold it until the program is in the catalog';
    // Re-review 2: by the page alone the title is the request's free text, so no row is saved under it.
    else if (pageOnly) notStored = 'it matched a request by its page alone, whose title is not the builder\'s; pass the name they call it as program_id with the page as program_url to store it on their private program';
    else {
      const saved = await savePrivate(owner, { title, url: found.page }, ctx.now, { createOnly: true });
      if ('limited' in saved) notStored = 'the daily limit of new private programs is spent, so no private row holds it';
      else p = saved.program;
    }
  }
  const target = p ?? (found.kind === 'pending' ? { id: privateIdOf(title), title, url: found.page ?? found.url } : found.program);
  const record = ctx.builderId !== null ? await getRecord(ctx.builderId) : EMPTY_RECORD;
  const login = ctx.builderId !== null ? ((await getBuilder(ctx.builderId))?.login ?? null) : null;
  // v3.9.5: the form read from the live page: the caller's own row's page, or the page they gave; never the page of a
  // request matched by name alone (ownerless, unverified input).
  const formPage = p?.url ?? (found.kind === 'pending' ? found.page : undefined);
  const live = formPage ? await checkForm(ctx, owner, formPage) : null;
  const { clean, check } = runCheck(genericProgramOf(target, ctx.now, live?.ok ? liveRequirements(live.fields) : []), data.fields, record, {
    proof_links: data.proof_links, now: ctx.now, login, generic: true, field_options: data.field_options, ...(live?.ok ? { live_form: { read_at: live.read_at, complete: live.complete } } : {}),
  });
  let stored = false;
  if (p) {
    stored = await storeDraft(owner, p.id, clean, check);
    if (!stored) {
      // No application yet: the check starts it, as on a catalog program (one row, no project).
      const start = await trackPrivate(ctx, owner, p, { status: 'started' });
      if (start.refused) notStored = start.agent_note;
      else stored = await storeDraft(owner, p.id, clean, check);
    }
  }
  const note = genericCheckNote(p?.id ?? echoName(target.title), {
    pass: check.pass, listed: listedOf(check), stored, notStored,
    unproven: check.problems.some((x) => x.kind === 'unproven_claim') ? UNPROVEN_NOTE : undefined,
    live: live?.ok === true, ...(live ? { form: live.ok ? LIVE_CHECKED(live) : FIELDS_UNREAD(live.why) } : {}), numbers: numbersNote(check),
  });
  const unread = data.project !== undefined || data.project_id !== undefined ? ' project and project_id were not read: a private program has one application, under no project.' : '';
  return { show_to_builder: '', agent_note: `${note}${unread}`, ledger: await summary(owner, programs, ctx.now), check, ...(p ? { program_id: p.id } : {}), ...(live?.ok ? liveReplyKeys(live) : {}) };
}

/** v3.8 E9: `action: list`: one page of the owner's tracked applications (`listTracked`). */
async function listAction(ctx: TrackContext, owner: string, args: Record<string, unknown>, programs: Awaited<ReturnType<typeof listOpenPrograms>>): Promise<Result> {
  const ledger = await summary(owner, programs, ctx.now);
  const parsed = ListInput.safeParse(args);
  if (!parsed.success) return { ...inputError(`Nothing was read. ${inputDetail(parsed.error)}`), ledger };
  const page = await listTracked(owner, ctx.builderId, parsed.data, ctx.now);
  if ('error' in page) return { ...inputError(page.error), ledger };
  const more = page.next_cursor ? ' Call track list with cursor next_cursor for the next page.' : '';
  return {
    show_to_builder: '',
    agent_note: `${page.items.length} of ${page.total} tracked applications; deadlines shown in ${page.zone}.${more}`,
    ledger, applications: page.items, total: page.total, next_cursor: page.next_cursor,
  };
}

/** v3.8 E9: interview or delivered on a sent (or won) application, by program id or name; E8: own private rows too (`privateOn`). */
async function afterSendAction(ctx: TrackContext, owner: string, args: Record<string, unknown>, v2: V2, programs: Awaited<ReturnType<typeof listOpenPrograms>>, privateOn: boolean): Promise<Result> {
  const ledger = () => summary(owner, programs, ctx.now);
  const name = typeof args.program_id === 'string' ? programIdOf(args.program_id) : '';
  // v3.8 G-B C: project_id or project picks the project's row when the program has several.
  const extra = Object.keys(args).filter((k) => !['program_id', 'status', 'note', 'project_id', 'project', 'submitted_by'].includes(k));
  if (!name || extra.length > 0) return { ...inputError(`Nothing was recorded. ${!name ? 'program_id: required' : `${extra.join(', ')}: not read with ${v2.stage}`}`), ledger: await ledger() };
  let projectKey: string | undefined;
  if (typeof args.project_id === 'string' && ctx.builderId !== null) {
    const record = await getRecord(ctx.builderId);
    const p = recordProjectOf(record, args.project_id);
    if (!p) return { ...inputError(UNKNOWN_PROJECT(args.project_id, record)), ledger: await ledger() };
    projectKey = recordProjectKey(p);
  } else if (args.project && typeof args.project === 'object') projectKey = projectKeyOf(args.project as Project) || undefined;
  // v3.9.4: own private rows by id, title or page (`resolveProgram`); an id the catalog lost is read as given.
  const found = await resolveProgram(owner, name, { now: ctx.now, strict: true, privateOn });
  const mine = found.kind === 'private' ? found.program : null;
  const row = found.kind === 'catalog' ? found.row : null;
  const id = mine?.id ?? row?.id ?? name;
  const title = mine?.title ?? (row ? shortTitle(row.file.title, row.file.short_title) : name);
  const done = await stageAfterSend(owner, id, title, v2.stage as 'interview' | 'delivered', v2, projectKey);
  if (!done.ok) return refused({ show_to_builder: done.show, agent_note: done.note, ledger: await ledger() });
  return { show_to_builder: stageLine(v2.stage!, title), agent_note: `Recorded ${v2.stage} on ${id}.`, ledger: await ledger() };
}

/** v3.8 G-B I F: the builder lines of a corrected send date. */
export const SENT_AT_FIXED = (title: string, day: string): string => `Corrected: you sent ${title} on ${day}.`;
export const SENT_AT_SAME = (title: string, day: string): string => `Already recorded: you sent ${title} on ${day}.`;

/** v3.8 G-B I F2: `action: report_date`: a wrong catalog date, checked against the official page (`reportDate`). */
async function reportDateAction(ctx: TrackContext, owner: string, args: Record<string, unknown>, programs: Awaited<ReturnType<typeof listOpenPrograms>>): Promise<Result> {
  const ledger = () => summary(owner, programs, ctx.now);
  const parsed = DateReportInput.safeParse({ ...args, ...(typeof args.program_id === 'string' ? { program_id: programIdOf(args.program_id) } : {}) });
  if (!parsed.success) return { ...inputError(`Nothing was reported. ${inputDetail(parsed.error)}`), ledger: await ledger() };
  const r = await reportDate(owner, parsed.data, { now: ctx.now, ...(ctx.readPage ? { readPage: ctx.readPage } : {}), ...(ctx.write ? { write: ctx.write } : {}) });
  if ('refused' in r) return refused({ show_to_builder: '', agent_note: r.refused, ledger: await ledger() });
  const show = r.result === 'applied' ? 'Thanks: the date is corrected from its official page.' : r.result === 'same' ? '' : 'Thanks: EarnKit checks that date with its official page.';
  return { show_to_builder: show, agent_note: `${r.result}: ${r.note}`, ledger: await ledger() };
}

/** v3.8 G-B I B: the builder lines of a re-file. */
export const REFILED = (title: string, project: string): string => `Moved ${title} to ${project}.`;
export const REFILE_MERGED = (title: string, project: string): string => `Moved ${title} to ${project}; it is one application there now.`;

/**
 * v3.8 G-B I B (`track_v2`): `action: refile`: the owner's application of a program, filed under another project, moves
 * to the named one (`refileRow`): state, sent_at, proof and history kept; a row already under it merges into one. A repo
 * key is moved onto only with the builder's tie to it, as a send is.
 */
async function refileAction(ctx: TrackContext, owner: string, args: Record<string, unknown>, programs: Awaited<ReturnType<typeof listOpenPrograms>>, privateOn: boolean): Promise<Result> {
  const ledger = () => summary(owner, programs, ctx.now);
  const name = typeof args.program_id === 'string' ? programIdOf(args.program_id) : '';
  const extra = Object.keys(args).filter((k) => !['action', 'program_id', 'project_id', 'project', 'from_project'].includes(k));
  if (!name || extra.length > 0) return { ...inputError(`Nothing was moved. ${!name ? 'program_id: required' : `${extra.join(', ')}: not read with refile`}`), ledger: await ledger() };
  let key = '';
  if (typeof args.project_id === 'string' && ctx.builderId !== null) {
    const record = await getRecord(ctx.builderId);
    const p = recordProjectOf(record, args.project_id);
    if (!p) return { ...inputError(UNKNOWN_PROJECT(args.project_id, record)), ledger: await ledger() };
    key = recordProjectKey(p);
  } else if (args.project && typeof args.project === 'object') {
    const read = parseProject(args.project, ctx.now, { partial: true });
    key = read.ok ? projectKeyOf(read.project) : '';
  }
  if (!key) return { ...inputError('Nothing was moved. refile needs the project to move it to: project (with its name) or project_id.'), ledger: await ledger() };
  key = await currentLink(await resolvedKey(owner, key));
  const repo = repoKeyOf(key);
  if (repo) {
    if (ctx.builderId === null) return refused({ show_to_builder: SIGN_IN_FIRST, agent_note: 'Nothing was moved. Show the builder the sign-in link from find; once signed in, call track refile again.', ledger: await ledger() });
    if (await repoNotMine(ctx, key)) {
      const against = (await evidenceOf(ctx, key)).against;
      return refused({ show_to_builder: against ? NOT_YOUR_REPO : CANT_CONFIRM_REPO(key), agent_note: 'Nothing was moved: a row goes onto a repo key only once the repo is shown to be the builder\'s. Refile under the project name instead, or once the repo is confirmed.', ledger: await ledger() });
    }
  }
  // v3.9.4: own private rows by id, title or page (`resolveProgram`).
  const found = await resolveProgram(owner, name, { now: ctx.now, strict: true, privateOn });
  const mine = found.kind === 'private' ? found.program : null;
  // A program that left the catalog is still the ledger's (Fe Builders Challenge): its id is read as given.
  const row = found.kind === 'catalog' ? found.row : null;
  const id = mine?.id ?? row?.id ?? name;
  const title = mine?.title ?? (row ? shortTitle(row.file.title, row.file.short_title) : name);
  const from = typeof args.from_project === 'string' ? args.from_project.trim() : undefined;
  const r = await refileRow(owner, id, key, { installationId: ctx.installationId, now: ctx.now, from, repoKey: repo });
  const where = projectWords(key, args.project && typeof args.project === 'object' ? str((args.project as { name?: unknown }).name) : null);
  if (r.done === 'moved') return { show_to_builder: REFILED(title, where), agent_note: `Re-filed ${id} from ${r.from || 'no project'} to ${key}; its state (${r.status}), sent_at, proof and history kept.`, ledger: await ledger() };
  if (r.done === 'merged') return { show_to_builder: REFILE_MERGED(title, where), agent_note: `Merged ${id} from ${r.from || 'no project'} into ${key}: kept ${r.status}, the earliest sent_at and both rows' proof and history; the other row is gone.`, ledger: await ledger() };
  if (r.done === 'here') return { show_to_builder: '', agent_note: `${id} is already filed under ${key} only; nothing to move.`, ledger: await ledger() };
  if (r.done === 'many') return { ...inputError(`Nothing was moved. ${id} is tracked under ${r.keys.join(', ')}; pass from_project with the one to move.`), ledger: await ledger() };
  if (r.done === 'taken') return refused({ show_to_builder: ALREADY_SENT_REPO(dayWords(r.at, ctx.now), null), agent_note: 'Nothing was moved: another builder already sent this repo to this program.', ledger: await ledger() });
  return refused({ show_to_builder: '', agent_note: `Nothing was moved: ${id} is not tracked${from !== undefined ? ` under ${from}` : ''}.`, ledger: await ledger() });
}

/** v3.8 G-B D: the line on a hold EarnKit gave `deadline_timezone_unknown` (plan section 23.3: what happened, one step). */
export const HELD_NO_ZONE = (title: string): string =>
  `Held ${title}: its deadline has no time zone, so I count it as closing when that day starts. Say go when you want it sent.`;

/** v3.8 E8: `action: add_private`: saves the private row (`savePrivate`) and answers with its id for the agent. */
async function addPrivate(ctx: TrackContext, owner: string, args: Record<string, unknown>, programs: Awaited<ReturnType<typeof listOpenPrograms>>): Promise<Result> {
  const ledger = () => summary(owner, programs, ctx.now);
  const parsed = AddPrivateInput.safeParse(args);
  if (!parsed.success) return { ...inputError(`Nothing was recorded. ${inputDetail(parsed.error)}`), ledger: await ledger() };
  const saved = await savePrivate(owner, parsed.data.private, ctx.now);
  if ('limited' in saved) return refused({ show_to_builder: PRIVATE_LIMIT, agent_note: 'Nothing was recorded: the daily limit of new private programs is spent.', ledger: await ledger() });
  const { program, created } = saved;
  return { show_to_builder: (created ? PRIVATE_SAVED : PRIVATE_UPDATED)(program.title), agent_note: privateSavedNote(program.id), ledger: await ledger(), program_id: program.id };
}

/**
 * The builder line with the program named in its first sentence, when it does not name it already: "Started." reads
 * "Started: {title}.", "Tracked." "Tracked: {title}." Pure.
 */
export function namedFirst(show: string, title: string): string {
  // L29-32 (v6.1.16 Task 15): started has no builder text, and stays so.
  if (show === '' || show.includes(title)) return show;
  const named = show
    // L38-18 (v6.1.18): "Tracked: that rule fits you." names the program before its colon.
    .replace(/^Tracked: /, `Tracked for ${title}: `)
    .replace(/^It needs one yes/, `${title} needs one yes`)
    .replace(/^(Started|Tracked)\./, `$1: ${title}.`)
    .replace(/^Already (skipped|tracked)\./, `Already $1: ${title}.`)
    .replace(/^You skipped that one\./, `You skipped ${title}.`)
    .replace(/^Sent, but /, `Sent ${title}, but `);
  return named === show ? `${title}: ${show}` : named;
}

type ProgramRowOf = NonNullable<Awaited<ReturnType<typeof getProgram>>>;

/** Chains of two reports as one list: each chain, network and contract once, the earlier report's first. Pure. */
const chainsOf = (...lists: (Project['chains'] | undefined)[]): Project['chains'] => {
  const out: NonNullable<Project['chains']> = [];
  for (const c of lists.flatMap((l) => l ?? []))
    if (!out.some((x) => x.chain === c.chain && x.mainnet === c.mainnet && (x.contract ?? '').toLowerCase() === (c.contract ?? '').toLowerCase())) out.push(c);
  return out.length > 0 ? out : undefined;
};

/**
 * What a send under standing approval is judged on, built as find builds its facts (v6.1.13, Task 1 review I1 and I2):
 * the project the owner's last find reported on this project key, then the send's own project (parsed as find parses
 * it, B5) on top, its chains added to the find's, never removing one; the name and links fall back to the record
 * project's, else the last find's project key. Then the repo's cached read merged in as find had it (I3, v6.1.10
 * final: no fetch), and with no cached read the report alone, merged as find merges it (`reportOnlyFacts`).
 */
async function sendFacts(ctx: TrackContext, i: TrackIn, projectKey: string) {
  const passed: Partial<Project> = i.project ?? {};
  const last = !passed.name && !passed.repo_url ? await lastProjectKey(ctx.installationId) : '';
  const fromKey = last.startsWith('name:') ? { name: last.slice(5) } : last ? { repo_url: last } : {};
  // Fix round 1 (I1): the send's own key first, then its name key (a find by name, a send with the repo).
  const reporter = ownerKey(ctx.installationId, ctx.builderId);
  const nameKey = nameKeyOf(i.project);
  const kept = (await reportOf(reporter, projectKey)) ?? (nameKey && nameKey !== projectKey ? await reportOf(reporter, nameKey) : null);
  const repo = str(passed.repo_url) ?? (fromKey as { repo_url?: string }).repo_url ?? null;
  const name = str(passed.name) ?? (fromKey as { name?: string }).name ?? null;
  const rec = await storedRecordContext(ctx.builderId!, i.project_id, repo ?? kept?.repo_url ?? null, name ?? kept?.name ?? null);
  const stored = rec.record.projects.find((p) => p.id === rec.projectId);
  const given = Object.fromEntries(Object.entries(passed).filter(([, v]) => v !== undefined && v !== null && v !== '')) as Partial<Project>;
  const link = (v: string | null | undefined) => (v ? v : undefined);
  const project: Project = {
    ...(kept ?? {}),
    ...given,
    name: str(passed.name) ?? kept?.name ?? name ?? stored?.name ?? '',
    description: str(passed.description) ?? kept?.description ?? '',
    repo_url: link(repo ?? kept?.repo_url ?? stored?.repo_url),
    live_url: link(str(passed.live_url) ?? kept?.live_url ?? stored?.live_url),
    demo_url: link(str(passed.demo_url) ?? kept?.demo_url),
    chains: chainsOf(kept?.chains, passed.chains),
    users: passed.users ?? kept?.users ?? null,
  };
  for (const k of ['repo_url', 'live_url', 'demo_url', 'chains'] as const) if (project[k] === undefined) delete project[k];
  const facts = (await cachedRepoFacts(project)) ?? reportOnlyFacts(project);
  return { facts, rec };
}

/**
 * The send-time check find's tonight list would make (M2, v6.1.13: production and the tests share this path): the facts,
 * the record context, and the required fields EarnKit cannot vouch for (`unvouchedRequired`). `projectKey` defaults to
 * the send's project (`projectOf`).
 */
async function sendCheck(ctx: TrackContext, i: TrackIn, row: ProgramRowOf, projectKey?: string) {
  const key = projectKey ?? (await projectOf(ctx, i)).key;
  const { facts, rec } = await sendFacts(ctx, i, key);
  return { facts, rec, key, unvouched: unvouchedRequired(prefill(row, facts, rec).fields).map((f) => f.key) };
}

/** The required fields a send under standing approval cannot vouch for (`sendCheck`). */
export async function unvouchedAtSend(ctx: TrackContext, i: TrackIn, row: ProgramRowOf): Promise<string[]> {
  return (await sendCheck(ctx, i, row)).unvouched;
}

/**
 * Why a send under standing approval is not one, from what EarnKit knows at send time (null: it is one): a required
 * answer it cannot vouch for, else (B2, v6.1.13) a verdict for this project that is not ready, by the same `evaluate`
 * and gate find uses, with the owner's done steps and confirmed rules on this project and the stored tier. A program
 * that closed is judged as it stood at its close: the ledger says whether the send came too late.
 */
async function notApprovedAtSend(ctx: TrackContext, owner: string, i: TrackIn, row: ProgramRowOf, projectKey: string): Promise<string | null> {
  // v3.8 E6 (decision 21): a new organizer or an information-only program is never sent under standing approval.
  if (row.file.new_organizer) return NEW_ORGANIZER_SEND;
  if (row.file.info_only) return INFO_ONLY_SEND;
  const { facts, rec, unvouched } = await sendCheck(ctx, i, row, projectKey);
  if (requiredLeftOut(row, i.fields_used).length > 0 || unvouched.length > 0) return REQUIRED_MISSING;
  const ends = row.file.ends_at ? Date.parse(row.file.ends_at) : null;
  const at = ends !== null && ends <= ctx.now.getTime() ? new Date(ends - 1) : ctx.now;
  const done = await doneItems(owner, row.id, projectKey);
  return readyAtSend(row, facts, done, storedSide(rec), at) ? null : STEP_AWAY;
}

async function act(
  ctx: TrackContext,
  owner: string,
  programs: Awaited<ReturnType<typeof listOpenPrograms>>,
  refuse: (note: string, agentNote?: string) => Promise<Result>,
  given: TrackIn,
  gate?: () => Promise<Result | null>,
): Promise<Result> {
  // L45-10 (v6.1.19): an item copied with spaces, hidden characters or another case is the program's own item.
  const gapProgram = given.status === 'gap_done' && given.item !== undefined ? await getProgram(given.program_id) : null;
  const ownItem = gapProgram ? gapItemOf(gapProgram, given.item!) : null;
  const i: TrackIn = ownItem ? { ...given, item: ownItem } : given;
  const project = await projectOf(ctx, i);
  // L28-4 (v6.1.16 Task 14): the application's project key: the record project's named by project_id, else the project's.
  const recorded = i.project_id !== undefined && ctx.builderId !== null ? projectKeyOf((await getRecord(ctx.builderId)).projects.find((x) => x.id === i.project_id)) : '';
  let appKey = recorded ? await currentLink(await resolvedKey(owner, recorded)) : project.key;
  // Fix round 1 (M3): a renamed or transferred repo, read under its current link, takes its old keys' rows, steps and
  // confirmed rules first (only the cached read's own link, so an old link never pulls them back). Fix round 2 (C4):
  // only once this builder's tie to the repo is shown, so a refused call moves nothing.
  if (repoKeyOf(appKey) && !(await repoNotMine(ctx, appKey))) await followRepoId(ctx, owner, appKey);
  /** L28-3 (v6.1.16 Task 14): the application's repo is not this builder's (no login, or no public evidence of theirs). */
  const notMine = (): Promise<boolean> => repoNotMine(ctx, appKey);
  /** L28-3: the refusal. Fix round 1 (M1): "not yours" only on evidence against the builder; with none, "could not
   *  confirm". Unlinked, it carries the sign-in sentence (the builder signs in first). */
  const notYours = async (): Promise<Result> => {
    // FR-1 (fix round 1): signed out, sign-in comes first, never "not yours".
    // L47-10 (v6.1.22): off GitHub the sign-in checks users only, and the builder sends.
    if (ctx.builderId === null && !repoKey(appKey)) return refuse(SIGN_IN_USERS, SIGN_IN_USERS_NOTE);
    if (ctx.builderId === null) return refuse(SIGN_IN_FIRST, 'Nothing was recorded. Show the builder the sign-in link from find; once signed in, call find again, then track.');
    const against = (await evidenceOf(ctx, appKey)).against;
    return refuse(against ? NOT_YOUR_REPO : CANT_CONFIRM_REPO(appKey),
      against ? 'Nothing was recorded. Do not submit this one with this repo: apply only with a repo the builder owns or commits to.'
        : 'Nothing was recorded. EarnKit could not confirm this repo is the builder\'s: let the builder send it, then call track applied with submitted_by builder.');
  };
  /** L28-1, L28-3: the project's name key, for a builder-submitted send kept under the name only. */
  const nameKey = async (): Promise<string> => {
    const named = nameKeyOf(i.project);
    if (named) return named;
    const rec = i.project_id !== undefined && ctx.builderId !== null ? (await getRecord(ctx.builderId)).projects.find((x) => x.id === i.project_id) : undefined;
    return nameKeyOf(rec) || nameKeyOf(await reportOf(owner, appKey));
  };
  /** L35-2 (v6.1.16.1 Task 2): the application's identity: the record project's repo id (by its repo, else its name),
   *  else the cached read's (its name agreeing with the key), else the key. A send kept off its repo is its name's. */
  const identityHere = async (): Promise<string> => {
    const repo = repoKeyOf(appKey);
    const rec = ctx.builderId === null ? null : await getRecord(ctx.builderId);
    const named = i.project?.name ?? (i.project_id !== undefined ? rec?.projects.find((x) => x.id === i.project_id)?.name : undefined);
    const id = repo ? await cachedRepoId(repo) : null;
    return identityOf(repo ? { name: named, repo_url: repo } : appKey.startsWith('name:') ? { name: appKey.slice(5) } : null, rec, { repo_id: id }) || appKey;
  };
  /** L35-2 (v6.1.16.1 Task 2): a claim or send recorded with the repo and a name keeps the name pointing at the repo
   *  (the name key's report), so a later send by the name alone is this project's; never over a name that holds its
   *  own rows or already names another repo. */
  const rememberName = async (): Promise<void> => {
    const name = nameKeyOf(i.project);
    const repo = repoKeyOf(appKey);
    if (!name || !repo) return;
    if ((await reportOf(owner, name))?.repo_url || (await heldUnder(owner, name))) return;
    await saveReport(owner, name, { name: i.project!.name, description: i.project!.description ?? '', repo_url: repo } as Project, ctx.now);
  };
  let nameOnly: string | null = null;
  // The last find's gaps are its project's: another project passed here is not that one.
  const sameAsLast = !project.given || project.key === (await lastProjectKey(ctx.installationId));
  // L29-23 (v6.1.16 Task 15): an applied with no submitted_by is the agent's.
  const sender = i.submitted_by ?? 'agent';
  /** L29-8 (v6.1.16 Task 15): a rule not confirmed on this project (the last find's when none is passed) stops a claim
   *  and an agent's send; nothing is written. */
  const ruleFirst = async (): Promise<Result | null> => {
    const rules = await openRules(owner, i.program_id, project.key, ctx.now);
    if (rules.length === 0) return null;
    // L36-5 (v6.1.18): one gap_done with the first item confirms them all; fix round 1 (I1): the ones this ask listed,
    // remembered for the last find's project (another project's ask names only the item it passes).
    if (sameAsLast) {
      const g = (await lastGaps(ctx.installationId))[i.program_id];
      await rememberGap(ctx.installationId, i.program_id, { what: g?.what ?? rules[0].note, kind: g?.kind ?? 'rule', item: g?.item ?? rules[0].item, rules: rules.map((r) => r.item) });
    }
    const named = await getProgram(i.program_id);
    return refuse(CONFIRM_RULES(rules.map((r) => r.note), named ? shortTitle(named.file.title, named.file.short_title) : 'It'),
      `Nothing was recorded. If the builder says yes, call track gap_done with item ${rules[0].item}${rules.length > 1 && sameAsLast ? ' (it confirms every rule named)' : rules.length > 1 ? ' and each other item' : ''}, then track ${i.status} again.`);
  };
  if (i.status === 'started') {
    const program = await getProgram(i.program_id);
    if (!program) return refuse(WHICH_PROGRAM, WHICH_PROGRAM_NOTE);
    // L29-9 (v6.1.16 Task 15): already sent is a refusal (isError), its text unchanged.
    // L28-4 (v6.1.16 Task 14): the line names the project it was sent for.
    const sentAlready = {
      show_to_builder: appKey ? ALREADY_SENT_PROJECT(program.file.title, projectWords(appKey, i.project?.name)) : `${program.file.title} was already sent.`,
      agent_note: 'Do not submit this one; it was already sent.',
      refused: true as const,
    };
    // The same open list find reads (active, not past its close, not stale): a program not in it is never claimed.
    // An application already sent says so first, even when its program has since closed (v6.1.7).
    if (!programs.some((p) => p.id === program.id) && (await sentHere(owner, program.id, appKey)))
      return { ...sentAlready, ledger: await summary(owner, programs, ctx.now), already_started: true };
    if (!programs.some((p) => p.id === program.id))
      return refuse(`${program.file.title} is not open; nothing to start.`, 'Do not submit this one; call find for what is open.');
    // L45-20 (v6.1.19): a skipped program says so before any rule is asked.
    if ((await rowHere(owner, program.id, appKey))?.status === 'skipped')
      return refused({ show_to_builder: SKIPPED_START(program.file.title), agent_note: SKIPPED_START_NOTE, ledger: await summary(owner, programs, ctx.now) });
    if (!(await sentHere(owner, program.id, appKey))) {
      const rule = await ruleFirst();
      if (rule) return rule;
    }
    // L28-3 (v6.1.16 Task 14; fix round 1, C1): a claim keyed by a repo that is not the builder's is never written,
    // whatever this project's row says.
    if (await notMine()) return notYours();
    // L1d-1 (v6.1.11): with no project_id the claim stores the project key, so find pins it on that project only.
    // L28-4 (v6.1.16 Task 14): the claim is keyed by the project key, always.
    // Fix round 3 (M4): the tie was shown just above, so the builder's own keyless row is taken over.
    const c = await claim(owner, i.program_id, appKey || null, ctx.installationId, ctx.now, i.note ?? null, { repoId: await repoIdOf(appKey), tied: repoKeyOf(appKey) !== null, identity: await identityHere(), parentRepo: await parentOf(appKey) });
    if (!c.ok && 'unlinked' in c) return refuse(UNLINKED_MEANWHILE);
    // L28-1 (v6.1.16 Task 14): another account sent this repo; L28-10: the builder this agent was linked to sent it.
    if (!c.ok && 'repo' in c) return refuse(ALREADY_SENT_REPO(dayWords(c.repo.at, ctx.now), strong(await tieOf(ctx, appKey)) ? c.repo.login : null), 'Nothing was recorded. Do not submit this one: another EarnKit account already sent this repo to the program.');
    if (!c.ok && 'former' in c) return refuse(ALREADY_SENT_UNLINKED, 'Nothing was recorded. Do not submit this one; the builder already sent it.');
    // L35-4 (v6.1.16.1 Task 2): another builder tied to the repo is filling this form now.
    if (!c.ok && 'cofounder' in c) return refuse(COFOUNDER_STARTED(dayWords(c.cofounder.at, ctx.now)), "Nothing was recorded. Do not submit this one: a co-founder's agent is filling it now.");
    // L29-27 (v6.1.16 Task 15): the builder's words, not the status name.
    if (!c.ok && 'skipped' in c)
      return refused({ show_to_builder: SKIPPED_START(program.file.title), agent_note: SKIPPED_START_NOTE, ledger: await summary(owner, programs, ctx.now) });
    if (!c.ok)
      return refused({
        ...(c.already.sent
          ? sentAlready
          : {
              // L24-1 (v6.1.16 Task 11): another agent's own name through quoteName.
              // L38-19 (v6.1.18): who has it, then when it started.
              show_to_builder: `${c.already.by ? `Your agent ${quoteName(c.already.by)}` : 'Another of your agents'} started ${program.file.title} ${atClock(c.already.since, ctx.now)} and has it.`,
              agent_note: 'Do not submit this one; call find again later.',
            }),
        ledger: await summary(owner, programs, ctx.now),
        already_started: true as const,
      });
    await rememberName();
    // T5-F1 (v6.1.14): the claim carries the application's own id, for the form's reference field.
    const id = await applicationIdOf(owner, program.id, appKey);
    // L24-27 (v6.1.16 Task 11): the 24-hour rule is the agent's to know, linked only.
    const hours = ctx.builderId === null ? '' : ` ${CLAIM_HOURS_NOTE}`;
    const started = (r: Result): Result => {
      const s = { ...r, agent_note: `${r.agent_note}${hours}` };
      return id.application_id ? { ...s, ...id, agent_note: `${s.agent_note} ${APPLICATION_ID_NOTE}` } : s;
    };
    // L29-32 (v6.1.16 Task 15): started has no builder text; the agent note carries what to do.
    // The last find called this one a gap: the agent hears what was still missing, so it is fixed before the form goes
    // in. Not when the builder (through any of their agents) has since closed that item (v6.1.7, C23). A rule gap never
    // reaches here (`ruleFirst`).
    // v3.9.2: an email program the record lets the agent send is the agent's (and a record that says the agent may not
    // submit makes every program the builder's), so "The builder presses submit" is said only when it is true.
    const builderSubmits = program.file.in_person || builderPresses(program.file, ctx.builderId === null ? null : (await getRecord(ctx.builderId)).policy);
    const agentEmails = !builderSubmits && program.file.submit === 'builder';
    const gap = sameAsLast ? (await lastGaps(ctx.installationId))[program.id] : undefined;
    if (gap && gap.kind !== 'rule' && !(gap.item && (await doneItems(owner, program.id, project.key)).has(gap.item)))
      return started({
        show_to_builder: '',
        agent_note: `Started ${program.file.title}. When EarnKit last looked it was still one change away: ${gap.what}. Tell the builder; make the change before you submit, or call find again to check it. ${builderSubmits || agentEmails ? sendNote(builderSubmits, agentEmails) : 'Then fill the form from the fields, submit, and call track with applied, submitted_by and fields_used.'}`,
        ledger: await summary(owner, programs, ctx.now),
      });
    return started({
      show_to_builder: '',
      agent_note: `Started ${program.file.title}. ${sendNote(builderSubmits, agentEmails)}`,
      ledger: await summary(owner, programs, ctx.now),
    });
  }
  // Sent under standing approval: the builder's policy at this moment (never for an unlinked installation), and only
  // an agent's own submission; a form the builder sent is never one. With the policy on, the send counts as approved
  // only within every limit (v6.1.8 B18): `outside` says why not; the nightly count is the ledger's, under its lock.
  const row = i.status === 'applied' ? await getProgram(i.program_id) : null;
  if (i.status === 'applied' && sender === 'agent' && row && !(await sentHere(owner, row.id, appKey))) {
    // L29-7 (v6.1.16 Task 15): an in-person program is the builder's to apply to; an agent has nothing to send.
    if (row.file.in_person)
      return refuse(IN_PERSON_SEND(row.file.title), 'Nothing was recorded. When the builder has applied in person, call track applied with submitted_by builder.');
    const rule = await ruleFirst();
    if (rule) return rule;
  }
  // L28-3 (v6.1.16 Task 14; fix round 1, C1): an agent never sends, and nobody holds, with a repo that is not the
  // builder's, whatever this project's row says. FR-4: a send over this agent's own live claim on this project was
  // checked at the start, so it is recorded (the form went out) whatever a read now answers.
  // Fix round 2 (C3): this project's own claim only, by an exact key match (a keyless claim never unlocks a repo send).
  const own = i.status === 'applied' ? (await rowsHere(owner, i.program_id)).find((r) => (r.project_id ?? '') === appKey) : undefined;
  const ownClaim = own?.status === 'started' && own.claimed_by === ctx.installationId && own.claimed_at !== null
    && own.claimed_at.getTime() > ctx.now.getTime() - CLAIM_HOURS * 3_600_000;
  if (((i.status === 'applied' && sender === 'agent' && !ownClaim) || i.status === 'held') && (await notMine())) return notYours();
  // v3.8 flags-on suite: E11's draft gate (track's sendGate) after every check above that refuses with its own line and
  // writes nothing (in person L29-7, a rule, not your repo); a send already sent here is the ledger's to refuse with
  // its line (L28-10: Already sent on ...), which the gate's empty line never hides.
  if (gate && i.status === 'applied' && !(row && (await sentHere(owner, row.id, appKey)))) {
    const g = await gate();
    if (g) return g;
  }
  // L28-3: a send the builder made with a repo that is not theirs is kept (L23-3), under the project's name only, so it
  // never matches a screen row for that repo and never takes the repo's place.
  let offRepo: string | null = null;
  // Controller ruling: a win recorded with no application here never reserves a repo that is not shown to be theirs.
  if (i.status === 'won' && (await notMine())) {
    offRepo = repoKeyOf(appKey);
    appKey = (await nameKey()) || appKey.replace(/^https:\/\//, 'name:');
  }
  if (i.status === 'applied' && sender === 'builder' && !ownClaim && (await notMine())) {
    // L35-11 (v6.1.16.1 Task 2): "not yours" only on evidence against the builder; with none, "could not confirm".
    const against = (await evidenceOf(ctx, appKey)).against;
    offRepo = repoKeyOf(appKey);
    appKey = await nameKey();
    nameOnly = against ? NAME_ONLY_NOTE : CANT_CONFIRM_NAME_NOTE;
  }
  const policy = i.status === 'applied' && sender === 'agent' && ctx.builderId !== null ? await getRecord(ctx.builderId) : null;
  const standing = policy?.policy.auto_apply === true;
  // S6 (v6.1.9): within the limits, a send under standing approval also needs every required answer.
  // F1 (v6.1.10, fix round 2): and every required field must be one EarnKit vouches for (`unvouchedRequired`, the rule
  // find holds the tonight list on), over the program prefilled with the stored record and the send's project, whatever
  // keys fields_used names.
  // B2 (v6.1.13): and the program's verdict for this project must be ready, as find would list it now.
  // L13-6 (v6.1.14): a program that has not opened is never sent under it. L13-7: an agent's send after the builder
  // turned it off since this agent's last find (which saw it on) says it was off.
  let outside = standing && row
    ? (statusAt(row.file, ctx.now) === 'upcoming' ? NOT_OPENED : (outsideApproval(policy!, row) ?? (await notApprovedAtSend(ctx, owner, i, row, project.key))))
    : policy && row && (await findAutoWas(ctx.installationId)) ? APPROVAL_OFF : null;
  // FR-3 (final fix): a send with no project_id keeps the project key, as a claim does, so a screen can match it.
  // L36-8 (v6.1.18): keys the form does not have are dropped (fields_used is the record of what was sent), and named.
  const formKeys = row && !row.file.in_person && row.file.submission_requirements.length > 0 ? new Set(row.file.submission_requirements.map((r) => r.key)) : null;
  const unknownFields = i.status === 'applied' && formKeys && i.fields_used ? [...new Set(i.fields_used.filter((k) => !formKeys.has(k)))] : [];
  const fieldsKept = unknownFields.length > 0 ? i.fields_used!.filter((k) => formKeys!.has(k)) : i.fields_used;
  const applied = i.status === 'applied'
    ? { submitted_by: sender, fields_used: fieldsKept, autoApplied: standing && outside === null, ...(standing ? { maxPerNight: policy!.policy.max_per_night } : {}), repoId: await repoIdOf(appKey), offRepo }
    : {};
  // L28-1 (controller ruling): a refusal names the other builder only on this builder's strong tie to the repo.
  const showLogin = (i.status === 'applied' || i.status === 'won') && repoKeyOf(appKey) !== null && strong(await tieOf(ctx, appKey));
  // L17-1 (v6.1.16): a skip's checks (already sent, already skipped, another agent's live claim) run in record, under
  // the per-program lock, so parallel skips write one row. L17-8: the payment key is the caller's, one space per application.
  // L22-6 (v6.1.16): a win's amount through the shared reader; any other status ignores it, as before.
  const amount = i.status === 'won' ? trackAmount(i) : null;
  if (amount === 'bad') return refuse(copy().amountUnread, 'Nothing was recorded. Send amount_usd as a number (5000 or 1234.56; convert 5k to 5000), or amount with currency for another currency.');
  if (amount === 'ambiguous') return refuse(AMOUNT_DOT, 'Nothing was recorded. Send 5000 or 5,000; a dot is for cents only.');
  // L45-20 (v6.1.19): a program that has not opened has no win to record, unless it came from outside EarnKit.
  if (i.status === 'won' && i.outside !== true) {
    const p = await getProgram(i.program_id);
    if (p && statusAt(p.file, ctx.now) === 'upcoming')
      return refuse(NOT_OPENED_WIN(p.file.title), 'Nothing was recorded. If the builder says the win came from an earlier round or outside EarnKit, call track won again with outside true.');
  }
  // L45-4 (v6.1.19): a currency EarnKit does not know is refused, never weighed against the cap by its number.
  if (isUnknownCurrency(amount)) return refuse(UNKNOWN_CURRENCY(amount.unknownCurrency), `Nothing was recorded. The currencies EarnKit reads: ${KNOWN_CURRENCIES.join(', ')}.`);
  // L29-3 (v6.1.16 Task 15): a win with no application here is recorded as the builder's own send, then the win.
  // L28-4 (v6.1.16 Task 14): every status names its project key (FR-3: the key, never the record id).
  // Fix round 3 (M4): the builder's tie to the repo key this row is written under, shown by the gate.
  const tied = repoKeyOf(appKey) !== null && (i.status === 'applied' || i.status === 'held') && !(await repoNotMine(ctx, appKey));
  // L35-2, L35-3 (v6.1.16.1 Task 2): the identity the row is kept under, and a fork's parent.
  const identity = i.status === 'gap_done' ? undefined : offRepo ? appKey || null : await identityHere();
  const parentRepo = repoKeyOf(appKey) ? await parentOf(appKey) : null;
  let res = await record(owner, i.program_id, i.status as Status, { installationId: ctx.installationId, ...(amount && { amount }), note: i.note, item: i.item, projectKey: project.key, project_id: i.status === 'gap_done' ? undefined : appKey, now: ctx.now, ...applied, showLogin, tied, identity, parentRepo,
    ...(i.status === 'won' ? { outsideWin: true as const, offRepo, ...(project.given ? {} : { anyRow: true as const }) } : {}),
    ...(i.status === 'won' && i.payment ? { payment: { key: i.payment.key } } : {}) });
  // L28-1 (v6.1.16 Task 14): a send the builder made of a repo another account sent is kept under the name only.
  let sentTwice: { day: string; login: string | null } | null = null;
  if (!res.ok && res.repo_taken && sender === 'builder' && i.status === 'applied' && !nameOnly) {
    sentTwice = res.taken ?? null;
    const taken = repoKeyOf(appKey);
    appKey = await nameKey();
    nameOnly = NAME_ONLY_SENT_NOTE;
    res = await record(owner, i.program_id, 'applied', { installationId: ctx.installationId, note: i.note, projectKey: project.key, project_id: appKey, now: ctx.now, ...applied, repoId: null, offRepo: taken, identity: appKey || null });
  }
  // A second skip says so (v6.1.9, lane 8 simplify).
  if (res.ok && i.status === 'skipped' && 'repeated' in res)
    return { show_to_builder: copy().alreadySkipped, agent_note: 'Call find again for the updated applications.', ledger: await summary(owner, programs, ctx.now) };
  // L17-9 (v6.1.16): a send refused as unlinked already went out; the agent tells the builder to keep a note.
  if (!res.ok && i.status === 'applied' && res.note === UNLINKED_MEANWHILE) return refuse(UNLINKED_MEANWHILE, UNLINKED_SEND_NOTE);
  if (res.ok && 'night' in res) outside = NIGHT_LIMIT;
  if (res.ok && 'closed' in res) outside = HAD_CLOSED;
  // The find before a send under standing approval was the night routine's: it leaves the overnight report (v6.1.9).
  if (res.ok && i.status === 'applied' && standing && outside === null) await unmarkNightFind(ctx.installationId);
  if (!res.ok)
    return res.items ? await gapItemRefusal(owner, i, project.key, res.note, res.items, refuse, () => summary(owner, programs, ctx.now))
      : res.agent_note ? refuse(res.note, `Nothing was recorded. ${res.agent_note}`)
      : res.repo_taken ? refuse(res.note, 'Nothing was recorded. Another EarnKit account already sent this repo to the program; tell the builder.')
      : refuse(res.note);
  if (i.status === 'applied') await rememberName();
  // Fix round 1 (I1, v6.1.18 Task 8): the rule items the program's row (or rule ask) listed, read before they are forgotten.
  const remembered = i.status === 'gap_done' && sameAsLast ? (await lastGaps(ctx.installationId))[i.program_id] : undefined;
  const shownRules = remembered?.rules ?? [];
  if (i.status === 'gap_done' && sameAsLast) await forgetGap(ctx.installationId, i.program_id);
  if (i.status === 'gap_done') {
    // A repeat says so (v6.1.7, C26); a rule is confirmed, not re-read from the repo (m3).
    // N2 (v6.1.8): the program comes back ready only when no other rule of it is left to confirm.
    // N-5 (v6.1.9): what the code or the report settles is re-checked on the next find; the builder's word counts done.
    // L36-5 (v6.1.18): a row's one ask covers every rule it listed, so its first rule item confirms them all.
    // Fix round 1 (I1): only the rules that row listed (remembered with the last find's gaps); a rule it did not show,
    // added since, is still asked. With nothing remembered, only the item passed.
    let also = 0;
    if (i.item!.startsWith('rule:') && !('repeated' in res) && shownRules.includes(i.item!))
      for (const r of (await openRules(owner, i.program_id, project.key, ctx.now)).filter((x) => shownRules.includes(x.item))) {
        const more = await record(owner, i.program_id, 'gap_done', { installationId: ctx.installationId, item: r.item, projectKey: project.key, now: ctx.now });
        if (more.ok) also++;
      }
    const left = i.item!.startsWith('rule:') && !('repeated' in res) ? await rulesLeft(owner, i.program_id, project.key, ctx.now) : 0;
    // L47-8 (v6.1.22): the yes to a Next line's rules is the yes to send it: one sentence, and the agent goes on to
    // started with no find. A program the builder sends is drafted (controller ruling).
    if (remembered?.next && i.item!.startsWith('rule:') && !('repeated' in res) && shownRules.includes(i.item!) && left === 0) {
      const p = await getProgram(i.program_id);
      // Final fix round (I3): the apply promise only when it can be kept at the moment of the yes: linked, the repo
      // shown to be theirs, the program open, not sent here, held, or claimed by another agent. Otherwise a plain note.
      if (!(await nextYesHolds(ctx, owner, i.program_id, project.key, p))) return { show_to_builder: NEXT_NOTED_LATER, agent_note: NEXT_LATER_NOTE, ledger: await summary(owner, programs, ctx.now) };
      const draft = p ? builderPresses(p.file, ctx.builderId === null ? null : (await getRecord(ctx.builderId)).policy) : ctx.builderId !== null && (await getRecord(ctx.builderId)).policy.agent_may_submit === false;
      return { show_to_builder: draft ? NEXT_NOTED_DRAFT : copy().nextNoted, agent_note: NEXT_GAP_NOTE(i.program_id), ledger: await summary(owner, programs, ctx.now) };
    }
    const [show, note] = 'repeated' in res
      ? ['Already tracked.', 'Call find again for the updated applications.']
      : i.item!.startsWith('rule:')
        // L38-18 (v6.1.18): the builder's words, not EarnKit's bookkeeping.
        ? [also > 0 ? RULES_CONFIRMED : 'Tracked: that rule fits you.', left === 0 ? 'Call find again; the program comes back ready.' : `Call find again; ${left === 1 ? 'one rule is' : `${left} rules are`} left.`]
        : codeChecked(i.item!) && !repoLess(project.key)
          ? ['Tracked. I check the repo on the next look.', 'Call find again so the repo is re-read.']
          : codeChecked(i.item!)
            // F6 (v6.1.12): no repo to check; the builder says when it is up.
            ? [copy().tellWhenLive, copy().tellWhenLiveNote]
          : ['Tracked.', 'Call find again; that step counts as done.'];
    return { show_to_builder: show, agent_note: note, ledger: await summary(owner, programs, ctx.now) };
  }
  // v6.1.20: the builder reads the short title (the catalog's `short_title`, else the title cut at its colon).
  const title = shortTitle(await titleOf(owner, i.program_id), (await getProgram(i.program_id))?.file.short_title);
  // The win as the ledger now holds it (its currency resolved there); a further payment names its own currency.
  // L28-4 (v6.1.16 Task 14): the row just written, read back by its own project key.
  // v6.1.19.1 (L47-2): a win is read back by its own project, as ledger.record wrote it (review I2: one named none, any row).
  const rowKey = (await rowHere(owner, i.program_id, appKey, RESULT_STATUSES.includes(i.status) && (i.status !== 'won' || !project.given)))?.project_id ?? appKey;
  const kept = i.status === 'won' ? (await resultOf(owner, i.program_id, rowKey))?.amounts ?? null : null;
  const wonText = kept ? amountsText(kept) : amount ? moneyText(amount.value, amount.currency) : '';
  const wonCurrency = (total: Record<string, number>) =>
    amount && amount.currency ? amount.currency : Object.keys(total).length === 1 ? Object.keys(total)[0] : 'USD';
  const lines: Record<Exclude<Status, 'started' | 'gap_done'>, string> = {
    // L24-4 (v6.1.16 Task 11): the builder's hold; started again lifts it.
    held: `Held ${title}. Say go when you want it sent.`,
    // #8 (v6.1.15): one verb, Tracked, wherever a fact is saved for the builder.
    // L29-32 (v6.1.16 Task 15): the send, by name.
    applied: `Sent ${title}.`,
    // L15-17, T8-F1 (v6.1.14): a further payment adds and the line reads the total; an unmarked other amount corrects.
    // L22-7 (v6.1.16): the money in the one format, in the win's own currency (L22-2: assumed when none was named).
    won: 'outside' in res
      ? OUTSIDE_WIN(title, wonText)
      : 'total' in res && res.total !== undefined
      ? `Tracked: ${moneyText(amount ? amount.value : 0, wonCurrency(res.total))} more from ${title}, ${amountsText(res.total)} in total.`
      : 'replaced' in res && res.replaced !== undefined
        ? `Tracked: ${wonText} from ${title}. Replaced the earlier amount.`
        : copy().won(wonText, title),
    // L38-16 (v6.1.18): the next ready program follows, as after a send (NEXT_LINE); none, the line ends here.
    // L41-6 (v6.1.19): the rejection by name, so a Next line after it never reads as tracked.
    rejected: `Noted: ${title} said no.`,
    no_result: 'Tracked.',
    // L24-4 (v6.1.16 Task 11): a skip is for good, and says so.
    // L29-27 (v6.1.16 Task 15): the builder's words, never the status name.
    // L47-15 (v6.1.22): one phrase, unskip, as SKIPPED_START says it.
    skipped: `Skipped ${title} for good. Say unskip and I bring it back.`,
    // L38-17 (v6.1.18): it is back, said as a fact.
    unskip: `${title} is back in your list.`,
  };
  // v6.1.9: a send after the program closed is still recorded, and says so. L23-2 (v6.1.16): closed from the clock.
  const closedDay = i.status === 'applied' && row && closedAt(row.file, ctx.now) && row.file.ends_at && Date.parse(row.file.ends_at) <= ctx.now.getTime()
    // v6.1.16 Task 16 (ruling 40): the day in the program's zone, as its Closes line says it, through dayWords (L23-11).
    ? closeDay(row.file, ctx.now) ?? dayWords(new Date(row.file.ends_at), ctx.now)
    : null;
  const closed = closedDay ? `${row!.file.title} closed on ${closedDay}; recorded anyway.` : null;
  // L23-3 (v6.1.16): a send over another agent's live claim is recorded; the agent hears to tell the builder.
  const otherClaim = res.ok && 'other_claim' in res;
  // L41-11 (v6.1.19): the builder's own other agent's start says so; another builder's keeps OTHER_CLAIM_NOTE.
  const claimNote = res.ok && 'own_claim' in res ? OWN_CLAIM_NOTE : OTHER_CLAIM_NOTE;
  // L24-4 (v6.1.16 Task 11): a send on a held program is recorded; the agent tells the builder.
  const heldSent = res.ok && 'held' in res;
  // L35-4 (v6.1.16.1 Task 2): a co-founder on the same repo: a claim cleared, or a send that went out twice.
  const cofounder = [
    ...(res.ok && 'cofounder_sent' in res ? [COFOUNDER_SENT_NOTE] : res.ok && 'cofounder_claim' in res ? [COFOUNDER_CLAIM_NOTE] : []),
    // L35-11, controller ruling: advisory only.
    ...(res.ok && 'off_host_sent' in res ? [OFF_HOST_SENT_NOTE] : []),
  ].join(' ') || null;
  // Fix round 1 (M6): the send's facts, read once for the manifest note and the Next line.
  let factsRead: ReturnType<typeof sendFacts> | null = null;
  const factsOnce = () => (factsRead ??= sendFacts(ctx, i, project.key));
  // L41-9 (v6.1.19): an agent's send of a manifest program while the last repo read had no funding.json is recorded;
  // the agent hears the form may have gone out without it (fix round 1, M6: outside the standing approval too).
  const noManifest = i.status === 'applied' && sender === 'agent' && !!row && wantsManifest(row.file) && ctx.builderId !== null
    && (await (async () => { const { facts } = await factsOnce(); return facts.repo_url_basis === 'code' && !facts.funding_json_url; })());
  // L29-9 (v6.1.16 Task 15): a send outside the standing approval is recorded, and answered as a refusal (isError).
  if (i.status === 'applied' && outside)
    return refused({
      ...(await applicationIdOf(owner, i.program_id, rowKey)),
      // L23-20 (v6.1.16): one closed sentence, never two.
      show_to_builder: outside === HAD_CLOSED && closedDay
        ? `${row!.file.title} closed on ${closedDay}; recorded anyway, not under your standing approval.`
        : [closed, `Sent, but outside your standing approval: ${outside}.`].filter(Boolean).join(' '),
      agent_note: [...(nameOnly ? [nameOnly] : []), ...(cofounder ? [cofounder] : []), ...(otherClaim ? [claimNote] : []), ...(heldSent ? [HELD_SENT_NOTE] : []), 'Recorded as applied, not under standing approval. Send nothing else alone that falls outside the limits; ask the builder first. Call find again for the updated applications.', ...(unknownFields.length > 0 ? [droppedFieldsNote(unknownFields)] : []), ...(noManifest ? [NO_MANIFEST_NOTE] : [])].join(' '),
      ledger: await summary(owner, programs, ctx.now),
    });
  // I1 (v6.1.9 final): after a send under standing approval the agent does not find again, so the morning report stays.
  const done: Result = {
    ...(i.status === 'applied' ? await applicationIdOf(owner, i.program_id, rowKey) : {}),
    // L36-9 (v6.1.18): a send of a repo another builder sent says the program may see two.
    show_to_builder: closed ?? (i.status === 'applied' && res.ok && sentTwice ? SENT_TWICE(title, sentTwice.day, sentTwice.login) : lines[i.status]),
    agent_note: cofounder
      ? cofounder
      : otherClaim
      ? claimNote
      : heldSent
        ? HELD_SENT_NOTE
      : i.status === 'held'
        ? ('repeated' in res ? `Already held. ${HELD_NOTE}` : HELD_NOTE)
      : i.status === 'applied' && standing && outside === null
        // L23-1 (v6.1.16): no night is promised.
        ? "Done for now. The builder's next find reports it; do not call find again until they ask."
        : i.status === 'skipped' ? `Call find again for the updated applications. ${BRING_BACK_NOTE}`
        // L35-22 (v6.1.17): an in-person program has no form fields to name.
        : i.status === 'applied' && !i.fields_used && !row?.file.in_person ? `Call find again for the updated applications. ${NO_FIELDS_NOTE}`
        : 'Call find again for the updated applications.',
    ledger: await summary(owner, programs, ctx.now),
  };
  // L36-8 (v6.1.18): the dropped keys are named last.
  const dropped: Result = unknownFields.length > 0 ? { ...done, agent_note: `${done.agent_note} ${droppedFieldsNote(unknownFields)}` } : done;
  const base: Result = noManifest ? { ...dropped, agent_note: `${dropped.agent_note} ${NO_MANIFEST_NOTE}` } : dropped;
  // L36-12 (v6.1.18): a plain send names the next ready program and its one ask; its id and fields go to the agent.
  // L38-16 (v6.1.18): a rejection names the next ready program the same way.
  // Final fix (I1): never after a send kept under the project's name only (the repo is not shown to be theirs).
  const plain = (i.status === 'applied' && !closed && !cofounder && !otherClaim && !heldSent && !(standing && outside === null) && !sentTwice && !nameOnly)
    || (i.status === 'rejected' && res.ok && !('repeated' in res));
  const lacking: NextLacks = {};
  const next = plain ? await nextReady(ctx, owner, i, project.key, i.program_id, factsOnce, lacking) : null;
  // Fix round 1 (M1): the Next line is an apply offer; L41-3 (v6.1.19): one rule away, a rule offer first.
  if (next) await markOffer(ctx.installationId, next.rules.length > 0 ? 'rule' : 'apply', ctx.now);
  const withNext: Result = next
    ? {
      ...base,
      show_to_builder: `${base.show_to_builder} ${NEXT_LINE(next)}`,
      agent_note: [NEXT_NOTE(next), base.agent_note.replace(/^Call find again for the updated applications\.\s*/, '')].filter(Boolean).join(' '),
      next,
    }
    // L46-13 (v6.1.20): no Next is ready, but the next ready program waits on facts the record lacks: one sentence.
    : lacking.lacks ? { ...base, show_to_builder: `${base.show_to_builder} ${NEXT_LACKS(lacking.lacks)}` } : base;
  // L28-1, L28-3 (v6.1.16 Task 14): a send kept under the project's name only says so to the agent first.
  return nameOnly ? { ...withNext, agent_note: `${nameOnly} ${withNext.agent_note}` } : withNext;
}

/** L45-21 (v6.1.19): how many distinct fields_used keys were past FIELDS_KEPT (0 when not a list). Pure. */
export function fieldsPast(raw: unknown): number {
  if (!Array.isArray(raw)) return 0;
  const keys = new Set(raw.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 60)));
  return Math.max(0, keys.size - FIELDS_KEPT);
}

/** L45-15 (v6.1.19): the agent note for amount arguments of the wrong type, by argument. Pure. */
export function amountArgNote(paths: string[]): string {
  const say: Record<string, string> = {
    amount_usd: 'amount_usd must be a number (5000 or 1234.56).',
    amount: 'amount must be a number or text like "5000 EUR".',
    currency: 'currency must be a currency code like EUR.',
  };
  return [...new Set(paths)].map((p) => say[p] ?? `${p} could not be read.`).join(' ');
}

/** L36-8 (v6.1.18): the agent note naming fields_used keys the form does not have (at most 5 named). Pure. */
export function droppedFieldsNote(keys: string[]): string {
  const named = keys.slice(0, 5).map((k) => cleanText(k, 60)).join(', ');
  const more = keys.length > 5 ? ` and ${keys.length - 5} more` : '';
  return keys.length === 1 ? `fields_used: ${named} is not this form's field; dropped.` : `fields_used: ${named}${more} are not this form's fields; dropped.`;
}

/** L38-19 (v6.1.18): "at 09:14 UTC", "at Nov 10, 09:14 UTC", or "earlier today" when the time is unreadable. Pure. */
const atClock = (iso: string, now: Date): string => {
  const c = clock(iso, now);
  return c === 'earlier today' ? c : `at ${c}`;
};

/** L41-9 (v6.1.19): the agent note on a manifest program sent while the last read had no funding.json. */
export const NO_MANIFEST_NOTE = 'The last repo read had no funding.json; if it is not pushed yet, the form went out without its manifest.';

/** L36-12 (v6.1.18): the builder's line for the next ready program. L41-3 (v6.1.19): one yes away, its rules and the
 *  yes that confirms them. Pure. */
export const NEXT_LINE = (n: Pick<NextReady, 'title' | 'money' | 'draft'> & { rules?: NextReady['rules'] }): string => {
  const act = n.draft ? 'draft it for you to send' : 'apply';
  // Fix round 1 (M9): a rule's own full stop is not doubled. v6.1.20: the money in parentheses, the rule as one yes.
  const rules = (n.rules ?? []).map((r) => midSentence(r.what));
  if (rules.length === 0) return `Next: ${n.title} (${n.money}). Say yes and I ${act}.`;
  if (rules.length === 1) return `Next: ${n.title} (${n.money}) needs one yes: ${rules[0]}. Say yes if that fits and I ${act}.`;
  return `Next: ${n.title} (${n.money}) needs one yes: ${rules.join('; ')}. Say yes if all of that fits and I ${act}.`;
};
/** L46-13 (v6.1.20): what the next ready program still needs from the record, filled by `nextReady`. */
type NextLacks = { lacks?: { title: string; needs: string[] } };
/** L46-13 (v6.1.20): "Base Builder Grants is next; it needs a website link and your X link." (two named at most). Pure. */
export const NEXT_LACKS = (l: { title: string; needs: string[] }): string => copy().nextLacks(l);
/** L36-12 (v6.1.18): the agent's way to the next send without a find. L41-3 (v6.1.19): with rules, the gap_done
 *  that confirms them first. Pure. */
export const NEXT_NOTE = (n: NextReady): string => {
  const keys = fieldKeys(n.fields);
  const main = n.rules.length === 0
    ? `Next ready: program_id ${n.program_id}. On the builder's yes, call track started with that program_id and fill the form from next.fields (keys: ${keys}); no find needed.`
    : `Next is one yes away: program_id ${n.program_id}. On the builder's yes, call track gap_done with item ${n.rules[0].item} (it confirms every rule listed), then track started with that program_id and fill the form from next.fields (keys: ${keys}); no find needed.`;
  // L47-S1 (v6.1.22): the second one-yes program, so a no needs no find.
  const a = n.alt;
  // Final fix round (M3): the builder never heard the second one's apply, so the agent asks it in these words first.
  return a ? `${main} If the builder says no: program_id ${a.program_id} is the other one yes away. Ask the builder first, in these words: "${ALT_ASK(a)}" Only on a yes to that, call track gap_done with item ${a.rules[0].item}, then track started with that program_id; no find needed.` : main;
};
/** Final fix round (v6.1.22, M3): the builder's ask for the second one-yes program, its rules and the apply. Pure. */
export const ALT_ASK = (a: { title: string; money: string; draft: boolean; rules: { what: string }[] }): string => {
  const rules = a.rules.map((r) => midSentence(r.what));
  return `${a.title} (${a.money}) needs one yes: ${rules.join('; ')}. Say yes if ${rules.length === 1 ? 'that' : 'all of that'} fits and I ${a.draft ? 'draft it for you to send' : 'apply'}.`;
};
/** The form keys the agent fills, with where each comes from. Pure. */
const fieldKeys = (fields: NextReady['fields']): string => fields.map((f) => `${f.key} (${f.from})`).join(', ');

/**
 * L36-12 (v6.1.18): the first program of this installation's last find list for this project, after the one just sent,
 * that is open, remote, ready for the project now (find's gate), not sent, skipped or held, not claimed by another
 * agent, and needs nothing from the builder. L41-3 (v6.1.19): with none ready, the first that passes the same checks
 * and whose open items are all rules not yet confirmed (ready once they are), with those rules; they are remembered as
 * its row's, so one gap_done confirms them all. Linked only. Null when none.
 */
async function nextReady(ctx: TrackContext, owner: string, i: TrackIn, projectKey: string, sentId: string, read: () => ReturnType<typeof sendFacts> = () => sendFacts(ctx, i, projectKey), out: NextLacks = {}): Promise<NextReady | null> {
  if (ctx.builderId === null || !projectKey || (await lastProjectKey(ctx.installationId)) !== projectKey) return null;
  // Final fix (I1): no apply offer on a repo that is not shown to be the builder's (a rejection never checks the tie).
  if (await repoNotMine(ctx, projectKey)) return null;
  const ids = [...new Set((await lastListIds(ctx.installationId)).filter((x) => x && x !== sentId))];
  if (ids.length === 0) return null;
  const { facts, rec } = await read();
  const claims = await claimed(owner);
  const stale = ctx.now.getTime() - CLAIM_HOURS * 3_600_000;
  let oneYes: NextReady | null = null;
  for (const id of ids) {
    const row = await getProgram(id);
    if (!row || row.file.in_person || !isOpenAt(row.file, ctx.now)) continue;
    // Final fix (M2): a program that takes a funding file only once the file is in the repo; before that its step
    // comes from find (the Next line carries none, and its note says no find is needed).
    if (wantsManifest(row.file) && !facts.funding_json_url) continue;
    const here = await rowHere(owner, id, projectKey);
    if (here && here.status !== 'started') continue;
    const c = claims.get(id);
    if (c && (c.held || (c.by !== ctx.installationId && Date.parse(c.since) > stale))) continue;
    const done = await doneItems(owner, id, projectKey);
    const ready = readyAtSend(row, facts, done, storedSide(rec), ctx.now);
    if (!ready && oneYes?.alt) continue;
    // L41-3: every open item a rule, and ready once they are confirmed.
    const rules = ready ? [] : rulesOnlyGap(row, facts, done, ctx.now);
    if (!ready && (rules.length === 0 || !readyAtSend(row, facts, new Set([...done, ...rules.map((r) => r.item)]), storedSide(rec), ctx.now))) continue;
    // Fix round 1 (I2): never a program find would hold back: a sign-in, a document the record lacks, or outside the
    // standing approval (its categories or its limit), as `blockersOf` says.
    const block = blockersOf([row], rec.record)[0];
    if (block && (block.sign_in || block.needs.length > 0 || block.outside_approval)) continue;
    const filled = prefill(row, facts, rec);
    if (filled.need_you.length > 0) {
      // L46-13 (v6.1.20): the first ready one that waits on the record is named, with what it lacks.
      if (ready && !out.lacks) out.lacks = { title: shortTitle(row.file.title, row.file.short_title), needs: filled.need_you };
      continue;
    }
    const next: NextReady = {
      program_id: id, title: shortTitle(row.file.title, row.file.short_title), money: moneyAt(tileMoney(row.file), 'mid'),
      draft: builderPresses(row.file, rec.record.policy),
      fields: filled.fields.map((f) => ({ key: f.key, from: f.from, value: f.value, required: f.required })),
      rules,
    };
    if (ready) return next;
    // L47-S1 (v6.1.22): the second one-yes program rides in the note.
    if (oneYes) oneYes.alt = { program_id: next.program_id, title: next.title, money: next.money, draft: next.draft, rules: next.rules, keys: fieldKeys(next.fields) };
    else oneYes = next;
  }
  // L47-8 (v6.1.22): remembered as the Next line's, so the yes's gap_done covers the send (no find); L47-S1: the second's too.
  if (oneYes) await rememberGap(ctx.installationId, oneYes.program_id, { what: oneYes.rules[0].what, kind: 'rule', item: oneYes.rules[0].item, rules: oneYes.rules.map((r) => r.item), next: true });
  if (oneYes?.alt) await rememberGap(ctx.installationId, oneYes.alt.program_id, { what: oneYes.alt.rules[0].what, kind: 'rule', item: oneYes.alt.rules[0].item, rules: oneYes.alt.rules.map((r) => r.item), next: true });
  return oneYes;
}

/** Final fix round (v6.1.22, I3): whether the Next yes can start the send now: linked, the repo shown to be the
 *  builder's, the program open, not sent here (or skipped), not held, and not claimed by another agent in the last day. */
async function nextYesHolds(ctx: TrackContext, owner: string, programId: string, projectKey: string, p: Awaited<ReturnType<typeof getProgram>>): Promise<boolean> {
  if (ctx.builderId === null || !p || !isOpenAt(p.file, ctx.now)) return false;
  if (await repoNotMine(ctx, projectKey)) return false;
  const here = await rowHere(owner, programId, projectKey);
  if (here && here.status !== 'started' && !isEarlierRound(here)) return false;
  const c = (await claimed(owner)).get(programId);
  return !(c && (c.held || (c.by !== ctx.installationId && Date.parse(c.since) > ctx.now.getTime() - CLAIM_HOURS * 3_600_000)));
}

/** L41-3 (v6.1.19): the rules a program's verdict still asks when they are all it asks; else none. Pure. */
function rulesOnlyGap(row: ProgramRowOf, facts: Parameters<typeof evaluate>[1], done: Set<string>, now: Date): { item: string; what: string }[] {
  const v = evaluate(row, facts, done, now);
  if (v.status !== 'gap' || v.gaps.length === 0 || !v.gaps.every((g) => g.kind === 'rule')) return [];
  // L46-8 (v6.1.20): a rule is offered only when its keywords hit the project or it has none.
  if (unlikely(row, facts, v.gaps)) return [];
  return v.gaps.map((g) => ({ item: g.item, what: g.what }));
}

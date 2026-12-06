/**
 * Eligibility and gaps: a project's repo facts against a program's eligibility items. Each unmet
 * item is a gap with its effort and whether the agent can do it. Pure: no I/O, time only via `now`.
 */
import { createHash } from 'node:crypto';
import { integrationDocs, integrationLabel } from '../v6/integrations';
import { CHAIN_REGISTRY, chainName } from './chains';
import { categoryOf, eligibilityOf, ruleNotes, type EligibilityItem, type EligibilityKind } from './program-file';
import { closedAt, isOpenAt, type ProgramRow } from './programs';
import type { RepoFacts } from './repo-facts';

/**
 * A rule (v6.1.6, R18a) is a confirmation gap: EarnKit cannot check it, so the builder confirms it once
 * (track gap_done with its item). It never counts toward MAX_GAPS or the weeks refusal.
 */
export type GapKind = EligibilityKind;
export type Effort = 'minutes' | 'hours' | 'days' | 'weeks';
export type Gap = {
  /** 'tier': the program's min_tier is above the project's tier (set by find, never by evaluate). */
  kind: GapKind | 'tier' | 'repo';
  item: string;
  what: string;
  effort: Effort;
  agent_can: boolean;
  /** v6.1.14 (L1f-1, L1f-3): the step that closes the gap, said after "First:" on its line and in the closing. */
  setup?: string;
  /** L38-27 (v6.1.18 Task 11): the change EarnKit makes on "do", when it is not `what` ("add an MIT license file"). */
  do?: string;
  details?: { chain?: string; rpc?: string | null; explorer?: string | null; docs?: string | null; tier?: string; min_tier?: string };
};
export type Verdict = {
  program_id: string;
  status: 'ready' | 'gap' | 'no';
  gaps: Gap[];
  reason: string | null;
  long_shot: string | null;
  /** The notes of all the program's `rule` items, in file order, confirmed or not. */
  rules: string[];
};

const EFFORT: Record<GapKind, Effort> = {
  builder_codes: 'minutes', live_product: 'hours', chain: 'hours', contract_on: 'hours', demo_video: 'hours',
  feature: 'days', integration: 'days', users: 'weeks', new_work_after: 'weeks', in_person: 'weeks', rule: 'hours',
};
const MAX_GAPS = 2;

/** A rule's item is 'rule:' and the first 8 hex of the sha256 of its note: stable while the note is. */
export const ruleItem = (note: string) => `rule:${createHash('sha256').update(note).digest('hex').slice(0, 8)}`;
export const itemKey = (i: EligibilityItem) => (i.kind === 'rule' ? ruleItem(i.note ?? '') : i.value ? `${i.kind}:${i.value}` : i.kind);
const chainDetails = (chain: string) => {
  const c = CHAIN_REGISTRY[chain];
  return { chain, rpc: c?.rpc ?? null, explorer: c?.explorer ?? null };
};

/** L36-13 (v6.1.18): the demo video gap's words. */
export const DEMO_VIDEO_WHAT = 'a demo video link (a short screen recording of it working)';

/** One item's gap. `testnetOnly` (L1g-7, v6.1.15): the project reports the item's chain on a testnet only, so the
 *  deploy step names its mainnet. */
function gapOf(i: EligibilityItem, testnetOnly = false): Gap {
  const base = { kind: i.kind, item: itemKey(i), effort: EFFORT[i.kind], agent_can: false };
  const v = i.value ?? '';
  switch (i.kind) {
    case 'chain': return { ...base, what: `deploy the contract on ${chainName(v)}${testnetOnly ? ' mainnet' : ''}`, details: chainDetails(v) };
    case 'contract_on': return { ...base, what: `a contract on ${chainName(v)}`, details: chainDetails(v) };
    case 'builder_codes': return { ...base, what: 'add Base Builder Codes to the app', agent_can: true };
    case 'live_product': return { ...base, what: 'put a live link up' };
    // L36-13 (v6.1.18): an action the builder can take today; never a length the program did not state.
    case 'demo_video': return { ...base, what: DEMO_VIDEO_WHAT };
    case 'integration': return { ...base, what: `add ${integrationLabel(v) ?? v}`, agent_can: true, details: { docs: integrationDocs(v) } };
    case 'feature': return { ...base, what: i.note || v || 'a feature the program asks for' };
    case 'rule': return { ...base, what: i.note ?? '' };
    default: return { ...base, what: 'real users first' };
  }
}

/**
 * N-5 (v6.1.9): items the code or the project report settles, so a builder's "done" is re-checked, not taken: the
 * item is noted, and while the read still misses it the find says so once after that program's line. Every other item
 * (a demo video, users, a feature, a rule) is the builder's word and counts done.
 */
const CODE_CHECKED = new Set<string>(['chain', 'contract_on', 'builder_codes', 'live_product', 'integration', 'repo']);
export const codeChecked = (item: string): boolean => CODE_CHECKED.has(item.split(':')[0]);

/** What the read looked for, as a thing ("the contract on Base"), for each code-checked gap the builder marked done. Pure. */
export function lookedAgain(gaps: Gap[], done: Set<string>): string[] {
  return gaps.filter((g) => codeChecked(g.kind) && done.has(g.item)).map((g) => {
    const chain = chainName(g.details?.chain ?? '');
    switch (g.kind) {
      case 'chain': return `the contract on ${chain}`;
      case 'contract_on': return `a contract on ${chain}`;
      case 'builder_codes': return 'Base Builder Codes in the app';
      case 'live_product': return 'a live link';
      // Task 2 review minor (v6.1.18): the gap's own words, so an open source program reads "code in a public repo".
      case 'repo': return g.what;
      default: return g.what.replace(/^add /, '');
    }
  });
}

const date = (s: string) => s.slice(0, 10);
/** O3 (v6.1.10): a new-work program with no first-commit date: a question only the builder answers, in minutes. */
const startedQuestion = (i: EligibilityItem): Gap => ({ kind: 'new_work_after', item: itemKey(i), what: 'tell me when you started this', effort: 'minutes', agent_can: false });
/** T3-R1 (v6.1.13): code in a repo, the step a needs_repo grant for existing code is from an idea or an empty repo. */
export const NEEDS_CODE: Gap = { kind: 'repo', item: 'repo', what: 'code in a repo', effort: 'days', agent_can: false };
/** L18-2 (v6.1.18): the same step for an open source program: the code goes in a public repo. */
export const NEEDS_PUBLIC_CODE: Gap = { kind: 'repo', item: 'repo', what: 'code in a public repo', effort: 'days', agent_can: false };
/** L1f-1 (v6.1.14): an open source program and a private repo: the repo made public, re-checked by the next report or read. */
export const PUBLIC_REPO: Gap = { kind: 'repo', item: 'repo:public', what: 'a public repo', setup: 'make the repo public', effort: 'minutes', agent_can: false };
/** L1f-3 (v6.1.14): an archived repo, for a program that wants the code or its users: the live repo, never the users question.
 *  L38-9 (v6.1.18): the gap names what is missing, a live repo. v6.1.24: the what and setup say the repo is archived. */
export const ARCHIVED_REPO: Gap = { kind: 'repo', item: 'repo:archived', what: 'a live repo (yours is archived)', setup: 'tell me the active repo', effort: 'minutes', agent_can: false };
/** L46-10 (v6.1.22, ruling 2): an audit program and a project on a chain with no contract read, reported or named: the
 *  address is the step, re-checked by the next find (the agent passes it in project.chains[].contract). */
export const CONTRACT_ADDRESS: Gap = { kind: 'repo', item: 'repo:contract', what: 'a contract address', setup: 'tell me the contract address', effort: 'minutes', agent_can: false };
/** L38-27 (v6.1.18 Task 11): a license rule and a repo read that found no license file: EarnKit adds one on "do". */
export const LICENSE_FILE: Gap = {
  kind: 'feature', item: 'feature:license', what: 'a license file', do: 'add an MIT license file', effort: 'minutes', agent_can: true,
  details: { docs: 'https://choosealicense.com/licenses/mit/' },
};
/**
 * L38-27: the SPDX ids GitHub reports for common OSI-approved licenses (GitHub reports `GPL-3.0`, `LGPL-2.1`,
 * `AGPL-3.0` without `-only`; the `-only` and `-or-later` spellings are kept for safety).
 */
// Fix round 1 (I1): CC0-1.0 is not OSI-approved, so it reads as unknown and the rule question stays.
const OSI = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'GPL-2.0', 'GPL-3.0', 'LGPL-2.1', 'LGPL-3.0', 'AGPL-3.0', 'MPL-2.0', 'ISC', 'Unlicense', 'EPL-2.0', '0BSD']);
const osiId = (id: string) => OSI.has(id.replace(/-(only|or-later)$/, ''));
/** L38-27: what the read says of a license rule: an OSI license, no license file, or nothing to go on (not read, or a
 *  license GitHub does not recognize or that is not on the list). Pure. */
export const licenseRead = (facts: Pick<RepoFacts, 'license'>): 'osi' | 'none' | 'unknown' =>
  facts.license === null ? 'none' : typeof facts.license === 'string' && osiId(facts.license) ? 'osi' : 'unknown';
/** Users not reported: a question only the builder answers, not weeks of work. L38-4 (v6.1.18): `real users`, the one
 *  wording of the users gap. */
const USERS_UNKNOWN: Gap = { kind: 'users', item: 'users', what: 'real users', effort: 'hours', agent_can: false };

/**
 * B20d (v6.1.9, fix round 2): whether the project exists for the users question: a repo read that holds code (not
 * empty), a live link, a private repo, a public repo on another code host (EarnKit reads GitHub only; I1, v6.1.15 fix
 * round 1), or a repo whose read was paused for the day or passed its time budget (L26-8) (the repo likely exists; the builder's word stands, marked as
 * reported), or a contract on a mainnet (reported or read; v6.1.9 final I4). A repo
 * link that was not read (a 404, a failed read), an empty repo or no repo at all is not. Pure.
 */
export const exists = (facts: RepoFacts): boolean => {
  const notes = facts.notes ?? [];
  if (facts.live_url) return true;
  if (facts.contracts.some((c) => facts.chains.some((x) => x.chain === c.chain && x.mainnet))) return true;
  if (notes.includes('private') || notes.includes('paused') || notes.includes('slow') || notes.includes('other_host')) return true;
  return facts.public && !facts.as_reported && !notes.includes('empty');
};

/** Gaps that are all rules to confirm (R18a): one answer away, no change to make. False for none. Pure. */
export const rulesOnly = (gaps: Gap[]): boolean => gaps.length > 0 && gaps.every((g) => g.kind === 'rule');

/** A hackathon for the odds (v6.1.8, 3.3): a prize pool, or a reward paid in prizes. Pure. */
const prizes = (p: ProgramRow['file']) => p.pool_usd != null || /\bprizes?\b/i.test(p.reward);

/** L1e-6 (v6.1.13): a program that funds code already written: existing work allowed, not a hackathon, not in person. Pure. */
export const forExistingCode = (p: ProgramRow['file']): boolean => p.existing_work === 'allowed' && categoryOf(p) !== 'hackathon' && !p.in_person;

/**
 * The repo steps a program asks of these facts, in order (v6.1.18.1: one source for `evaluate` and track's `openRules`).
 * L1e-6 / L16-8 / L18-2: code in a repo (public for an open source program) for a project with no repo link, or a repo
 * the read found empty on any program that needs a repo (L1m-5, v6.1.22: hackathons and events too). L1f-1 (v6.1.14): an open source program is never ready for a
 * private repo (reported private, or a link not read for being private): its step is making the repo public. L1f-3
 * (v6.1.14): an archived repo, for a program that wants the code or its users: the archive is the gap, and the users
 * question waits for the live repo. Pure.
 */
export function repoGaps(p: ProgramRow['file'], facts: RepoFacts): Gap[] {
  const notes = facts.notes ?? [];
  const out: Gap[] = [];
  if (p.needs_repo && !facts.private && !facts.repo_url) out.push(p.open_source ? NEEDS_PUBLIC_CODE : NEEDS_CODE);
  else if (p.needs_repo && !facts.private && notes.includes('empty')) out.push(NEEDS_CODE);
  if (p.open_source && (facts.private || notes.includes('private'))) out.push(PUBLIC_REPO);
  if (notes.includes('archived') && (p.needs_repo === true || p.min_tier === 'used' || eligibilityOf(p).some((i) => i.kind === 'users'))) out.push(ARCHIVED_REPO);
  return out;
}

/** The program against the facts: ready, a short list of gaps, or no. `done` holds items the builder says are done. */
export function evaluate(program: ProgramRow, facts: RepoFacts, done: Set<string>, now: Date): Verdict {
  const p = program.file;
  const long_shot =
    p.tag === 'long shot' ? (prizes(p) ? 'few prizes for many entries' : 'many apply, few are taken')
    : categoryOf(p) === 'investment' && p.max_award_usd == null ? 'an investment program with no stated amount'
    : null;
  // B20b (v6.1.8): the tier bars are onchain evidence, so a project with no chain is never gated by one; its `used`
  // bar becomes the users question (the program's own users item, else an implied one, confirmed by a yes).
  const own = eligibilityOf(p);
  const items: EligibilityItem[] = p.min_tier === 'used' && facts.chains.length === 0 && !own.some((i) => i.kind === 'users')
    ? [...own, { kind: 'users' } as EligibilityItem]
    : own;
  const rules = ruleNotes(p);
  const out = (status: Verdict['status'], gaps: Gap[], reason: string | null): Verdict => ({ program_id: program.id, status, gaps, reason, long_shot, rules });

  // L23-2 (v6.1.16): the one open test, from the clock.
  // L35-19 (v6.1.17): an active program before its start is not open yet, never "closed".
  if (!isOpenAt(p, now)) return out('no', [], p.status === 'active' && closedAt(p, now) ? 'closed' : 'not open');
  // C54 (v6.1.8): a project with no chain reported and none in its code is not one change from a contract program.
  const onchain = items.find((i) => i.kind === 'chain' || i.kind === 'contract_on');
  if (onchain && facts.chains.length === 0) return out('no', [], `needs a contract on ${chainName(onchain.value ?? '')}`);
  // B20c (v6.1.9): a program that wants used software (a used bar or a users item) asks only a project that exists.
  // L1g-6 (v6.1.15): when the builder said real people use it, what is missing is something to read.
  if ((p.min_tier === 'used' || own.some((i) => i.kind === 'users')) && !exists(facts))
    return out('no', [], facts.users === true ? 'needs code in a repo or a live link' : 'needs a product people use');
  const gaps: Gap[] = [];
  // L1e-6 (v6.1.13, fix round 1 T3-R1): a grant for existing code (needs_repo, existing work welcome, not a hackathon or
  // an event) is one step from a project with no code to show (no repo link, or a repo the read found
  // empty; L1m-5, v6.1.22: an empty repo is the code step on hackathons and events too): code in a repo, a real change competing in the ordinary step slots. The read settles it.
  // L16-8 (v6.1.16): a live site never clears it; only a repo with code does. A repo reported private is a repo: its
  // step is making it public (L1f-1), and the read settles the code then.
  // L18-2 (v6.1.18): a program that needs a repo (any category) and a project with no repo link: the code is the step,
  // in a public repo when the program is open source (never also a rule to confirm). The empty-repo rule keeps its test.
  gaps.push(...repoGaps(p, facts));
  const archived = gaps.includes(ARCHIVED_REPO);
  let inPerson = false;
  // L46-10 (v6.1.22): an audit program on a chain with no smart contracts read; the address step is decided after the
  // items, so their order in the file never matters (Task 4 review minor 2).
  let needsAddress = false;
  const chainItems = items.filter((i) => i.kind === 'chain');
  const mainnets = new Set(facts.chains.filter((c) => c.mainnet).map((c) => c.chain));
  if (chainItems.length > 0 && !chainItems.some((i) => mainnets.has(i.value ?? ''))) {
    const v = chainItems[0].value ?? '';
    gaps.push(gapOf(chainItems[0], facts.chains.some((c) => c.chain === v && !c.mainnet)));
  }

  for (const i of items) {
    const v = i.value ?? '';
    switch (i.kind) {
      case 'chain': break;
      case 'live_product': if (!facts.live_url) gaps.push(gapOf(i)); break;
      case 'contract_on': if (!facts.contracts.some((c) => c.chain === v) || !mainnets.has(v)) gaps.push(gapOf(i)); break;
      case 'integration': if (!facts.integrations.includes(v)) gaps.push(gapOf(i)); break;
      case 'builder_codes': if (!facts.builder_codes) gaps.push(gapOf(i)); break;
      case 'users':
        if (facts.users === false) gaps.push(gapOf(i));
        else if (facts.users !== true && !done.has(itemKey(i)) && !archived) gaps.push(USERS_UNKNOWN);
        break;
      case 'new_work_after': {
        // O3 (v6.1.10): no first-commit date is a question, not a refusal; the builder's word (gap_done) settles it.
        const first = facts.first_commit_at ? Date.parse(facts.first_commit_at) : NaN;
        if (Number.isNaN(first)) {
          if (!done.has(itemKey(i))) gaps.push(startedQuestion(i));
        } else if (!(first >= Date.parse(v))) return out('no', [], `needs work started after ${date(v)}`);
        break;
      }
      case 'in_person': inPerson = true; break;
      case 'rule': {
        // L46-10 (v6.1.22): an audit program for a project with no smart contracts: a no with no chain at all, whatever
        // was confirmed; on a chain, the contract address is the one step and the rule waits for it (ruling 2).
        // L1n-9 (v6.1.23): on a chain with no address read or reported, the address is asked whatever the words say.
        if (i.check === 'contracts' && facts.contracts.length === 0) {
          if (facts.chains.length > 0) {
            needsAddress = true;
            break;
          }
          if (!hasContracts(facts)) return out('no', [], 'needs smart contracts to audit');
        }
        if (done.has(itemKey(i))) break;
        // L38-27 (v6.1.18 Task 11): a license rule the read settles: an OSI license confirms it; no license file is
        // the license file gap (once, and closed by its own done); anything else keeps the question. An archived repo's
        // license is not the live repo's: its step is the live repo, then the read.
        // v6.1.18 merge: with no code yet (the L18-2 code step), the read has nothing to settle and the license is never
        // a rule to confirm: the code step comes first, then the read.
        // v6.1.18.1: the same for any repo step (a public repo, code, a live repo): that step first, then the read.
        if (i.check === 'license' && gaps.some((g) => g.kind === 'repo')) break;
        // v6.1.20 review I3: a license the read did not see (paused, slow, unread, another host) is unknown, and unknown
        // is no rule to confirm: the program asks its other steps (the users question) and the next read settles it.
        if (i.check === 'license' && facts.license === undefined && !(facts.notes ?? []).includes('archived')) break;
        const read = i.check === 'license' && !(facts.notes ?? []).includes('archived') ? licenseRead(facts) : 'unknown';
        if (read === 'osi') break;
        if (read === 'none') {
          if (!done.has(LICENSE_FILE.item) && !gaps.includes(LICENSE_FILE)) gaps.push(LICENSE_FILE);
          break;
        }
        gaps.push(gapOf(i));
        break;
      }
      // L36-13 (v6.1.18): a demo link passed with the project settles the demo video.
      case 'demo_video': if (!facts.demo_url && !done.has(itemKey(i))) gaps.push(gapOf(i)); break;
      case 'feature': if (!done.has(itemKey(i))) gaps.push(gapOf(i)); break;
    }
  }

  // A contract still to deploy on the program's chain gives the address: that step alone is asked.
  // L1n-9 (v6.1.23): it is the row's first step, so the address is what the row and the closing ask.
  if (needsAddress && !gaps.some((g) => g.kind === 'chain' || g.kind === 'contract_on')) gaps.unshift(CONTRACT_ADDRESS);
  const reason = inPerson ? 'in person' : null;
  if (gaps.length === 0) return out('ready', [], reason);
  // Real gaps first, then the rules to confirm; only the real ones count toward the limits.
  const real = gaps.filter((g) => g.kind !== 'rule');
  const ordered = [...real, ...gaps.filter((g) => g.kind === 'rule')];
  // O3 (v6.1.10): the started question is asked, never a reason to refuse: it counts toward neither limit.
  // L18-2 (v6.1.18): the code step of a program for new work (a hackathon, an event) is the entry itself, so it counts
  // toward neither limit either; for a grant for existing code it stays a real change in the ordinary slots (T3-R1).
  const work = real.filter((g) => !(g.kind === 'new_work_after' && g.effort === 'minutes') && !(g.kind === 'repo' && g.item === 'repo' && !forExistingCode(p)));
  if (work.length > MAX_GAPS || work.some((g) => g.effort === 'weeks')) {
    return out('no', ordered, `needs ${work.map((g) => g.what).join(', ')}`);
  }
  return out('gap', ordered, reason);
}

/** Text as prose (C3, v6.1.13): links (http, https, www), fenced code blocks and inline code removed. Pure. */
export const proseOf = (text: string): string =>
  text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ');
/** An identifier, not a word of prose (L12-2, v6.1.14): a token holding `-`, `/`, `.` or `_`, or letters mixed with
 *  digits (`quest-cli`, `src/quest`, `quest.js`, `quest2`). Pure. */
const identifier = (t: string): boolean => /[-/._]/.test(t) || (/\p{L}/u.test(t) && /\p{N}/u.test(t));
/** A prose compound (fix round 1, T7-F5): letter-only parts joined by `-` or `/` where a part written with a capital
 *  is one of `keep` (`AR/VR`, `VR-ready`, `Uniswap-based`); a package name in lower case (`quest-cli`) is none. Pure. */
const compound = (core: string, keep: ReadonlySet<string>): boolean => {
  const parts = core.split(/[-/]/);
  return parts.length > 1 && parts.every((x) => /^\p{L}+$/u.test(x)) && parts.some((x) => /\p{Lu}/u.test(x) && keep.has(x.toLowerCase()));
};
/**
 * Prose with its identifiers dropped (L12-2, v6.1.14): each whitespace token, its outer punctuation aside, that reads as
 * an identifier is left out, unless the token (a hyphen as a space) is itself one of `keep` (the program's keywords and
 * their words), so `mini-app`, `web3`, `team1` and `v4` stay as prose while `npm i quest-cli` names no Quest, or is a
 * prose compound naming one (`compound`, T7-F5). Pure.
 */
export const wordsOf = (text: string, keep: ReadonlySet<string>): string =>
  text.split(/\s+/).filter((tok) => {
    const raw = tok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const core = raw.toLowerCase();
    return !identifier(core) || keep.has(core.replace(/-/g, ' ')) || compound(raw, keep);
  }).join(' ');
/** What the project says about itself, lower-cased: its name, description and README excerpt as prose (links, code and
 *  identifiers dropped, L12-2), its topics (L1c-2), and its own chains, reported and read, by slug and name (T3-R3,
 *  v6.1.13: a project on Avalanche names Avalanche). `keep`: the keywords and their words an identifier may be. Pure. */
const projectWords = (facts: RepoFacts, keep: ReadonlySet<string>): string =>
  [...[facts.name, facts.description, facts.readme_excerpt ?? ''].map((t) => wordsOf(proseOf(t), keep)), ...(facts.topics ?? []),
    ...facts.chains.flatMap((c) => [c.chain, chainName(c.chain)])].join('\n').toLowerCase();
/** A hyphen reads as a space on both sides, so `mini app` matches "mini-app" (v6.1.10 final). Pure. */
const unhyphen = (s: string): string => s.replace(/-/g, ' ');
/** Whether `text` holds `phrase` as a whole word or phrase (letters and digits on neither side), any case. Pure. */
export const names = (text: string, phrase: string): boolean =>
  new RegExp(`(?<![\\p{L}\\p{N}])${unhyphen(phrase.toLowerCase()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(unhyphen(text.toLowerCase()));

/** L46-10 (v6.1.22): the words that name smart contracts in a project's own words (whole words, lower-cased). L1n-3
 *  (v6.1.23): `protocol` left the list (the AT Protocol is no contract). */
const CONTRACT_WORDS = ['contract', 'contracts', 'smart contract', 'solidity', 'vyper', 'hook'];
/** L46-10 (v6.1.22): whether the project has smart contracts: one read or reported (find merges reported addresses into
 *  `contracts`), or its own name or description names one of CONTRACT_WORDS. L1n-3 (v6.1.23): never the README excerpt
 *  or the topics (every React README says "hook"). Pure. */
export const hasContracts = (facts: RepoFacts): boolean => {
  if (facts.contracts.length > 0) return true;
  const own = [facts.name, facts.description].map((t) => wordsOf(proseOf(t), new Set())).join('\n');
  return CONTRACT_WORDS.some((w) => names(own, w));
};

/**
 * L1c-2 (v6.1.10): whether the program's rule is unlikely to be the project's. True when a rule still to confirm (in
 * `gaps`) carries keywords and the project names none of the program's keywords in its name, description, README
 * excerpt or topics; such a program shows only in the full list. A program whose rules carry no keywords (a person or
 * licence rule), or whose keyword rules are all confirmed, is never unlikely. Pure.
 */
export function unlikely(program: ProgramRow, facts: RepoFacts, gaps: Gap[]): boolean {
  return keywordsNamed(program, facts, gaps) === false;
}

/** N1 (v6.1.12): a rule still to confirm carries keywords and the project names one of the program's keywords: the
 *  rule is likely the project's, so the program competes for a slot like a rule-free one (rank.ts). Pure. */
export const keywordHit = (program: ProgramRow, facts: RepoFacts, gaps: Gap[]): boolean => keywordsNamed(program, facts, gaps) === true;

/**
 * v3.9.2 (`apply_ready`, dogfood 2026-12-06): a loose fit: the program's rules carry keywords and the project names
 * none of them, whether the rule was confirmed or not (a yes to a rule is no topic match: a game hackathon read ready
 * for EarnKit). Pure.
 */
export const looseFit = (program: ProgramRow, facts: RepoFacts): boolean =>
  keywordsNamed(program, facts, eligibilityOf(program.file).filter((i) => i.kind === 'rule').map((i) => ({ kind: 'rule', item: itemKey(i) }) as Gap)) === false;

/** null when no rule still to confirm carries keywords; else whether the project names one of the program's keywords. Pure. */
function keywordsNamed(program: ProgramRow, facts: RepoFacts, gaps: Gap[]): boolean | null {
  const pending = new Set(gaps.filter((g) => g.kind === 'rule').map((g) => g.item));
  const items = eligibilityOf(program.file).filter((i) => i.kind === 'rule');
  if (!items.some((i) => (i.keywords?.length ?? 0) > 0 && pending.has(itemKey(i)))) return null;
  const keywords = items.flatMap((i) => i.keywords ?? []);
  const keep = new Set(keywords.flatMap((k) => { const w = unhyphen(k.toLowerCase()); return [w, ...w.split(' ')]; }));
  const text = projectWords(facts, keep);
  return keywords.some((k) => names(text, k));
}

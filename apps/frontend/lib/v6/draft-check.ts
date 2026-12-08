/**
 * v3.8 E11 (plan item 7, cutover A8): the draft check. Deterministic, no LLM: it reads a draft's fields against the
 * program's form and the builder's record and lists what does not hold.
 *
 * - Length and required fields: each form field's `max_chars` and `guidance.limit_words`; a required text field left
 *   empty; a key the form does not have.
 * - Unsupported numbers and links: every number and every link in the draft must be one the record (or a proof link,
 *   or the program's own page) holds; otherwise it is listed as unsupported.
 * - Filler: a fixed phrase list, and em dashes (the style contract).
 * - Program-specific: the program's name, organizer or one of its criteria terms appears somewhere in the draft.
 * - Traction labels: each supported number is `verified` when EarnKit's own usage line (`last_tier.usage`, read from
 *   public evidence) holds it, else `builder_stated`.
 * - `policy.never_claim`: a phrase the builder never claims, found in the draft.
 * - v3.8 G-B N: a claim a record fact contradicts (`contradicts_record`: where the builder lives, their name, the stage,
 *   the amount raised, the team's size; draft-facts.ts). Supported without being traction: an X or Telegram link of a
 *   record handle or of the project's or company's own account; numbers by the v3.9.5 rule below.
 *
 * - v3.9 proof-first (`proof_first` on): a first-person traction or team claim with no proof item that holds it
 *   (`unproven_claim`, draft-facts.ts); a number a proof item holds is labelled by how it is known, with its link; and
 *   `proof` lists the record's proof in `proofOrder`, each marked `used` when the draft cites its figure or link.
 *
 * - v3.9.4 (`generic`): a private or pending program has no rules and no checked name, so `program_not_named` is not
 *   raised, nor (with no form) `unknown_field` and `missing`; every other check runs unchanged (the program's page and the
 *   builder's own reward count as the program's, never as traction).
 *
 * - v3.9.5: one number rule (draft-numbers.ts): every number passes for a named rule (the form's option or question
 *   text, the team count, an ask in range, an identity fact the builder states, a year, a choice-like answer, a proof
 *   or record fact, the program's figure) or is flagged with its `rule` and `reason`; `accepted` lists each pass. Record
 *   facts no longer include EarnKit's stamps. A generic program with fields read from its live form gets
 *   `unknown_field` and `missing` against them (`live_form`), unless the read was partial (`complete: false`).
 *
 * Honest limit: it catches unsupported numbers and links, length, the listed phrases and the contradictions it can
 * place. It cannot tell whether a sentence of prose is true.
 */
import { createHash } from 'node:crypto';
import type { Program } from '../v5/program-file';
import type { BuilderRecord } from './record';
import { flagOn } from '../v5/flags';
import { contradictions, isAskField, ownHandles, ownLink, statedRanges, unprovenClaims } from './draft-facts';
import { proofOrder, type HowKnown, type ProofKind } from './proof';
import {
  ACCEPTED_MAX, NUMBER_REASON, NUM_RE, URL_RE, classifyNumber, dashes, dropCodes, dropDates, fieldRule, numberValue, numbersIn, recordFacts,
  type AcceptedNumber, type FlagRule, type IdentityRule, type TractionClaim,
} from './draft-numbers';

export { numberValue };
export type { AcceptedNumber };

export type DraftProblem = {
  kind: 'missing' | 'too_long' | 'too_many_words' | 'unknown_field' | 'unsupported_number' | 'unsupported_link' | 'filler' | 'program_not_named' | 'never_claim' | 'contradicts_record' | 'unproven_claim';
  field?: string;
  detail: string;
  /** v3.8 G-B N, `contradicts_record` only: the record's path and its value the claim contradicts. */
  record_field?: string;
  record_fact?: string;
  /** v3.9 proof-first, `unproven_claim` only: the kind of proof the claim needs. */
  proof_kind?: ProofKind;
  /** v3.9.5, `unsupported_number` only: the rule that flagged it, the traction it reads as, and why (draft-numbers.ts). */
  rule?: FlagRule;
  claim?: TractionClaim;
  reason?: string;
};
/**
 * v3.9 proof-first: a number a proof item holds is labelled by how it is known, with its link and id. v3.9.5: an
 * identity fact the builder states (ownership, a raise, a visa, a date, the team, a contact) is `builder_stated` with
 * `kind: identity_fact` and its `rule`: no proof asked, never verified.
 */
export type TractionLabel = { field: string; value: string; label: HowKnown | 'verified'; source_url?: string; proof_id?: string; kind?: 'identity_fact'; rule?: IdentityRule };
export type DraftProof = { id: string; kind: ProofKind; claim: string; source_url?: string; how_known: HowKnown; used: boolean };
/** v3.9.5: `accepted` lists each number a rule passed (at most ACCEPTED_MAX; `accepted_more` counts the rest). */
export type DraftCheck = {
  pass: boolean; problems: DraftProblem[]; traction: TractionLabel[]; hash: string; checked_at: string; proof?: DraftProof[];
  accepted?: AcceptedNumber[]; accepted_more?: number;
};

/** Phrases a judge reads as filler (lower case). */
export const FILLER = [
  'revolutionize', 'revolutionary', 'game-changer', 'game changer', 'cutting-edge', 'cutting edge', 'seamless', 'seamlessly',
  'leverage', 'synergy', 'paradigm shift', 'best-in-class', 'world-class', 'next-generation', 'unlock the power',
  "in today's fast-paced", 'in today’s fast-paced', 'delve', 'harness the power', 'groundbreaking', 'state-of-the-art',
] as const;

/** The draft's fields as hashed: keys sorted, each value trimmed. The same draft always hashes the same. Pure. */
export function draftHash(fields: Record<string, string>): string {
  const canon = Object.keys(fields).sort().map((k) => [k, fields[k].trim()]);
  return createHash('sha256').update(JSON.stringify(canon)).digest('hex');
}

/** A link compared without scheme case, a trailing slash, query or fragment. Pure. */
export const normLink = (u: string): string => u.trim().replace(/[.,;:!?]+$/, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase().replace(/^http:/, 'https:');

/** Every string and number leaf of a value. Pure. */
function leaves(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'number' && Number.isFinite(v)) out.push(String(v));
  else if (Array.isArray(v)) for (const x of v) leaves(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) leaves(x, out);
  return out;
}

/** The program's words a draft can name it by: title and short title, organizer, chains, preferred integrations. */
function programTerms(p: Program): string[] {
  const words = [p.title, p.short_title, p.organizer, ...p.chains, ...p.prefers].filter((x): x is string => !!x);
  return words.map((w) => w.toLowerCase().trim()).filter((w) => w.length >= 3);
}

/** What the check reads beside the draft. */
export type CheckOptions = {
  proof_links?: string[];
  now: Date;
  login?: string | null;
  /**
   * v3.9.4: a private or pending program: `program_not_named` is never raised. v3.9.5: `unknown_field` and `missing`
   * are raised only when the program has fields (read from the live form), never on a formless program.
   */
  generic?: boolean;
  /**
   * v3.9.5: the options the agent saw, per key; read only on a generic check for a key the program has no field for
   * (review B2: never over a catalog or live-form field), only its choice-shaped options, and only as a whole-answer
   * match (`option_text`, source `agent`) after the traction rule; never "a number inside an option". Not hashed.
   */
  field_options?: Record<string, string[]>;
  /**
   * v3.9.5: the program's fields were read from its live form at `read_at`, not taken from EarnKit's catalog. Review
   * S6: `complete: false` when the read is partial (a widget type skipped, an unlabelled control, the 60-field cap):
   * then no `unknown_field` or `missing` is raised against it, only the option, type and length checks.
   */
  live_form?: { read_at: string; complete: boolean };
};

/**
 * Checks `fields` (form key to draft text) for `program` against `record`, the builder's `proof_links`, and the
 * program's own links. `pass` when nothing is listed. Pure.
 */
export function checkDraft(program: Program, fields: Record<string, string>, record: BuilderRecord, o: CheckOptions): DraftCheck {
  const problems: DraftProblem[] = [];
  const form = new Map(program.submission_requirements.map((r) => [r.key, r]));
  // v3.9.5: a generic program's form exists only when it was read from the live form; a partial read (review S6) is
  // never the whole form, so a key or a required field it lacks says nothing.
  const formless = (o.generic === true && form.size === 0) || o.live_form?.complete === false;
  for (const [key, text] of Object.entries(fields)) {
    const r = form.get(key);
    if (!r) {
      if (!formless) problems.push({ kind: 'unknown_field', field: key, detail: o.live_form ? `${key} is not a field on the live form read at ${o.live_form.read_at}` : `${key} is not a field on this form` });
      continue;
    }
    if (r.max_chars !== undefined && text.trim().length > r.max_chars)
      problems.push({ kind: 'too_long', field: key, detail: `${text.trim().length} characters, the form takes ${r.max_chars}` });
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    if (r.guidance?.limit_words !== undefined && words > r.guidance.limit_words)
      problems.push({ kind: 'too_many_words', field: key, detail: `${words} words, the form takes ${r.guidance.limit_words}` });
  }
  // Review S1: a live form's label is the page's text, so its detail names the derived key, never the label.
  if (!formless)
    for (const r of program.submission_requirements)
      if (r.required && r.type !== 'file' && !(fields[r.key] ?? '').trim())
        problems.push({ kind: 'missing', field: r.key, detail: o.live_form ? `${r.key} is required on the live form read at ${o.live_form.read_at}` : `${r.label} is required` });

  const recordLeaves = leaves(record);
  const verifiedText = record.projects.map((p) => p.last_tier?.usage ?? '').join(' ');
  // v3.9.5: record facts only, never EarnKit's own stamps (a set_at's digits once passed a draft's 44 and 5%).
  const known = recordFacts(record);
  const verified = new Set(numbersIn(verifiedText));
  // v3.8 G-B G: the program's own figures (its name's edition, its reward, its summary) are supported but are not the
  // builder's traction, and a number inside the program's name ("soonami Venturethon 11") is never read at all.
  const programFigures = new Set(numbersIn([program.reward, program.summary].join(' ')));
  const programText = [program.title, program.description, program.reward, program.summary,
    ...program.submission_requirements.flatMap((r) => [r.label, r.description, r.guidance?.pattern])].filter((x): x is string => !!x).join(' ');
  const own = ownHandles(record, o.login);
  // The builder's own names, for whose raise a funding sentence states (`raiseIsOurs`).
  const ours = [record.company.name, ...record.projects.flatMap((p) => [p.name, p.id])].filter((x): x is string => !!x).map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, '')).filter((x) => x.length >= 3);
  const teamCount = record.team.length > 0 ? record.team.length : 1;
  const askCap = record.policy.max_ask_usd ?? Number.POSITIVE_INFINITY;
  const names = [program.title, program.short_title].filter((x): x is string => !!x && /\d/.test(x)).sort((a, b) => b.length - a.length);
  const nameRe = names.length > 0 ? new RegExp(names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi') : null;
  const links = new Set([
    ...recordLeaves.flatMap((s) => [...s.matchAll(URL_RE)].map((m) => normLink(m[0]))),
    ...(o.proof_links ?? []).map(normLink),
    ...[program.source_url, program.submission_url, program.official_url].filter((x): x is string => !!x).map(normLink),
  ]);
  const traction: TractionLabel[] = [];
  const accepted: AcceptedNumber[] = [];
  const proofOn = flagOn('proof_first');
  const proof = proofOn ? proofOrder(record.proof) : [];
  /** The first proof item, in proofOrder, holding the number `v`: its value, or with none, a number in its claim. */
  const proofFor = (v: number) => proof.find((p) => (p.value !== undefined ? p.value === v : numbersIn(p.claim).includes(v)));
  const never = (record.policy.never_claim ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean);
  for (const [key, text] of Object.entries(fields)) {
    for (const m of text.matchAll(URL_RE))
      if (!links.has(normLink(m[0])) && !ownLink(normLink(m[0]), own)) problems.push({ kind: 'unsupported_link', field: key, detail: m[0] });
    // The answer as scanned: URLs, dates, versions, visa codes, phone numbers and the program's name not read.
    const plain = dropCodes(dropDates(text.replace(URL_RE, ' ')));
    const scan = nameRe ? plain.replace(nameRe, ' ') : plain;
    const r = form.get(key);
    // An ask is the builder's choice: inside a range the program states (at least 100, an amount), and their own cap.
    const askRanges = r && isAskField(r) ? statedRanges(dashes(programText)).filter(([, hi]) => hi >= 100) : [];
    const rule = fieldRule(key, text, r, { source: o.live_form ? 'live_form' : 'catalog', generic: o.generic === true, agentOptions: o.field_options?.[key], teamCount, askRanges, askCap });
    for (const m of scan.matchAll(NUM_RE)) {
      const v = numberValue(m[0]);
      if (!Number.isFinite(v)) continue;
      const value = m[0].trim();
      const verdict = classifyNumber(m[0], v, scan, m.index, m.index + m[0].length, rule, ours);
      if ('pass' in verdict) {
        accepted.push({ field: key, value, rule: verdict.pass, ...(verdict.detail ? { detail: verdict.detail } : {}), ...(verdict.source ? { source: verdict.source } : {}) });
        continue;
      }
      if ('identity' in verdict) {
        // The builder's word about themselves (ownership, a raise, a visa, a date): no proof asked, never verified.
        traction.push({ field: key, value, label: 'builder_stated', kind: 'identity_fact', rule: verdict.identity });
        accepted.push({ field: key, value, rule: 'identity_fact', detail: verdict.identity });
        continue;
      }
      const item = !verified.has(v) ? proofFor(v) : undefined;
      if (item) traction.push({ field: key, value, label: item.how_known, ...(item.source_url ? { source_url: item.source_url } : {}), proof_id: item.id });
      else if (known.has(v)) traction.push({ field: key, value, label: verified.has(v) ? 'verified' : 'builder_stated' });
      else if (programFigures.has(v)) accepted.push({ field: key, value, rule: 'program_figure' });
      else if (verdict.claim) problems.push({ kind: 'unsupported_number', field: key, detail: value, rule: 'traction_unproven', claim: verdict.claim, reason: NUMBER_REASON.traction_unproven(verdict.claim) });
      else problems.push({ kind: 'unsupported_number', field: key, detail: value, rule: 'no_context', reason: NUMBER_REASON.no_context });
    }
    const lower = text.toLowerCase();
    for (const f of FILLER) if (lower.includes(f)) problems.push({ kind: 'filler', field: key, detail: f });
    if (text.includes('—')) problems.push({ kind: 'filler', field: key, detail: 'em dash' });
    for (const n of never) if (lower.includes(n)) problems.push({ kind: 'never_claim', field: key, detail: n });
  }
  for (const c of contradictions(fields, form, record))
    problems.push({ kind: 'contradicts_record', field: c.field, detail: `${c.detail}, the record says ${c.record_fact}`, record_field: c.record_field, record_fact: c.record_fact });
  if (proofOn)
    for (const c of unprovenClaims(fields, record.proof))
      problems.push({ kind: 'unproven_claim', field: c.field, detail: `${c.detail} has no ${c.proof_kind.replace(/_/g, ' ')} proof in the record`, proof_kind: c.proof_kind });
  const all = Object.values(fields).join(' ').toLowerCase();
  if (!o.generic && Object.keys(fields).length > 0 && !programTerms(program).some((t) => all.includes(t)))
    problems.push({ kind: 'program_not_named', detail: `name ${program.title}, ${program.organizer} or what it asks for` });
  const draftNumbers = new Set(Object.values(fields).flatMap(numbersIn));
  const draftLinks = new Set(Object.values(fields).flatMap((t) => [...t.matchAll(URL_RE)].map((m) => normLink(m[0]))));
  const cited = proof.map((p) => ({
    id: p.id, kind: p.kind, claim: p.claim, ...(p.source_url ? { source_url: p.source_url } : {}), how_known: p.how_known,
    used: (p.source_url !== undefined && draftLinks.has(normLink(p.source_url))) || traction.some((t) => t.proof_id === p.id) || (p.value !== undefined && draftNumbers.has(p.value)),
  }));
  return {
    pass: problems.length === 0, problems, traction, hash: draftHash(fields), checked_at: o.now.toISOString(),
    ...(accepted.length > 0 ? { accepted: accepted.slice(0, ACCEPTED_MAX) } : {}),
    ...(accepted.length > ACCEPTED_MAX ? { accepted_more: accepted.length - ACCEPTED_MAX } : {}),
    ...(proofOn ? { proof: cited } : {}),
  };
}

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
 *   record handle or of the project's or company's own account, a number in the field's own options, the team count in
 *   a team-size field, a year a record fact or the program's text holds, and an ask inside the program's stated range.
 *
 * - v3.9 proof-first (`proof_first` on): a first-person traction or team claim with no proof item that holds it
 *   (`unproven_claim`, draft-facts.ts); a number a proof item holds is labelled by how it is known, with its link; and
 *   `proof` lists the record's proof in `proofOrder`, each marked `used` when the draft cites its figure or link.
 *
 * - v3.9.4 (`generic`): a private or pending program has no form, no rules and no checked name, so `unknown_field`,
 *   `missing` and `program_not_named` are not raised; every other check runs unchanged (the program's page and the
 *   builder's own reward count as the program's, never as traction).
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

export type DraftProblem = {
  kind: 'missing' | 'too_long' | 'too_many_words' | 'unknown_field' | 'unsupported_number' | 'unsupported_link' | 'filler' | 'program_not_named' | 'never_claim' | 'contradicts_record' | 'unproven_claim';
  field?: string;
  detail: string;
  /** v3.8 G-B N, `contradicts_record` only: the record's path and its value the claim contradicts. */
  record_field?: string;
  record_fact?: string;
  /** v3.9 proof-first, `unproven_claim` only: the kind of proof the claim needs. */
  proof_kind?: ProofKind;
};
/** v3.9 proof-first: a number a proof item holds is labelled by how it is known, with its link and id. */
export type TractionLabel = { field: string; value: string; label: HowKnown | 'verified'; source_url?: string; proof_id?: string };
export type DraftProof = { id: string; kind: ProofKind; claim: string; source_url?: string; how_known: HowKnown; used: boolean };
export type DraftCheck = { pass: boolean; problems: DraftProblem[]; traction: TractionLabel[]; hash: string; checked_at: string; proof?: DraftProof[] };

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

const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
/**
 * A number as written: optional $, digits with commas, decimals, a k/m/b or % suffix. v3.8 G-B N: it ends on a digit,
 * so "2021," reads 2021 (it read "2021," and did not parse, so a number before a comma was never read).
 */
const NUM_RE = /\$?\b\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s?(?:k|m|b|K|M|B)\b|%)?/g;
/** A plain year as written: four digits, 1900 to 2100, no $ or suffix. */
const isYear = (s: string) => /^(?:19\d\d|20\d\d|2100)$/.test(s);
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
/** The day in a written date ("March 10", "10 March", "10th of March"): not a number to support. */
const DAY_RE = new RegExp(String.raw`\b(${MONTH})\s+\d{1,2}(?:st|nd|rd|th)?\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTH})(?=\W|$)`, 'gi');
const dropDays = (text: string) => text.replace(DAY_RE, (_m, a?: string, b?: string) => ` ${a ?? b} `);
/**
 * v3.9.1 (dogfood 2026-12-06): not figures to support. An ISO date ("2026-12-06") reads as its year only, so the year
 * rule applies; a version tied to a name or a v ("Apache-2.0", "GPL-3.0", "CC-BY-4.0", "v2.1", "1.4.2") is dropped.
 */
const ISO_DATE_RE = /\b((?:19|20)\d\d)-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:T[\d:.]+(?:Z|[+-]\d\d:?\d\d)?)?\b/g;
const VERSION_RE = /\b[A-Za-z][A-Za-z.+]*-\d\.\d+(?:\.\d+)*\b(?!\s?%)|\bv\d+(?:\.\d+)+\b(?!\s?%)|\b\d+\.\d+\.\d+\b(?!\s?%)/g;
const dropDates = (text: string) => dropDays(text.replace(ISO_DATE_RE, ' $1 ').replace(VERSION_RE, ' '));
/** Dashes compared as one ("1–10" and "1-10"). */
const dashes = (s: string) => s.replace(/[‐-―−]/g, '-');

/** A link compared without scheme case, a trailing slash, query or fragment. Pure. */
export const normLink = (u: string): string => u.trim().replace(/[.,;:!?]+$/, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase().replace(/^http:/, 'https:');

/** A written number's value: "$5k" 5000, "1,240" 1240, "12%" 12. NaN when it does not read. Pure. */
export function numberValue(s: string): number {
  const m = /^\$?([\d,]*\.?\d+)\s?([kmb%])?$/i.exec(s.trim());
  if (!m) return Number.NaN;
  const base = Number(m[1].replace(/,/g, ''));
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase() as 'k' | 'm' | 'b'] ?? 1;
  return base * mult;
}

/** Every string and number leaf of a value. Pure. */
function leaves(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'number' && Number.isFinite(v)) out.push(String(v));
  else if (Array.isArray(v)) for (const x of v) leaves(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) leaves(x, out);
  return out;
}

/** The numbers a text holds, by value. Pure. */
const numbersIn = (text: string): number[] =>
  [...text.replace(URL_RE, ' ').matchAll(NUM_RE)].map((m) => numberValue(m[0])).filter((n) => Number.isFinite(n));

/** The program's words a draft can name it by: title and short title, organizer, chains, preferred integrations. */
function programTerms(p: Program): string[] {
  const words = [p.title, p.short_title, p.organizer, ...p.chains, ...p.prefers].filter((x): x is string => !!x);
  return words.map((w) => w.toLowerCase().trim()).filter((w) => w.length >= 3);
}

/**
 * Checks `fields` (form key to draft text) for `program` against `record`, the builder's `proof_links`, and the
 * program's own links. `pass` when nothing is listed. Pure.
 */
export function checkDraft(program: Program, fields: Record<string, string>, record: BuilderRecord, o: { proof_links?: string[]; now: Date; login?: string | null; generic?: boolean }): DraftCheck {
  const problems: DraftProblem[] = [];
  const form = new Map(program.submission_requirements.map((r) => [r.key, r]));
  for (const [key, text] of Object.entries(fields)) {
    const r = form.get(key);
    if (!r) {
      if (!o.generic) problems.push({ kind: 'unknown_field', field: key, detail: `${key} is not a field on this form` });
      continue;
    }
    if (r.max_chars !== undefined && text.trim().length > r.max_chars)
      problems.push({ kind: 'too_long', field: key, detail: `${text.trim().length} characters, the form takes ${r.max_chars}` });
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    if (r.guidance?.limit_words !== undefined && words > r.guidance.limit_words)
      problems.push({ kind: 'too_many_words', field: key, detail: `${words} words, the form takes ${r.guidance.limit_words}` });
  }
  for (const r of program.submission_requirements)
    if (r.required && r.type !== 'file' && !(fields[r.key] ?? '').trim()) problems.push({ kind: 'missing', field: r.key, detail: `${r.label} is required` });

  const recordLeaves = leaves(record);
  const verifiedText = record.projects.map((p) => p.last_tier?.usage ?? '').join(' ');
  const known = new Set(recordLeaves.flatMap(numbersIn));
  const verified = new Set(numbersIn(verifiedText));
  // v3.8 G-B G: the program's own figures (its name's edition, its reward, its summary) are supported but are not the
  // builder's traction, and a number inside the program's name ("soonami Venturethon 11") is never read at all.
  const programFigures = new Set(numbersIn([program.reward, program.summary].join(' ')));
  // v3.8 G-B N: a year is supported when a record fact or the program's own text holds it; never traction.
  const programText = [program.title, program.description, program.reward, program.summary,
    ...program.submission_requirements.flatMap((r) => [r.label, r.description, r.guidance?.pattern])].filter((x): x is string => !!x).join(' ');
  const years = new Set([...recordLeaves, programText].flatMap((s) => [...s.matchAll(/\b(?:19|20)\d\d\b|\b2100\b/g)].map((m) => Number(m[0]))));
  const own = ownHandles(record, o.login);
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
  const proofOn = flagOn('proof_first');
  const proof = proofOn ? proofOrder(record.proof) : [];
  /** The first proof item, in proofOrder, holding the number `v`: its value, or with none, a number in its claim. */
  const proofFor = (v: number) => proof.find((p) => (p.value !== undefined ? p.value === v : numbersIn(p.claim).includes(v)));
  const never = (record.policy.never_claim ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean);
  for (const [key, text] of Object.entries(fields)) {
    for (const m of text.matchAll(URL_RE))
      if (!links.has(normLink(m[0])) && !ownLink(normLink(m[0]), own)) problems.push({ kind: 'unsupported_link', field: key, detail: m[0] });
    const plain = dropDates(text.replace(URL_RE, ' '));
    const r = form.get(key);
    const fieldOk = fieldNumbers(r, plain, teamCount);
    // An ask is the builder's choice: inside a range the program states (at least 100, an amount), and their own cap.
    const ranges = r && isAskField(r) ? statedRanges(dashes(programText)).filter(([, hi]) => hi >= 100) : [];
    for (const m of (nameRe ? plain.replace(nameRe, ' ') : plain).matchAll(NUM_RE)) {
      const v = numberValue(m[0]);
      if (!Number.isFinite(v)) continue;
      if (fieldOk.has(v) || (isYear(m[0].trim()) && years.has(v))) continue;
      if (ranges.some(([lo, hi]) => v >= lo && v <= hi) && v <= askCap) continue;
      const item = !verified.has(v) ? proofFor(v) : undefined;
      if (item) traction.push({ field: key, value: m[0].trim(), label: item.how_known, ...(item.source_url ? { source_url: item.source_url } : {}), proof_id: item.id });
      else if (known.has(v)) traction.push({ field: key, value: m[0].trim(), label: verified.has(v) ? 'verified' : 'builder_stated' });
      else if (!programFigures.has(v)) problems.push({ kind: 'unsupported_number', field: key, detail: m[0].trim() });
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
  return { pass: problems.length === 0, problems, traction, hash: draftHash(fields), checked_at: o.now.toISOString(), ...(proofOn ? { proof: cited } : {}) };
}

/**
 * v3.8 G-B N: the numbers a field's answer may hold because the form itself offers them: any number in the field's own
 * options (dashes compared as one), and in a team-size field the team's count (the team listed, else 1, the builder)
 * and both ends of a range in the answer that holds it ("1-10"). Pure.
 */
function fieldNumbers(r: Program['submission_requirements'][number] | undefined, text: string, teamCount: number): Set<number> {
  const ok = new Set<number>();
  if (!r) return ok;
  for (const o of r.options ?? []) for (const n of numbersIn(dashes(o))) ok.add(n);
  if (r.kind === 'team_size') {
    ok.add(teamCount);
    for (const m of dashes(text).matchAll(/\b(\d+)\s*(?:-|to)\s*(\d+)\b/g)) {
      const [lo, hi] = [Number(m[1]), Number(m[2])];
      if (lo <= teamCount && teamCount <= hi) ok.add(lo).add(hi);
    }
  }
  return ok;
}

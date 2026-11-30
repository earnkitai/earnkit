/**
 * v3.9 proof-first (#159, `proof_first`): the proof items of a builder's record. Each item is one piece of traction or
 * team evidence with its link and how EarnKit knows it: `source_checked` (EarnKit read the source itself),
 * `agent_collected` (the builder's own agent read it from their repo or environment) or `builder_stated` (the builder
 * said it). Only EarnKit's own write sets `source_checked`; a patch never does (record.ts). Pure.
 *
 * Design: docs/design-docs-and-implementation-plans/v3.9-proof-first.md.
 */
import { createHash } from 'node:crypto';

export const HOW_KNOWN = ['source_checked', 'agent_collected', 'builder_stated'] as const;
export type HowKnown = (typeof HOW_KNOWN)[number];
/** The kinds in the order a reviewer weighs them: money and use first, then what exists, then the team's work. */
export const PROOF_KINDS = ['revenue', 'users', 'downloads', 'onchain', 'live_site', 'release', 'repo', 'team_work'] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];

export type ProofItem = {
  id: string;
  kind: ProofKind;
  claim: string;
  project_id?: string;
  member?: string;
  value?: number;
  unit?: string;
  as_of?: string;
  source_url?: string;
  how_known: HowKnown;
  set_at: string;
  checked_at?: string;
};

/** The most proof items a record keeps (a record reply stays under its cap with all of them). */
export const MAX_PROOF = 40;

/** An item's id: the same kind, project, member and source (the claim when there is no source) is the same item. Pure. */
export function proofId(p: { kind: string; project_id?: string; member?: string; source_url?: string; claim?: string }): string {
  const key = [p.kind, p.project_id ?? '', p.member ?? '', p.source_url ?? `claim:${(p.claim ?? '').toLowerCase()}`].join('\n');
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/** Items in reading order: how known (checked, collected, stated), then kind as `PROOF_KINDS` lists them. Pure. */
export function proofOrder<T extends Pick<ProofItem, 'how_known' | 'kind'>>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => HOW_KNOWN.indexOf(a.how_known) - HOW_KNOWN.indexOf(b.how_known) || PROOF_KINDS.indexOf(a.kind) - PROOF_KINDS.indexOf(b.kind));
}

/** The items of the given kinds, in `proofOrder`. Pure. */
export const proofOf = <T extends Pick<ProofItem, 'how_known' | 'kind'>>(items: readonly T[], kinds: readonly ProofKind[]): T[] =>
  proofOrder(items.filter((p) => kinds.includes(p.kind)));

/** The words for how an item is known, as a reviewer reads them. */
export const HOW_WORDS: Record<HowKnown, string> = { source_checked: 'source checked', agent_collected: 'collected by the builder\'s agent', builder_stated: 'stated by the builder' };

/** One brief line: "Proof (source checked): 1,240 npm downloads in 30 days, https://...". Pure. */
export const proofLine = (p: ProofItem): string => `Proof (${HOW_WORDS[p.how_known]}): ${p.claim}${p.source_url ? `, ${p.source_url}` : ''}`;

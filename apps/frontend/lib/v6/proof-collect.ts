/**
 * v3.9 proof-first PR3 (#159, `proof_first`): how proof is gathered, at no cost to the builder.
 *
 * - `proofFromEvidence`: EarnKit's own read (find's daily evidence read of the builder's project) as `source_checked`
 *   proof items: the site that loads, GitHub releases and recent commits, the repo's own npm and PyPI downloads (only
 *   a package whose registry links back to the repo, packages.ts), and a counted contract's use with its explorer page.
 *   No contract, no onchain item. Pure.
 * - `collectHints`: for each kind the record holds no proof of, what the builder's own agent can read from the repo and
 *   environment it already has. Never a question for the builder. Pure.
 *
 * Design: docs/design-docs-and-implementation-plans/v3.9-proof-first.md.
 */
import { CHAIN_REGISTRY, chainName, isKnownChain } from '../v5/chains';
import type { Evidence } from './evidence';
import { proofId, type ProofItem, type ProofKind } from './proof';
import { parseProofItem, type BuilderRecord } from './record';

const n = (v: number) => v.toLocaleString('en-US');
const plural = (v: number, one: string) => `${n(v)} ${one}${v === 1 ? '' : 's'}`;

/**
 * The `source_checked` items one evidence read supports for `projectId`, and the kinds that read covered (`read`): a
 * kind whose block was not read keeps its earlier items. Every item is one the record reads (`parseProofItem`). Pure.
 */
export function proofFromEvidence(e: Evidence, projectId: string, now: Date): { items: ProofItem[]; read: ProofKind[] } {
  const at = now.toISOString();
  const read: ProofKind[] = [];
  const items: ProofItem[] = [];
  const add = (kind: ProofKind, claim: string, source_url: string, value?: number, unit?: string) => {
    const base = { kind, claim, project_id: projectId, source_url, ...(value !== undefined ? { value } : {}), ...(unit ? { unit } : {}) };
    const item = parseProofItem({ ...base, id: proofId(base), as_of: at.slice(0, 10), how_known: 'source_checked', set_at: at, checked_at: at });
    if (item) items.push(item);
  };
  if (e.live.url && e.live.url_ok !== null) {
    read.push('live_site');
    if (e.live.url_ok && !e.live.placeholder) add('live_site', `${e.live.domain ?? e.live.url} loads${e.live.title ? `: ${e.live.title}` : ''}`.slice(0, 200), e.live.url);
  }
  if (e.repo && e.code) {
    read.push('release', 'repo');
    const repo = `https://github.com/${e.repo}`;
    if (e.code.releases) add('release', `${plural(e.code.releases, 'release')} on GitHub`, `${repo}/releases`, e.code.releases, 'releases');
    if (e.code.commits_90d) add('repo', `${plural(e.code.commits_90d, 'commit')} in the last 90 days`, repo, e.code.commits_90d, 'commits_90d');
  }
  if (e.packages) {
    read.push('downloads');
    const p = e.packages;
    if (p.npm && p.npm_downloads_30d) add('downloads', `${n(p.npm_downloads_30d)} npm downloads in 30 days`, `https://www.npmjs.com/package/${p.npm}`, p.npm_downloads_30d, 'downloads_30d');
    if (p.pypi && p.pypi_downloads_30d) add('downloads', `${n(p.pypi_downloads_30d)} PyPI downloads in 30 days`, `https://pypi.org/project/${p.pypi}/`, p.pypi_downloads_30d, 'downloads_30d');
  }
  if (e.onchain.length > 0) {
    read.push('onchain');
    for (const c of e.onchain) {
      const explorer = isKnownChain(c.chain) ? CHAIN_REGISTRY[c.chain].explorer : null;
      if (!c.counted || c.mainnet === false || !explorer) continue;
      const url = `${explorer}/address/${c.address}`;
      if (c.senders_30d) add('onchain', `${plural(c.senders_30d, 'distinct sender')} in 30 days on ${chainName(c.chain)}`, url, c.senders_30d, 'senders_30d');
      else if (c.tx_90d) add('onchain', `${plural(c.tx_90d, 'transaction')} in 90 days on ${chainName(c.chain)}`, url, c.tx_90d, 'tx_90d');
    }
  }
  return { items, read };
}

/**
 * EarnKit's items for `projectId` replace its earlier checked items of the kinds this read covered; every other item
 * (other projects, kinds not read, the agent's and the builder's) stays. At most `max` kept, EarnKit's first. Pure.
 */
export function withCheckedProof(proof: readonly ProofItem[], projectId: string, fresh: { items: ProofItem[]; read: ProofKind[] }, max: number): ProofItem[] {
  const stale = (p: ProofItem) => p.how_known === 'source_checked' && p.project_id === projectId && fresh.read.includes(p.kind);
  const ids = new Set(fresh.items.map((p) => p.id));
  const kept = proof.filter((p) => !stale(p) && !ids.has(p.id));
  return [...fresh.items, ...kept.filter((p) => p.how_known === 'source_checked'), ...kept.filter((p) => p.how_known !== 'source_checked')].slice(0, max);
}

export type CollectHint = { kind: ProofKind; how: string };

/** What the builder's agent can collect, by kind. Each reads what the repo or environment already has. */
export const COLLECT_HOW: Record<Exclude<ProofKind, 'repo'>, string> = {
  revenue: 'Read revenue from the billing or payments dashboard this repo or environment already uses; record the figure, its date and the dashboard link. Skip it when there is none.',
  users: 'Read the analytics this repo or environment already has access to; record the figure, its date and the dashboard link.',
  downloads: 'Find the packages or apps this repo publishes (npm, PyPI, crates.io, an app store); record each registry or store page with its download count.',
  onchain: 'Record each deployed contract\'s explorer page with its use, and a builder code the repo registers, if it has one.',
  live_site: 'Record the deploy URL from the repo or its hosting config.',
  release: 'Record the release or tag page, with how many there are.',
  team_work: 'For each team member, record one thing they shipped before, with its link. Ask the builder only for what no page shows.',
};

/**
 * The kinds the record holds no proof of, with what the agent can collect for each. `onchain` only when a project
 * claims a chain (no contract, nothing to read); `repo` never (EarnKit reads it). Pure.
 */
export function collectHints(record: BuilderRecord): CollectHint[] {
  const have = new Set(record.proof.map((p) => p.kind));
  const chains = record.projects.some((p) => (p.chains_claimed ?? []).length > 0);
  return (Object.keys(COLLECT_HOW) as (keyof typeof COLLECT_HOW)[])
    .filter((k) => !have.has(k) && (k !== 'onchain' || chains))
    .map((kind) => ({ kind, how: COLLECT_HOW[kind] }));
}

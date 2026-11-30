/**
 * v3.9 proof-first PR3 (#159, `proof_first`): EarnKit's own read as source-checked proof, written by find's daily read
 * beside last_tier, and the collect hints that send the builder's agent to its own repo and environment. No network.
 */
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { codeRows, contract, evidence, liveRows } from './fixtures/evidence-builder';
import { collectHints, proofFromEvidence, withCheckedProof } from './proof-collect';
import { proofId, type ProofItem } from './proof';
import { EMPTY_RECORD, parseRecord, recordMissing } from './record';
import { readPackages } from './packages';
import { serverInstructions, SERVER_INSTRUCTIONS, PROOF_INSTRUCTIONS } from '../v5/tool-text';

const NOW = new Date('2026-11-30T12:00:00Z');
const before = process.env.EARNKIT_FLAGS;
afterEach(() => {
  process.env.EARNKIT_FLAGS = before;
});
after(async () => (await import('../v5/db')).sql().end());

const FULL = evidence({
  repo: 'acme/pip',
  live: liveRows({ url: 'https://pip.example/', url_ok: true, domain: 'pip.example', title: 'Pip' }),
  code: codeRows({ releases: 4, commits_90d: 37 }),
  packages: { npm: 'pip-sdk', npm_downloads_30d: 1240, pypi: null, pypi_downloads_30d: null, note: null },
  onchain: [contract({ senders_30d: 210, tx_90d: 900 }), contract({ address: `0x${'2'.repeat(40)}`, counted: false, senders_30d: 99 })],
});

test('each evidence block maps to its source-checked item, with its source page', () => {
  const { items, read } = proofFromEvidence(FULL, 'pip', NOW);
  assert.deepEqual(read, ['live_site', 'release', 'repo', 'downloads', 'onchain']);
  assert.deepEqual(items.map((p) => [p.kind, p.claim, p.source_url, p.value ?? null]), [
    ['live_site', 'pip.example loads: Pip', 'https://pip.example/', null],
    ['release', '4 releases on GitHub', 'https://github.com/acme/pip/releases', 4],
    ['repo', '37 commits in the last 90 days', 'https://github.com/acme/pip', 37],
    ['downloads', '1,240 npm downloads in 30 days', 'https://www.npmjs.com/package/pip-sdk', 1240],
    ['onchain', '210 distinct senders in 30 days on Base', `https://basescan.org/address/0x${'1'.repeat(40)}`, 210],
  ]);
  for (const p of items) {
    assert.equal(p.how_known, 'source_checked');
    assert.equal(p.project_id, 'pip');
    assert.equal(p.id, proofId(p));
    assert.equal(p.as_of, '2026-11-30');
  }
});

test('nothing to show is no item: a placeholder or http site, no releases, no contract, an uncounted contract', () => {
  const e = evidence({
    repo: 'acme/pip', code: codeRows(),
    live: liveRows({ url: 'https://pip.example/', url_ok: true, placeholder: 'coming soon' }),
    onchain: [contract({ counted: false, senders_30d: 50 })],
  });
  assert.deepEqual(proofFromEvidence(e, 'pip', NOW).items, []);
  assert.deepEqual(proofFromEvidence(evidence({ live: liveRows({ url: 'http://pip.example/', url_ok: true }) }), 'pip', NOW).items, []);
  const none = proofFromEvidence(evidence(), 'pip', NOW);
  assert.deepEqual([none.items, none.read], [[], []]);
});

test('a package whose registry links another repo is never counted, so it is no proof', async () => {
  const f = (async (url: string) => {
    if (url.startsWith('https://registry.npmjs.org/')) return Response.json({ name: 'pip-sdk', repository: { url: 'git+https://github.com/someone/else.git' } });
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  const packages = await readPackages('acme/pip', { npm: 'pip-sdk', pyproject: false, branch: 'main' }, { gh: f, f });
  assert.equal(packages.npm_downloads_30d, null);
  assert.deepEqual(proofFromEvidence(evidence({ packages }), 'pip', NOW).items, []);
});

const checked = (kind: ProofItem['kind'], claim: string, source_url: string, project_id = 'pip'): ProofItem =>
  ({ id: proofId({ kind, project_id, source_url }), kind, claim, project_id, source_url, how_known: 'source_checked', set_at: NOW.toISOString() });

test('a re-read replaces only the kinds it read; other projects, the agent\'s items and unread kinds stay; idempotent', () => {
  const agent: ProofItem = { id: proofId({ kind: 'users', source_url: 'https://posthog.example/d/1' }), kind: 'users', claim: '400 weekly users', source_url: 'https://posthog.example/d/1', how_known: 'agent_collected', set_at: NOW.toISOString() };
  const old = [
    checked('release', '3 releases on GitHub', 'https://github.com/acme/pip/releases'),
    checked('downloads', '900 npm downloads in 30 days', 'https://www.npmjs.com/package/pip-sdk'),
    checked('release', '2 releases on GitHub', 'https://github.com/acme/other/releases', 'other'),
    agent,
  ];
  // The repo was read, the packages were not: releases are replaced, the downloads item stays.
  const fresh = proofFromEvidence(evidence({ repo: 'acme/pip', code: codeRows({ releases: 4 }) }), 'pip', NOW);
  const once = withCheckedProof(old, 'pip', fresh, 40);
  assert.deepEqual(once.map((p) => p.claim).sort(), ['2 releases on GitHub', '4 releases on GitHub', '400 weekly users', '900 npm downloads in 30 days']);
  assert.deepEqual(withCheckedProof(once, 'pip', fresh, 40), once);
  // A read that found no releases this time drops the earlier release item of this project only.
  const gone = withCheckedProof(once, 'pip', proofFromEvidence(evidence({ repo: 'acme/pip', code: codeRows() }), 'pip', NOW), 40);
  assert.deepEqual(gone.map((p) => p.claim).sort(), ['2 releases on GitHub', '400 weekly users', '900 npm downloads in 30 days']);
});

test('collect names what the agent can read for each kind with no proof; no claimed chain, no onchain entry; never repo', () => {
  const bare = collectHints(EMPTY_RECORD).map((h) => h.kind);
  assert.deepEqual(bare, ['revenue', 'users', 'downloads', 'live_site', 'release', 'team_work']);
  const chained = parseRecord({ projects: [{ id: 'pip', chains_claimed: ['base'] }], proof: [checked('release', '4 releases on GitHub', 'https://github.com/acme/pip/releases')] });
  assert.deepEqual(collectHints(chained).map((h) => h.kind), ['revenue', 'users', 'downloads', 'onchain', 'live_site', 'team_work']);
  for (const h of collectHints(chained)) {
    assert.equal(/—|token|wallet/i.test(h.how), false, h.how);
    assert.equal(/ask the builder for/i.test(h.how), false, h.how);
  }
});

test('traction proof is the traction item: never asked of the builder once collected (flag on only)', () => {
  const r = parseRecord({ proof: [{ ...checked('downloads', '1,240 npm downloads in 30 days', 'https://www.npmjs.com/package/pip-sdk') }] });
  const asks = { needs: [], kinds: [], contact: false };
  process.env.EARNKIT_FLAGS = '';
  assert.ok(recordMissing(r, asks).includes('one line on traction'));
  process.env.EARNKIT_FLAGS = 'proof_first';
  assert.equal(recordMissing(r, asks).includes('one line on traction'), false);
});

test('server instructions: main\'s with the flag off; on, they add the collect sentence', () => {
  process.env.EARNKIT_FLAGS = '';
  assert.equal(serverInstructions(), SERVER_INSTRUCTIONS);
  process.env.EARNKIT_FLAGS = 'proof_first';
  assert.equal(serverInstructions(), SERVER_INSTRUCTIONS + PROOF_INSTRUCTIONS);
});

test('find\'s daily read writes source-checked proof beside last_tier with the flag on, and nothing with it off', async () => {
  const { sql } = await import('../v5/db');
  const { recordSide } = await import('./find-record');
  const { readStoredRecord, saveRecord, upsertBuilder } = await import('./builders');
  const REPO = 'https://github.com/acme/pip';
  const b = await upsertBuilder({ github_id: 939_001, login: 'proofpip', name: null, avatar_url: null }, NOW);
  const stored = parseRecord({ projects: [{ id: 'pip', name: 'Pip', repo_url: REPO }] });
  const read = async () => evidence({ repo: 'acme/pip', code: codeRows({ releases: 4, commits_90d: 37, first_commit_at: '2026-01-01T00:00:00Z', last_push_at: NOW.toISOString() }) });
  const side = () => recordSide({ builderId: b.id, now: NOW, projectId: 'pip', facts: { repo_url: REPO, name: 'Pip', contracts: [] } as never, read });
  process.env.EARNKIT_FLAGS = '';
  await saveRecord(b.id, stored, NOW);
  await side();
  const off = (await readStoredRecord(b.id)).record;
  assert.deepEqual(off.proof, []);
  assert.ok(off.projects[0].evidence_read_at);
  process.env.EARNKIT_FLAGS = 'proof_first';
  await saveRecord(b.id, stored, NOW);
  await side();
  const on = (await readStoredRecord(b.id)).record;
  assert.equal((await readStoredRecord(b.id)).broken, false);
  assert.deepEqual(on.proof.map((p) => [p.kind, p.how_known]), [['release', 'source_checked'], ['repo', 'source_checked']]);
  // A failed read (the reader throws) writes nothing: the checked items stay.
  await recordSide({ builderId: b.id, now: new Date(NOW.getTime() + 2 * 86_400_000), projectId: 'pip', facts: { repo_url: REPO, name: 'Pip', contracts: [] } as never, read: async () => { throw new Error('down'); } });
  assert.deepEqual((await readStoredRecord(b.id)).record.proof, on.proof);
  await sql()`DELETE FROM builders WHERE id = ${b.id}`;
});

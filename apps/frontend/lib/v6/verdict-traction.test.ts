/**
 * v3.8 G-B G. (a) Circle Developer Grants read ready on a project-level find of github.com/earnkitai/earnkit and "Not
 * a fit: needs a contract on Arc" with its program_id: EarnKit's own chain registry (lib/v5/chains.ts, every chain's
 * mainnet hosts) read as an Arc deploy whenever the read reached it. (b) The draft check tagged "11" in "soonami
 * Venturethon 11" as builder-stated traction.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from '../v5/db';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { replayFetch } from '../v5/fixtures/github';
import { programFixture } from '../v5/fixtures/program';
import { detectCode } from '../v5/repo-facts';
import { checkDraft } from './draft-check';
import { BuilderRecord } from './record';
import { flagOn } from '../v5/flags';

after(() => sql().end());
const NOW = new Date('2026-11-30T00:50:00Z');
const REGISTRY = readFileSync(join(__dirname, '..', 'v5', 'chains.ts'), 'utf8');

test('a chain registry file is no deploy signal; an app config naming its chains still is', () => {
  assert.deepEqual(detectCode([{ path: 'apps/frontend/lib/v5/chains.ts', text: REGISTRY }], []).chains, []);
  const app = detectCode([{ path: 'src/wagmi.config.ts', text: "import { base, arbitrum } from 'viem/chains';" }], []).chains;
  assert.deepEqual(app.map((c) => c.chain).sort(), ['arbitrum', 'base']);
});

test('G-B repro: Circle reads the same, not a fit, in the project list and by its program_id', async () => {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'vt-' + Math.random()}) RETURNING id`;
  // The repo as it is now: EarnKit's registry in the tree, no Arc contract of its own.
  const rec = replayFetch('earnkit', (url, body) => (url.endsWith('/lib/earnkit/chains.ts') ? REGISTRY : /arc-chain\.ts$|wallet-chains\.ts$/.test(url) ? '' : body));
  const P = { name: 'EarnKit', description: 'Grants for builders.', repo_url: `https://github.com/${rec.repo}`, live_url: 'https://earnkit.com' };
  const ctx = { installationId: r.id as number, builderId: null, now: NOW, gh: rec.fetch };
  const list = (await mcpCall(ctx, 'find', { project: P, filter: { all: true } })).reply as Record<string, unknown>;
  const inList = Object.entries(list).filter(([, v]) => Array.isArray(v) && (v as { program_id?: string }[]).some((x) => x?.program_id === 'circle-developer-grants')).map(([k]) => k);
  assert.deepEqual(inList, ['not_fit']);
  const notFit = (list.not_fit as { program_id: string; reason: string }[]).find((x) => x.program_id === 'circle-developer-grants')!;
  const one = (await mcpCall(ctx, 'find', { project: P, program_id: 'circle-developer-grants' })).reply as { verdict: { status: string; reason: string } };
  assert.deepEqual([one.verdict.status, one.verdict.reason], ['no', notFit.reason]);
  assert.equal(notFit.reason, 'needs a contract on Arc');
});

test("G-B repro: a number in the program's own name is not traction; the same number as a claim still needs support", () => {
  const program = programFixture({
    id: 'soonami-v11', title: 'soonami Venturethon 11', short_title: 'soonami',
    submission_requirements: [{ key: 'pitch', label: 'Pitch', type: 'text', required: true, from: 'project', kind: 'one_liner', todo: 'a pitch' }],
  });
  const record = BuilderRecord.parse({});
  const named = checkDraft(program, { pitch: 'EarnKit is applying to soonami Venturethon 11 with what it has shipped.' }, record, { now: NOW });
  assert.equal(named.pass, true, JSON.stringify(named.problems));
  assert.deepEqual(named.traction, []);
  const claim = checkDraft(program, { pitch: 'For soonami Venturethon 11: we have 11 users.' }, record, { now: NOW });
  // v3.9 proof-first: with proof_first on, the users claim also needs proof.
  assert.deepEqual(claim.problems.map((p) => `${p.kind}:${p.detail}`), ['unsupported_number:11', ...(flagOn('proof_first') ? ['unproven_claim:"11 users" has no users proof in the record'] : [])]);
  // The program's reward is its figure, not the builder's traction.
  const reward = checkDraft(program, { pitch: 'soonami Venturethon 11 offers up to $5,000 per grant.' }, record, { now: NOW });
  assert.deepEqual([reward.pass, reward.traction], [true, []]);
});

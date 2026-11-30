/**
 * v3.8 G-B verification M1: find listed Binance Wallet's Agent ID Hackathon (a BNB Chain deploy required) in `ready`
 * for EarnKit, a project with no BNB Chain deploy. The repo read picked EarnKit's own tests and fixtures
 * (lib/v5/bnb-chain.test.ts, another repo's recorded read under fixtures/repos/) and read the chains they name as
 * EarnKit's mainnets: BNB Chain, Base, Arbitrum. A test or a fixture names chains; it is never a deploy.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from './db';
import { mcpCall } from './fixtures/mcp-call';
import { replayFetch } from './fixtures/github';
import { pickFiles } from './github';
import { upsertProgram } from './programs';
import { ProgramFile } from './program-file';
import { detectCode } from './repo-facts';

after(() => sql().end());
const NOW = new Date('2026-11-30T12:00:00Z');
const ROOT = join(__dirname, '..', '..', '..', '..');
/** The files that read as BNB Chain, Base and Arbitrum on EarnKit's main (507f3748), as they are in the tree. */
const MENTIONS = [
  'apps/frontend/lib/v5/bnb-chain.test.ts',
  'apps/frontend/lib/v5/fixtures/repos/onchain-reaction.json',
  'apps/frontend/lib/v6/fixtures/repos/onchain-reaction.json',
];
const disk = (p: string) => readFileSync(join(ROOT, p), 'utf8');

test('the picker never spends a read on a test or a fixture; deploy configs and app files still come first', () => {
  const paths = [
    ...MENTIONS,
    'src/chains.spec.ts', 'test/Fork.t.sol', 'contracts/test/ChainHelper.sol', 'src/__mocks__/wagmi.ts', 'testdata/network.json',
    'foundry.toml', 'src/wagmi.ts', 'src/contracts.ts', 'package.json',
  ].map((path) => ({ path, size: 100 }));
  assert.deepEqual(pickFiles(paths).sort(), ['foundry.toml', 'package.json', 'src/contracts.ts', 'src/wagmi.ts']);
});

test('a chain named in a test or a fixture is no chain of the project; the same text in an app file still is', () => {
  const bsc = "export const chainId = 56; const rpc = 'https://bscscan.com';";
  for (const path of [...MENTIONS, 'src/chains.spec.ts', 'test/Fork.t.sol', 'src/__mocks__/wagmi.ts'])
    assert.deepEqual(detectCode([{ path, text: bsc }], []).chains, [], path);
  assert.deepEqual(detectCode([{ path: 'src/config.ts', text: bsc }], []).chains.map((c) => [c.chain, c.mainnet]), [['bnb', true]]);
  // A deploy folder is still a deploy, wherever the files that name chains are.
  assert.deepEqual(detectCode([], ['broadcast/Deploy.s.sol/56/run-latest.json']).chains.map((c) => c.chain), ['bnb']);
});

test('G-B repro M1: the Agent ID Hackathon is not ready for EarnKit, whose tree names BNB Chain only in tests and fixtures', async () => {
  // The program row as the catalog holds it (chains bnb, chain_required, setup "deploy contract(s) on BNB Chain").
  const payload = JSON.parse(disk('apps/frontend/lib/v5/fixtures/pages/binance-agent-id.payload.json')) as { program: unknown };
  const program = ProgramFile.parse(payload.program);
  await upsertProgram(program, 'api', NOW);
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'cm-' + Math.random()}) RETURNING id`;
  // EarnKit's recorded read with the three files that named the chains added to its tree, served as they are on main.
  const TREE = 'https://api.github.com/repos/earnkitai/earnkit/git/trees/main?recursive=1';
  const rec = replayFetch('earnkit', (url, body) => {
    if (url === TREE) {
      const t = JSON.parse(body) as { tree: { path: string; type: string; size?: number }[] };
      t.tree.push(...MENTIONS.map((path) => ({ path, type: 'blob', size: disk(path).length })));
      return JSON.stringify(t);
    }
    return body;
  });
  const recorded = rec.fetch;
  const gh = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const hit = MENTIONS.find((p) => String(input).endsWith(`/main/${p}`));
    return hit ? new Response(disk(hit)) : recorded(input, init);
  }) as typeof fetch;
  const P = { name: 'EarnKit', description: 'EarnKit has no BNB Chain deploy.', repo_url: `https://github.com/${rec.repo}`, live_url: 'https://earnkit.com' };
  const ctx = { installationId: r.id as number, builderId: null, now: NOW, gh };
  const list = (await mcpCall(ctx, 'find', { project: P, filter: { all: true } })).reply as Record<string, unknown>;
  const inList = Object.entries(list)
    .filter(([, v]) => Array.isArray(v) && (v as { program_id?: string }[]).some((x) => x?.program_id === program.id))
    .map(([k]) => k);
  assert.ok(!inList.includes('ready'), `listed in ${inList.join(', ')}`);
  // EarnKit's own wallet config still reads as other chains, so the deploy is the one step: a gap, never ready.
  const one = (await mcpCall(ctx, 'find', { project: P, program_id: program.id })).reply as { verdict: { status: string; gaps: { what: string }[] } };
  assert.deepEqual([one.verdict.status, one.verdict.gaps.map((g) => g.what)], ['gap', ['deploy the contract on BNB Chain']]);
});

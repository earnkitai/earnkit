/**
 * Base Batches #001 eval (761 projects): three of five fork and template flags were wrong. Cambi and MintMeACoffee forked
 * a teammate's repo; Vcop forked Uniswap/v4-template, an official starter. Synthetic fixtures, no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubLogins, parseApplicants } from './applicants';
import { forkTeammate, isStarterRepo, starterOf } from './code';
import { readEvidence } from './evidence';
import { codeRows, daysAgo, evidence, NOW, teamRows } from './fixtures/evidence-builder';
import { place } from './tiers';

const X = { identical_pitch: 0, shared_contributors: 0 };
const budget = () => ({ remaining: null, stopped: false });

/**
 * A fake GitHub for `fork` (owner/name), a fork of `parent` with `ahead` commits of `total` (default 100) its own, after-fork commits by
 * `authors`, and `contributors` on the parent. Every requested URL is kept in `calls`.
 */
function forkGh(o: { fork: string; parent: string; ahead: number; total?: number; authors?: string[]; contributors?: string[] }) {
  const calls: string[] = [];
  const recent = daysAgo(5);
  const commits = (o.authors ?? []).map((login) => ({ sha: login, author: { login, type: 'User' }, commit: { author: { date: recent, name: login }, committer: { date: recent } } }));
  const gh = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === `https://api.github.com/repos/${o.fork}`) {
      return Response.json({
        full_name: o.fork, html_url: `https://github.com/${o.fork}`, homepage: null, default_branch: 'main', private: false, size: 10, fork: true,
        parent: { full_name: o.parent, default_branch: 'main' }, created_at: '2026-09-01T00:00:00Z', pushed_at: recent,
      });
    }
    if (url.includes('/git/trees/')) return Response.json({ tree: [{ path: 'src/index.ts', type: 'blob', size: 100 }] });
    if (url.includes('/compare/')) return Response.json({ ahead_by: o.ahead, commits });
    if (url.endsWith(`/repos/${o.fork}/commits?per_page=1`)) {
      return Response.json([{ commit: { committer: { date: '2025-01-01T00:00:00Z' } } }], { headers: { link: `<https://api.github.com/x?per_page=1&page=${o.total ?? 100}>; rel="last"` } });
    }
    if (url.includes(`/repos/${o.parent}/contributors`)) return Response.json((o.contributors ?? []).map((login) => ({ login, type: 'User' })));
    return url.includes('/search/issues') ? Response.json({ total_count: 0, items: [] }) : Response.json([]);
  }) as typeof fetch;
  return { gh, calls };
}

const read = async (f: ReturnType<typeof forkGh>, fork: string, team_logins?: string[]) => {
  const e = await readEvidence({ repo_url: `https://github.com/${fork}`, ...(team_logins && { team_logins }) }, { gh: f.gh, now: NOW, cache: false });
  return { e, p: place(e, X, undefined, NOW) };
};
const copyFlags = (p: ReturnType<typeof place>) => p.flags.filter((x) => x.rule === 'fork' || x.rule === 'template');

test('Base Batches #001 Cambi: a fork of a listed teammate\'s repo is no copy; it reads as a fork of a teammate\'s repo', async () => {
  const f = forkGh({ fork: 'cambi-team/cambi', parent: 'ana-dev/cambi', ahead: 3, contributors: ['ana-dev'] });
  const { e, p } = await read(f, 'cambi-team/cambi', ['@Ana-Dev', 'bo']);
  assert.equal(e.code?.own_share, 0.03);
  assert.equal(e.code?.fork_team, 'ana-dev');
  assert.deepEqual(copyFlags(p), []);
  assert.notEqual(p.tier, 'flagged');
  assert.ok(p.because.includes("fork of a teammate's repo (ana-dev/cambi)"), p.because.join(' | '));
  // The parent's owner is listed: settled without reading the parent's contributors.
  assert.ok(!f.calls.some((u) => u.includes('/repos/ana-dev/cambi/contributors')), f.calls.join('\n'));
});

test('Base Batches #001 MintMeACoffee: the fork\'s owner contributed to the original, so it is the team\'s own', async () => {
  const f = forkGh({ fork: 'mintme/mintmeacoffee', parent: 'kai/mintmeacoffee', ahead: 2, contributors: ['kai', 'mintme'] });
  const { e, p } = await read(f, 'mintme/mintmeacoffee');
  assert.equal(e.code?.fork_team, 'mintme');
  assert.deepEqual(copyFlags(p), []);
  assert.ok(p.because.includes("fork of a teammate's repo (kai/mintmeacoffee)"), p.because.join(' | '));
  // One read of the parent's contributors.
  assert.equal(f.calls.filter((u) => u.includes('/repos/kai/mintmeacoffee/contributors')).length, 1);
});

test('Base Batches #001 MintMeACoffee: the original\'s owner committing to the fork after it is a teammate too', async () => {
  const f = forkGh({ fork: 'mintme/mintmeacoffee', parent: 'kai/mintmeacoffee', ahead: 2, authors: ['kai'] });
  const { e, p } = await read(f, 'mintme/mintmeacoffee');
  assert.equal(e.code?.fork_team, 'kai');
  assert.deepEqual(copyFlags(p), []);
});

test('Base Batches #001 Vcop: a fork of Uniswap/v4-template is built on the starter, never a copy', async () => {
  const f = forkGh({ fork: 'vcop/vcop-hook', parent: 'Uniswap/v4-template', ahead: 25, total: 1000 });
  const { e, p } = await read(f, 'vcop/vcop-hook');
  assert.equal(e.code?.own_share, 0.025);
  assert.deepEqual(p.flags, []);
  assert.ok(p.because.includes('built on Uniswap v4 template (fork of Uniswap/v4-template, 25 commits after the fork)'), p.because.join(' | '));
  // A starter's fork asks nothing of the starter's contributors.
  assert.ok(!f.calls.some((u) => u.includes('/repos/Uniswap/v4-template/contributors')), f.calls.join('\n'));
});

test('Base Batches #001 Vcop: under 20 commits on Uniswap/v4-template is little own work on top of it, never a copy', async () => {
  const { p } = await read(forkGh({ fork: 'vcop/vcop-hook', parent: 'Uniswap/v4-template', ahead: 4 }), 'vcop/vcop-hook');
  assert.deepEqual(copyFlags(p), []);
  assert.deepEqual(p.flags, [{ rule: 'little_own_work', detail: 'little own work on top of Uniswap v4 template: 4 commits after the fork' }]);
  assert.equal(p.next, 'At least 20 commits of your own after the fork; yours has 4.');
});

test('a fork of a stranger\'s project with 3% own work is still flagged as a fork', async () => {
  const f = forkGh({ fork: 'copier/thing', parent: 'someone/thing', ahead: 3, contributors: ['someone', 'helper'] });
  const { e, p } = await read(f, 'copier/thing', ['copier', 'friend']);
  assert.equal(e.code?.fork_team, null);
  assert.equal(p.tier, 'flagged');
  assert.deepEqual(p.flags.map((x) => x.detail), ['fork of someone/thing with 3% own work']);
});

test('the parent\'s contributors not read: the fork is judged as before', async () => {
  const gh = (async () => new Response('', { status: 500 })) as typeof fetch;
  assert.equal(await forkTeammate('someone/thing', ['copier'], { gh, now: NOW, budget: budget() }), null);
  // The parent's owner on the team needs no read at all.
  assert.equal(await forkTeammate('Copier/thing', ['copier'], { gh, now: NOW, budget: budget() }), 'copier');
});

test('a starter matched by its files: under 10 files beyond it is little own work, never a copy; 10 is built on', () => {
  const at = (files_own: number) =>
    place(evidence({ repo: 'a/b', code: codeRows({ last_push_at: daysAgo(10), commits_90d: 12, template_name: 'create-next-app', template_overlap: 0.95, own_share: 0.05, files_own }), team: teamRows() }), X, undefined, NOW);
  const thin = at(2);
  assert.deepEqual(copyFlags(thin), []);
  assert.deepEqual(thin.flags, [{ rule: 'little_own_work', detail: 'little own work on top of create-next-app: 2 files beyond it' }]);
  assert.deepEqual(at(10).flags, []);
  assert.ok(at(10).because.includes('built on create-next-app (10 files beyond it)'), at(10).because.join(' | '));
});

test("a teammate's fork with 1 commit after the fork is never hit by the commits-after-fork rule", () => {
  const p = place(evidence({ repo: 'a/b', code: codeRows({ last_push_at: daysAgo(10), commits_90d: 1, fork_of: 'ana/thing', own_share: 0.01, commits_own: 1, fork_team: 'ana' }), team: teamRows() }), X, undefined, NOW);
  assert.deepEqual(p.flags, []);
});

test('the starter list is data: framework and onchain starters, renamed repos and whole example owners', () => {
  for (const r of [
    'Uniswap/v4-template', 'vercel/next.js', 'vitejs/vite', 'facebook/create-react-app', 'react/create-react-app', 'scaffold-eth/scaffold-eth-2',
    'foundry-rs/forge-template', 'PaulRBerg/foundry-template', 'NomicFoundation/hardhat-boilerplate', 'thirdweb-example/next-starter',
    'coinbase/onchain-app-template', 'wevm/wagmi', 'rainbow-me/rainbowkit', 'coral-xyz/anchor', 'solana-foundation/templates', 't3-oss/create-t3-app',
    'remix-run/indie-stack', 'withastro/astro', 'sveltejs/kit', 'cloudflare/templates', 'supabase/supabase', 'neynarxyz/create-farcaster-mini-app',
  ]) assert.ok(isStarterRepo(r), r);
  assert.equal(starterOf('uniswap/V4-TEMPLATE'), 'Uniswap v4 template');
  // A recorded starter keeps its recorded name.
  assert.equal(starterOf('scaffold-eth/scaffold-eth-2'), 'scaffold-eth-2');
  for (const r of ['someone/thing', 'Uniswap/v4-core', 'thirdweb-dev/js', null]) assert.equal(isStarterRepo(r), false, String(r));
});

test('team GitHub handles: an applicant list column and free text', () => {
  assert.deepEqual(githubLogins('@Ana-Dev, https://github.com/bo/ ; not/a/handle!, cy'), ['ana-dev', 'bo', 'cy']);
  const [a, b] = parseApplicants('ref,repo,team_github\nek-1,https://github.com/cambi-team/cambi,"@ana-dev bo"\nek-2,https://github.com/x/y,\n');
  assert.deepEqual(a.team_logins, ['ana-dev', 'bo']);
  assert.deepEqual(b.team_logins, []);
  assert.equal(parseApplicants('ref,repo\nek-1,https://github.com/x/y\n')[0].team_logins, undefined);
});

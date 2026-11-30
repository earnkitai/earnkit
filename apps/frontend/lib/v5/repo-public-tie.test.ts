/**
 * v3.8 G-B B: EarnKit confirms a builder's repo through public GitHub signals before it asks for a sign-in. G-B: a
 * signed-in builder's track on github.com/earnkitai/earnkit (an org repo, not cached, its contributor list not read)
 * was refused "I cannot confirm ... Sign in with the GitHub account that commits to it".
 */
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from './db';
import { flagOn } from './flags';
import { mcpCall } from './fixtures/mcp-call';
import { connectInstallation, saveInstallation } from './installations';
import { repoTie } from './repo-facts';
import { ownerLinks, publicTie, siteDomain } from './repo-public-tie';
import { linkInstallation, upsertBuilder } from '../v6/builders';
import { programFixture } from './fixtures/program';
import { upsertProgram } from './programs';

after(() => sql().end());
beforeEach(async () => {
  await sql()`DELETE FROM repo_ties`;
  await sql()`DELETE FROM repo_cache`;
});

const NOW = new Date('2026-11-30T01:00:00Z');
const REPO = 'https://github.com/earnkitai/earnkit';

type Routes = Record<string, { status: number; body?: unknown }>;
/** A GitHub API fake: each path (no host) to its answer; anything else 404. `calls` holds the paths asked. */
function fakeGh(routes: Routes) {
  const calls: string[] = [];
  const f = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname + url.search;
    calls.push(path);
    const r = routes[path] ?? { status: 404, body: { message: 'Not Found' } };
    return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { f, calls };
}
const CONTRIB_DOWN = { '/repos/earnkitai/earnkit/contributors?per_page=100': { status: 403, body: { message: 'API rate limit exceeded' } } };
const NO_COMMITS = { '/repos/earnkitai/earnkit/commits?author=jenil04&per_page=1': { status: 200, body: [] } };

test('G-B repro: an org repo with no cached read, its contributors unread: public org membership confirms it', async () => {
  const { f, calls } = fakeGh({ ...CONTRIB_DOWN, ...NO_COMMITS, '/orgs/earnkitai/public_members/jenil04': { status: 204 } });
  assert.equal(await repoTie('jenil04', { repo_url: REPO }, { gh: f }), 'member');
  assert.ok(calls.includes('/orgs/earnkitai/public_members/jenil04'), calls.join('\n'));
  // Cached: the next read asks GitHub nothing.
  const again = fakeGh({});
  assert.equal(await repoTie('jenil04', { repo_url: REPO }, { gh: again.f }), 'member');
  assert.deepEqual(again.calls.filter((c) => !c.includes('/contributors')), []);
});

test('commits by the login count when the contributor list misses them', async () => {
  const { f } = fakeGh({
    '/repos/earnkitai/earnkit/contributors?per_page=100': { status: 200, body: [{ login: 'someone' }] },
    '/repos/earnkitai/earnkit/commits?author=jenil04&per_page=1': { status: 200, body: [{ sha: 'abc' }] },
  });
  assert.equal(await repoTie('jenil04', { repo_url: REPO }, { gh: f }), 'committer');
});

test("the owner's profile linking the builder's GitHub or site is a tie; a shared host is not", async () => {
  const { f } = fakeGh({
    ...CONTRIB_DOWN, ...NO_COMMITS,
    '/users/earnkitai': { status: 200, body: { login: 'earnkitai', type: 'Organization', blog: 'https://earnkit.com', bio: 'Built by jenil.com' } },
    '/users/jenil04': { status: 200, body: { login: 'jenil04', type: 'User', blog: 'https://jenil.com' } },
  });
  assert.equal(await publicTie('earnkitai/earnkit', { login: 'jenil04', x: null, claimed: [] }, { gh: f, now: NOW }), 'linked');
  assert.equal(siteDomain('github.com/jenil04'), null);
  const owner = { login: 'o', type: 'Organization', blog: 'https://github.com/jenil04', bio: null, twitter: null };
  assert.equal(ownerLinks(owner, null, null, 'jenil04', null), true);
  assert.equal(ownerLinks(owner, null, null, 'jenil0', null), false);
  assert.equal(ownerLinks({ ...owner, blog: 'https://medium.com/x' }, null, { ...owner, blog: 'https://medium.com/y' }, 'z', null), false);
});

test('an X-only sign-in: a record login whose GitHub profile names the X handle carries the tie', async () => {
  const { f } = fakeGh({
    '/users/jenil04': { status: 200, body: { login: 'jenil04', type: 'User', twitter_username: 'JenilT' } },
    '/users/mallory': { status: 200, body: { login: 'mallory', type: 'User', twitter_username: 'mallory' } },
    ...NO_COMMITS,
    '/orgs/earnkitai/public_members/jenil04': { status: 204 },
    '/orgs/earnkitai/public_members/mallory': { status: 204 },
  });
  assert.equal(await repoTie({ login: null, x: 'jenilt', claimed: ['jenil04'] }, { repo_url: REPO }, { gh: f }), 'member');
  // A login the record names but whose profile is someone else's X account proves nothing.
  await sql()`DELETE FROM repo_ties`;
  assert.equal(await repoTie({ login: null, x: 'jenilt', claimed: ['mallory'] }, { repo_url: REPO }, { gh: f }), null);
});

test('no public signal: no tie, cached a day; a failed read is not cached', async () => {
  const none = fakeGh({ ...CONTRIB_DOWN, ...NO_COMMITS, '/users/earnkitai': { status: 200, body: { login: 'earnkitai', type: 'Organization' } } });
  assert.equal(await repoTie('jenil04', { repo_url: REPO }, { gh: none.f }), null);
  const [row] = await sql()`SELECT tie FROM repo_ties WHERE repo = 'earnkitai/earnkit' AND who = 'jenil04'`;
  assert.equal(row.tie, null);
  await sql()`DELETE FROM repo_ties`;
  const down = fakeGh({ ...CONTRIB_DOWN, '/repos/earnkitai/earnkit/commits?author=jenil04&per_page=1': { status: 403, body: {} } });
  // v3.8 G-B I A: a failed read is said in one log line (the repo and why), never silent.
  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
  try {
    assert.equal(await repoTie('jenil04', { repo_url: REPO }, { gh: down.f }), null);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(lines, ['[repo-tie] GitHub read failed for earnkitai/earnkit (status 403, rate limit left unknown; unauthenticated); no tie, not cached']);
  assert.equal((await sql()`SELECT 1 FROM repo_ties`).length, 0);
});

test('G-B repro through track: a held (registered, with track_v2) row on the org repo is kept, no sign-in ask', async () => {
  const token = 'tie-' + Math.random();
  await saveInstallation(token, 'Jenil AI');
  const id = (await connectInstallation(token))!.id;
  const b = await upsertBuilder({ github_id: 4_040_404, login: 'jenil04', name: 'Jenil', avatar_url: null }, NOW);
  await linkInstallation(id, b.id, NOW);
  await upsertProgram(programFixture({ id: 'gb-b-grant', title: 'GB B Grant' }), 'file', NOW);
  const { f } = fakeGh({ ...CONTRIB_DOWN, ...NO_COMMITS, '/orgs/earnkitai/public_members/jenil04': { status: 204 } });
  const r = await mcpCall({ installationId: id, builderId: b.id, now: NOW, gh: f }, 'track', { program_id: 'gb-b-grant', status: flagOn('track_v2') ? 'registered' : 'held', project: { name: 'EarnKit', repo_url: REPO } });
  assert.doesNotMatch(r.text, /cannot confirm|Sign in with the GitHub account/i, r.text);
  const [row] = await sql()`SELECT project_id, status FROM applications WHERE owner = ${'b:' + b.id} AND program_id = 'gb-b-grant'`;
  assert.deepEqual({ ...row }, { project_id: REPO, status: 'started' });
});

test("deleting the account deletes the ties cached for its login", async () => {
  const { deleteBuilder } = await import('../v6/builders');
  const b = await upsertBuilder({ github_id: 4_040_405, login: 'Gone1', name: null, avatar_url: null }, NOW);
  await sql()`INSERT INTO repo_ties (repo, who, tie) VALUES ('a/b', 'gone1', 'member'), ('a/b', 'other', 'member')`;
  await deleteBuilder(b.id, NOW);
  assert.deepEqual((await sql()`SELECT who FROM repo_ties ORDER BY who`).map((r) => r.who), ['other']);
});

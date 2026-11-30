/**
 * v3.8 G-B I A: an installation whose builder_id has no builders row (installations.builder_id has no foreign key).
 * Production (G-B rerun, Nov 30): record set answered "could not be read; nothing was saved", record get said 0 of 20
 * with linked true, and track could not tie github.com/earnkitai/earnkit to a login. Seeded the way production has it:
 * a linked installation, then its builders row removed with no unlink.
 */
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { builderOf, connectInstallation, saveInstallation } from '../v5/installations';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { getRecord, linkInstallation, tieWhoOf, upsertBuilder } from './builders';
import { createLinkCode, liveCode } from './link-routes';
import { previewForInstallation } from './flag-preview';
import { flagOn } from '../v5/flags';
import { programFixture } from '../v5/fixtures/program';
import { upsertProgram } from '../v5/programs';

after(() => sql().end());

const ENV_KEYS = ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET', 'EARNKIT_URL', 'EARNKIT_AUTH_SECRET', 'EARNKIT_TEST_INSTALLATIONS'] as const;
afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
});
const signInConfigured = () =>
  Object.assign(process.env, { GITHUB_OAUTH_CLIENT_ID: 'Iv1.client', GITHUB_OAUTH_CLIENT_SECRET: 'shh', EARNKIT_URL: 'https://earnkit.test/', EARNKIT_AUTH_SECRET: 'dangling-test-secret' });

const NOW = new Date('2026-11-30T05:20:00Z');
const REPO = 'https://github.com/earnkitai/earnkit';
/** GitHub with the repo's contributor list (`logins`); every other path 404. */
const fakeGh = (logins: string[]) => (async (input: RequestInfo | URL) => {
  const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname;
  return path === '/repos/earnkitai/earnkit/contributors'
    ? new Response(JSON.stringify(logins.map((login) => ({ login }))), { status: 200, headers: { 'content-type': 'application/json' } })
    : new Response('{"message":"Not Found"}', { status: 404 });
}) as typeof fetch;
let gh = 977_000;
const builder = (login: string) => upsertBuilder({ github_id: ++gh, login: `${login}${gh}`, name: null, avatar_url: null }, NOW);

/** An installation linked to a builder whose row is then gone, with two applications on that builder's ledger. */
async function dangling() {
  const token = `dangling-${process.pid}-${Math.random()}`;
  const id = await saveInstallation(token, 'Jenil AI');
  const old = await builder('gone');
  await linkInstallation(id, old.id, NOW);
  await sql()`INSERT INTO applications (owner, installation_id, program_id, status, at, sent_at) VALUES
    (${`b:${old.id}`}, ${id}, 'gbi-a-applied', 'applied', ${NOW}, ${new Date('2026-11-16T12:00:00Z')}),
    (${`b:${old.id}`}, ${id}, 'gbi-a-skipped', 'skipped', ${NOW}, NULL)`;
  await sql()`INSERT INTO application_history (owner, installation_id, program_id, status, at) VALUES (${`b:${old.id}`}, ${id}, 'gbi-a-applied', 'applied', ${NOW})`;
  // What production holds: the builders row gone, the installation (and its person) still naming it (no FK, no unlink).
  await sql()`DELETE FROM builders WHERE id = ${old.id}`;
  return { token, id, oldId: old.id };
}

async function warnings<T>(fn: () => Promise<T>): Promise<{ out: T; lines: string[] }> {
  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
  try {
    return { out: await fn(), lines };
  } finally {
    console.warn = warn;
  }
}

test('connectInstallation: a builder_id with no builders row is unlinked, and one line says so (ids only)', async () => {
  const d = await dangling();
  const { out, lines } = await warnings(() => connectInstallation(d.token));
  assert.deepEqual(out, { id: d.id, builderId: null, audience: null });
  assert.deepEqual(lines, [`[mcp] installation ${d.id} linked to missing builder ${d.oldId}`]);
  assert.equal(await builderOf(d.id), null);
  // The link itself is untouched until the builder signs in again (nothing is written on connect).
  assert.equal((await sql()`SELECT builder_id FROM installations WHERE id = ${d.id}`)[0].builder_id, d.oldId);
});

test('blocker 1: record get and set on that installation offer the sign-in link, never "could not be read"', async () => {
  signInConfigured();
  const d = await dangling();
  const caller = (await warnings(() => connectInstallation(d.token))).out!;
  const ctx = { installationId: caller.id, builderId: caller.builderId, now: NOW };
  const set = await mcpCall(ctx, 'record', { set: { person: { name: 'Jenil' } } });
  assert.notEqual(set.reply!.show_to_builder, 'Your record could not be read; nothing was saved.');
  assert.equal(set.reply!.linked, false);
  assert.match(String(set.reply!.sign_in), /^https:\/\/earnkit\.test\/link\/[A-Za-z0-9_-]{22}$/);
  const get = await mcpCall(ctx, 'record', { get: true });
  assert.equal(get.reply!.linked, false);
  assert.equal(get.reply!.sign_in, set.reply!.sign_in);
  // The link page reads the code as not linked to anyone (no "linked to another account").
  const code = String(set.reply!.sign_in).split('/').pop()!;
  assert.equal((await liveCode(code, NOW))?.builder_id, null);
});

test('blocker 2: track with the repo asks for sign-in first; signed in again, the contributor list ties the repo', async () => {
  signInConfigured();
  const d = await dangling();
  await upsertProgram(programFixture({ id: 'gbi-a-grant', title: 'GBI A Grant' }), 'file', NOW);
  const caller = (await warnings(() => connectInstallation(d.token))).out!;
  const args = { program_id: 'gbi-a-grant', status: flagOn('track_v2') ? 'registered' : 'held', project: { name: 'EarnKit', repo_url: REPO } };
  const before = await mcpCall({ installationId: caller.id, builderId: caller.builderId, now: NOW, gh: fakeGh([]) }, 'track', args);
  assert.doesNotMatch(before.text, /cannot confirm/, before.text);
  assert.match(before.text, /Sign in first so I can check the repo is yours\./);
  const me = await builder('jenil');
  await linkInstallation(d.id, me.id, NOW);
  const after = await mcpCall({ installationId: d.id, builderId: me.id, now: NOW, gh: fakeGh([me.login!]) }, 'track', args);
  assert.doesNotMatch(after.text, /cannot confirm|Sign in/i, after.text);
  const [row] = await sql()`SELECT status FROM applications WHERE owner = ${`b:${me.id}`} AND program_id = 'gbi-a-grant'`;
  assert.ok(row, after.text);
});

test('linkInstallation relinks it to the builder who signs in, and the missing builder\'s ledger comes along', async () => {
  signInConfigured();
  const d = await dangling();
  await createLinkCode(d.id, NOW); // no LinkRefused('already_linked')
  // While unlinked, a track wrote one row on the installation's own ledger: the same program, a weaker state.
  await sql()`INSERT INTO applications (owner, installation_id, program_id, status, at) VALUES (${`i:${d.id}`}, ${d.id}, 'gbi-a-applied', 'skipped', ${new Date(NOW.getTime() + 60_000)})`;
  const me = await builder('jenil');
  const { migrated } = await linkInstallation(d.id, me.id, new Date(NOW.getTime() + 120_000));
  assert.equal(migrated, 2);
  assert.equal((await sql()`SELECT builder_id FROM installations WHERE id = ${d.id}`)[0].builder_id, me.id);
  const rows = await sql()<{ program_id: string; status: string; sent_at: Date | null }[]>`
    SELECT program_id, status, sent_at FROM applications WHERE owner = ${`b:${me.id}`} ORDER BY program_id`;
  assert.deepEqual(rows.map((r) => [r.program_id, r.status, r.sent_at?.toISOString() ?? null]), [
    ['gbi-a-applied', 'applied', '2026-11-16T12:00:00.000Z'],
    ['gbi-a-skipped', 'skipped', null],
  ]);
  const left = await sql()`SELECT count(*)::int AS n FROM applications WHERE owner IN (${`b:${d.oldId}`}, ${`i:${d.id}`})`;
  assert.equal(left[0].n, 0);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM application_history WHERE owner = ${`b:${me.id}`} AND program_id = 'gbi-a-applied'`)[0].n, 1);
  // Now linked for real: connect says so, the record saves, and the repo tie has a login to read for.
  const caller = await connectInstallation(d.token);
  assert.equal(caller?.builderId, me.id);
  const set = await mcpCall({ installationId: d.id, builderId: me.id, now: NOW }, 'record', { set: { person: { name: 'Jenil' } } });
  assert.equal(set.reply!.linked, true);
  assert.equal((await getRecord(me.id)).person.name, 'Jenil');
  assert.equal((await tieWhoOf(me.id)).login, me.login);
});

test('an installation linked to a builder that exists is still refused for another builder', async () => {
  const id = await saveInstallation(`kept-${Math.random()}`, 'Agent');
  const a = await builder('a');
  await linkInstallation(id, a.id, NOW);
  signInConfigured();
  await assert.rejects(linkInstallation(id, (await builder('b')).id, NOW), { name: 'LinkRefused', reason: 'other_builder' });
  await assert.rejects(createLinkCode(id, NOW), { name: 'LinkRefused', reason: 'already_linked' });
});

test('the owner/test preview still reads for that installation (by its own person and id, not the missing builder)', async () => {
  const d = await dangling();
  assert.equal(await previewForInstallation(d.id), false);
  process.env.EARNKIT_TEST_INSTALLATIONS = String(d.id);
  assert.equal(await previewForInstallation(d.id), true);
  delete process.env.EARNKIT_TEST_INSTALLATIONS;
  await sql()`UPDATE people SET test_reason = 'owner', test_reason_source = 'test-fixture' WHERE id = (SELECT person_id FROM installations WHERE id = ${d.id})`;
  assert.equal(await previewForInstallation(d.id), true);
});

/**
 * Brain v1 A3: projects. Ownership fails closed (another founder's slug reads exactly like an unknown one), an idea
 * starts at intake and "none" at discover, slugs are safe and unique, a founder may have several projects, and a
 * caller with no linked builder is told to sign in.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { inTx, sql } from '../v5/db';
import { REMEMBER_YOU } from '../v6/record-tool';
import {
  IDEA_MAX,
  NOT_FOUND_LINE,
  NO_PROJECT_LINE,
  RESERVED_SLUGS,
  createProject,
  getProject,
  listProjects,
  lockProject,
  normalizeCurrency,
  resolveProject,
  signInReply,
  slugFromName,
  slugProblem,
  whichProjectLine,
  type Project,
} from './projects';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

let n = 0;
const founder = async (): Promise<number> => {
  n++;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${890000 + n}, ${'brain-projects-' + n}) RETURNING id`;
  return b.id as number;
};
const created = async (builderId: number, input: { idea: string; name?: string }): Promise<Project> => {
  const r = await createProject(builderId, input);
  assert.equal(r.ok, true, JSON.stringify(r));
  return (r as { project: Project }).project;
};
const SIGN_IN = { ok: false, reason: 'sign_in' };
const NOT_FOUND = { ok: false, reason: 'not_found' };

test('ownership fails closed', { skip }, async () => {
  const [ada, bob] = [await founder(), await founder()];
  const p = await created(ada, { idea: 'Invoices for plumbers', name: 'Pipe Pay' });
  assert.equal(p.slug, 'pipe-pay');
  const own = await getProject(ada, 'pipe-pay');
  assert.equal(own.ok && own.project.id, p.id);
  // Another founder's slug and a slug nobody has: the same result, key for key.
  const others = await getProject(bob, 'pipe-pay');
  const unknown = await getProject(bob, 'no-such-project');
  assert.deepEqual(others, NOT_FOUND);
  assert.deepEqual(others, unknown);
  assert.equal(JSON.stringify(others), JSON.stringify(unknown));
  assert.deepEqual(await resolveProject(bob, 'pipe-pay'), await resolveProject(bob, 'no-such-project'));
  assert.deepEqual(await resolveProject(bob, 'pipe-pay'), NOT_FOUND);
  // A malformed slug reads the same way.
  assert.deepEqual(await getProject(bob, "pipe-pay' OR '1'='1"), NOT_FOUND);
  // Nor does the other founder's list or lock show it.
  assert.deepEqual(await listProjects(bob), { ok: true, projects: [] });
  assert.equal(await inTx(undefined, (tx) => lockProject(tx, bob, 'pipe-pay')), null);
});

test('an idea starts at intake', { skip }, async () => {
  const p = await created(await founder(), { idea: '  A booking page for dog groomers.  ' });
  assert.equal(p.stage, 'intake');
  assert.equal(p.idea_raw, 'A booking page for dog groomers.');
  assert.equal(slugProblem(p.slug), null);
  assert.match(p.slug, /^p-[0-9a-f]{10}$/);
  // Everything else keeps its schema default.
  assert.equal(p.delivery_days, 7);
  assert.equal(p.currency, null);
  assert.equal(p.sensitive_data, false);
  assert.deepEqual(p.flags, {});
  // An idea that only mentions the word is still an idea.
  assert.equal((await created(await founder(), { idea: 'none of the tools for vets work' })).stage, 'intake');
});

test('"none" starts at discover', { skip }, async () => {
  for (const idea of ['none', 'None', '  NONE \n']) {
    const p = await created(await founder(), { idea });
    assert.equal(p.stage, 'discover', JSON.stringify(idea));
    assert.equal(p.idea_raw, null);
  }
});

test('reserved and malformed slugs are refused', { skip }, async () => {
  for (const s of ['www', 'api', 'app', 'docs', 'mcp', 'mail', 'admin', 't', 'me', 'oauth', 'link', 'programs', 'terms', 'privacy', 'static', 'assets', 'cdn', 'status'])
    assert.ok(RESERVED_SLUGS.includes(s), s);
  for (const s of RESERVED_SLUGS) {
    assert.equal(slugProblem(s), 'reserved', s);
    // Each reserved name is itself a well-formed label, so the list is what refuses it.
    assert.match(s, /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/);
  }
  for (const s of ['', 'Acme', 'acme_co', 'acme.co', 'acme/co', '-acme', 'acme-', 'a b', 'a'.repeat(64), 'acmé', 'acme\n', 'xn--acme', 'ab--cd'])
    assert.equal(slugProblem(s), 'malformed', JSON.stringify(s));
  for (const s of ['a', 'a1', 'acme-co-2', 'a'.repeat(63), 'wwww', 'api-2']) assert.equal(slugProblem(s), null, s);

  const ada = await founder();
  for (const name of ['API', ' Docs ', 'www', 'T', 'Me!'])
    assert.deepEqual(await createProject(ada, { idea: 'x', name }), { ok: false, reason: 'bad_name', problem: 'reserved' }, name);
  for (const name of ['!!!', '日本語', '---'])
    assert.deepEqual(await createProject(ada, { idea: 'x', name }), { ok: false, reason: 'bad_name', problem: 'malformed' }, name);
  assert.deepEqual(await listProjects(ada), { ok: true, projects: [] });
  // No caller picks the raw slug: a name is always passed through slugFromName.
  assert.equal(slugFromName('  Café Déjà Vu!! 2  '), 'cafe-deja-vu-2');
  assert.equal(slugFromName('a'.repeat(100)).length, 48);
  assert.equal(slugProblem(slugFromName('x'.repeat(47) + ' y z')), null);
  assert.equal((await created(ada, { idea: 'x', name: 'Acme_Co / Beta' })).slug, 'acme-co-beta');
});

test('a clash gets a suffix', { skip }, async () => {
  const [ada, bob] = [await founder(), await founder()];
  assert.equal((await created(ada, { idea: 'one', name: 'Clash' })).slug, 'clash');
  // Another founder, and the same founder again: each gets its own slug.
  assert.equal((await created(bob, { idea: 'two', name: 'Clash' })).slug, 'clash-2');
  assert.equal((await created(ada, { idea: 'three', name: 'clash' })).slug, 'clash-3');
  // Past -9 the ending is random, and still a valid slug.
  for (let i = 4; i <= 9; i++) await created(bob, { idea: 'more', name: 'Clash' });
  const late = await created(bob, { idea: 'late', name: 'Clash' });
  assert.match(late.slug, /^clash-[0-9a-f]{8}$/);
  // The longest name still leaves room for its suffix.
  const long = 'b'.repeat(80);
  await created(ada, { idea: 'long', name: long });
  const second = await created(ada, { idea: 'long', name: long });
  assert.equal(second.slug, 'b'.repeat(48) + '-2');
  // Two at once never share a slug.
  const both = await Promise.all([created(ada, { idea: 'r', name: 'Race' }), created(bob, { idea: 'r', name: 'Race' })]);
  assert.deepEqual(both.map((p) => p.slug).sort(), ['race', 'race-2']);
});

test('the resolver: no project, one project, several projects', { skip }, async () => {
  const ada = await founder();
  assert.deepEqual(await resolveProject(ada, undefined), { ok: false, reason: 'no_project' });
  const first = await created(ada, { idea: 'one', name: 'Resolver One' });
  for (const unnamed of [undefined, null, '', '  ']) {
    const r = await resolveProject(ada, unnamed);
    assert.equal(r.ok && r.project.id, first.id, JSON.stringify(unnamed));
  }
  // A second founder's idea under the same account: nothing assumes one project per builder.
  const second = await created(ada, { idea: 'none', name: 'Resolver Two' });
  assert.deepEqual(await resolveProject(ada, undefined), { ok: false, reason: 'which_project', slugs: ['resolver-one', 'resolver-two'] });
  const named = await resolveProject(ada, ' Resolver-Two ');
  assert.equal(named.ok && named.project.id, second.id);
  assert.equal(named.ok && named.project.stage, 'discover');
  assert.deepEqual(await resolveProject(ada, 'resolver-three'), NOT_FOUND);
  const list = await listProjects(ada);
  assert.deepEqual(list.ok && list.projects.map((p) => p.slug), ['resolver-one', 'resolver-two']);
  assert.equal(whichProjectLine(['resolver-one', 'resolver-two']), 'Which project? You have resolver-one, resolver-two.');
});

test('no linked builder: every call says sign in first, and nothing is written', { skip }, async () => {
  const [{ count: before }] = await sql()`SELECT count(*)::int AS count FROM brain_projects`;
  assert.deepEqual(await createProject(null, { idea: 'An idea' }), SIGN_IN);
  assert.deepEqual(await getProject(null, 'pipe-pay'), SIGN_IN);
  assert.deepEqual(await listProjects(null), SIGN_IN);
  assert.deepEqual(await resolveProject(null, undefined), SIGN_IN);
  assert.deepEqual(await resolveProject(null, 'pipe-pay'), SIGN_IN);
  const [{ count: after_ }] = await sql()`SELECT count(*)::int AS count FROM brain_projects`;
  assert.equal(after_, before);
  // The line is the record tool's own; with sign-in not configured there is no link to show.
  const [inst] = await sql()`INSERT INTO installations (token_hash) VALUES (${'brain-projects-' + Math.random()}) RETURNING id`;
  assert.deepEqual(await signInReply(inst.id as number, new Date('2026-12-08T12:00:00Z')), { show_to_builder: REMEMBER_YOU });
});

test('create refuses bad input and offers no way to set a Stripe key name, a stage or an owner', { skip }, async () => {
  const ada = await founder();
  const bad: unknown[] = [
    {}, { idea: '' }, { idea: '   ' }, { idea: 7 }, { idea: 'x'.repeat(IDEA_MAX + 1) }, { idea: 'x', name: '' }, { idea: 'x', name: 'n'.repeat(81) }, null, 'idea',
    { idea: 'x', stripe_test_key_name: 'STRIPE_OTHER' }, { idea: 'x', stripe_live_key_name: 'STRIPE_OTHER' }, { idea: 'x', stage: 'sell' },
    { idea: 'x', builder_id: 1 }, { idea: 'x', slug: 'www' }, { idea: 'x', currency: 'USD' },
  ];
  for (const input of bad) assert.deepEqual(await createProject(ada, input), { ok: false, reason: 'bad_input' }, JSON.stringify(input));
  assert.deepEqual(await listProjects(ada), { ok: true, projects: [] });
  // A project as callers read it never carries the key names; the row keeps its defaults.
  const p = await created(ada, { idea: 'x'.repeat(IDEA_MAX) });
  assert.equal(Object.keys(p).some((k) => k.includes('stripe')), false);
  const [row] = await sql()`SELECT stripe_test_key_name, stripe_live_key_name, builder_id FROM brain_projects WHERE id = ${p.id}`;
  assert.deepEqual({ ...row }, { stripe_test_key_name: 'STRIPE_SECRET_KEY', stripe_live_key_name: 'STRIPE_LIVE_SECRET_KEY', builder_id: ada });
});

test('lockProject holds the row until the transaction ends', { skip }, async () => {
  const ada = await founder();
  const p = await created(ada, { idea: 'lock', name: 'Lock Me' });
  const order: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let locked!: () => void;
  const gotLock = new Promise<void>((r) => (locked = r));
  const first = inTx(undefined, async (tx) => {
    const row = await lockProject(tx, ada, 'lock-me');
    assert.equal(row?.id, p.id);
    locked();
    await held;
    order.push('first done');
  });
  await gotLock;
  const second = inTx(undefined, async (tx) => {
    await lockProject(tx, ada, 'lock-me');
    order.push('second locked');
  });
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(order, []);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first done', 'second locked']);
});

test('the lines a founder reads are short and plain; a currency is stored lower-case', () => {
  for (const line of [NOT_FOUND_LINE, NO_PROJECT_LINE, whichProjectLine(['a', 'b'])]) {
    assert.ok(line.length <= 80, line);
    assert.equal(/[—\u{1F300}-\u{1FAFF}]/u.test(line), false, line);
  }
  assert.equal(normalizeCurrency('USD'), 'usd');
  assert.equal(normalizeCurrency(' Eur '), 'eur');
  assert.equal(normalizeCurrency('inr'), 'inr');
  for (const bad of ['', 'us', 'dollars', 'u$d', '123']) assert.equal(normalizeCurrency(bad), null, bad);
});

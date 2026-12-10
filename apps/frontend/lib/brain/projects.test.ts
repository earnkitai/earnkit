/**
 * Brain v1 A3: projects. Ownership fails closed (another founder's slug reads exactly like an unknown one), an idea
 * starts at intake, with or without an idea, slugs are safe and unique, a founder may have several projects, and a
 * caller with no linked builder is told to sign in.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { inTx, sql } from '../v5/db';
import { REMEMBER_YOU } from '../v6/record-tool';
import { mcpCall } from '../v5/fixtures/mcp-call';
import {
  IDEA_MAX,
  NOT_FOUND_LINE,
  NO_PROJECT_LINE,
  RESERVED_SLUGS,
  TRUST_WORDS,
  INFRA_LABELS,
  generatedSlug,
  createProject,
  getProject,
  LIVE_MAX,
  TOO_MANY_LIVE_LINE,
  TOO_MANY_TOTAL_LINE,
  TOTAL_MAX,
  listProjects,
  openProject,
  lockProject,
  normalSlug,
  normalizeCurrency,
  resolveProject,
  signInReply,
  slugFromName,
  slugProblem,
  BRAND_WORDS,
  PAYMENT_TAG,
  whichProjectLine,
  type Project,
} from './projects';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

// Sign-in is not configured unless a test sets it (the with-link case below).
const ENV_KEYS = ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET', 'EARNKIT_URL', 'EARNKIT_AUTH_SECRET'] as const;
let savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});
afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
});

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

test('"none" starts at intake with no idea', { skip }, async () => {
  for (const idea of ['none', 'None', '  NONE \n']) {
    const p = await created(await founder(), { idea });
    assert.equal(p.stage, 'intake', JSON.stringify(idea));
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
  // Fix round F4: a new slug is at least 3 long.
  for (const s of ['a', 'a1', 'q', 'zz', '42']) assert.equal(slugProblem(s), 'malformed', s);
  for (const s of ['abc', 'a1b', 'acme-co-2', 'a'.repeat(63), 'wwww', 'apiary-2']) assert.equal(slugProblem(s), null, s);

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
  assert.equal(named.ok && named.project.stage, 'intake');
  assert.deepEqual(await resolveProject(ada, 'resolver-three'), NOT_FOUND);
  const list = await listProjects(ada);
  assert.deepEqual(list.ok && list.projects.map((p) => p.slug), ['resolver-one', 'resolver-two']);
  assert.equal(whichProjectLine(['resolver-one', 'resolver-two']), 'Which project? You have resolver-one, resolver-two.');
});

test('with no name the resolver counts only live projects; a killed project is still found by name', { skip }, async () => {
  const ada = await founder();
  const dead = await created(ada, { idea: 'one', name: 'Live Dead' });
  const live = await created(ada, { idea: 'two', name: 'Live Alive' });
  await sql()`UPDATE brain_projects SET stage = 'killed' WHERE id = ${dead.id}`;
  const unnamed = await resolveProject(ada, undefined);
  assert.equal(unnamed.ok && unnamed.project.id, live.id);
  const named = await resolveProject(ada, 'live-dead');
  assert.deepEqual([named.ok && named.project.id, named.ok && named.project.stage], [dead.id, 'killed']);
  // Several live: only the live slugs are listed.
  await created(ada, { idea: 'three', name: 'Live Third' });
  assert.deepEqual(await resolveProject(ada, null), { ok: false, reason: 'which_project', slugs: ['live-alive', 'live-third'] });
  // None live (A4 fix round N7): the killed ones are listed, so one can be named and its next offer reached.
  await sql()`UPDATE brain_projects SET stage = 'killed' WHERE builder_id = ${ada}`;
  // v1.1 E: with none live it is no_project, the stopped ones named, so a new one can start or one can be named.
  assert.deepEqual(await resolveProject(ada, ''), { ok: false, reason: 'no_project', killed: ['live-dead', 'live-alive', 'live-third'] });
  assert.equal(((await listProjects(ada)) as { projects: Project[] }).projects.length, 3);
  // A founder with no project at all has none.
  assert.deepEqual(await resolveProject(await founder(), ''), { ok: false, reason: 'no_project' });
});

test('openProject: the marker says whether the project was made now; a retry and a second idea return the one there is', { skip }, async () => {
  const now = new Date('2026-12-09T12:00:00Z');
  const ada = await founder();
  const first = await openProject(ada, { idea: ' Invoices for plumbers ', name: 'Open One' }, now);
  assert.equal(first.ok && first.created, true);
  assert.deepEqual(first.ok && [first.project.slug, first.project.stage, first.project.idea_raw, first.project.stage_entered_at.getTime()], ['open-one', 'intake', 'Invoices for plumbers', now.getTime()]);
  // The retry: the same idea, with or without new_project, is the same project and never a second one.
  for (const input of [{ idea: 'Invoices for plumbers' }, { idea: 'Invoices for plumbers', name: 'Other Name' }, { idea: '  Invoices for plumbers\n', new_project: true }]) {
    const again = await openProject(ada, input, now);
    assert.deepEqual(again.ok && [again.project.id, again.created], [first.ok && first.project.id, false], JSON.stringify(input));
  }
  // Another idea without new_project: the project the founder already has.
  const other = await openProject(ada, { idea: 'Booking for groomers' }, now);
  assert.deepEqual(other.ok && [other.project.slug, other.created], ['open-one', false]);
  assert.equal(((await listProjects(ada)) as { projects: Project[] }).projects.length, 1);
  // With new_project it is made; then a new idea without it cannot pick between the two.
  const second = await openProject(ada, { idea: 'Booking for groomers', name: 'Open Two', new_project: true }, now);
  assert.deepEqual(second.ok && [second.project.slug, second.created], ['open-two', true]);
  assert.deepEqual(await openProject(ada, { idea: 'A third thing' }, now), { ok: false, reason: 'which_project', slugs: ['open-one', 'open-two'] });
  // "none" is a retry while its project has no idea.
  const bob = await founder();
  const none = await openProject(bob, { idea: 'none' }, now);
  assert.deepEqual(none.ok && [none.project.stage, none.project.idea_raw, none.created], ['intake', null, true]);
  const noneAgain = await openProject(bob, { idea: 'NONE', new_project: true }, now);
  assert.deepEqual(noneAgain.ok && [noneAgain.project.id, noneAgain.created], [none.ok && none.project.id, false]);
  // Brain v2.0: the idea the founder picks later becomes that project's idea; a second idea after it is not stored.
  const picked = await openProject(bob, { idea: 'Invoices for vets' }, now);
  assert.deepEqual(picked.ok && [picked.project.id, picked.project.idea_raw, picked.created, 'idea_ignored' in picked], [none.ok && none.project.id, 'Invoices for vets', false, false]);
  const later = await openProject(bob, { idea: 'Something else' }, now);
  assert.deepEqual(later.ok && [later.project.idea_raw, later.created, 'idea_ignored' in later && later.idea_ignored], ['Invoices for vets', false, true]);
  await sql()`UPDATE brain_projects SET idea_raw = NULL WHERE builder_id = ${bob}`;
  // A killed project is not "the one there is": the same idea starts again.
  await sql()`UPDATE brain_projects SET stage = 'killed' WHERE builder_id = ${bob}`;
  const fresh = await openProject(bob, { idea: 'none' }, now);
  assert.equal(fresh.ok && fresh.created, true);
  assert.notEqual(fresh.ok && fresh.project.id, none.ok && none.project.id);
  // Bad input, a bad name and no builder read as createProject reads them, and make nothing.
  const cy = await founder();
  assert.deepEqual(await openProject(null, { idea: 'x' }, now), SIGN_IN);
  assert.deepEqual(await openProject(2147483000, { idea: 'x' }, now), SIGN_IN);
  for (const input of [{}, { idea: '' }, { idea: 'x', new_project: 'yes' }, { idea: 'x', stage: 'sell' }, { idea: 'x\u0000' }, null])
    assert.deepEqual(await openProject(cy, input, now), { ok: false, reason: 'bad_input' }, JSON.stringify(input));
  assert.deepEqual(await openProject(cy, { idea: 'x', name: 'Stripe Pay' }, now), { ok: false, reason: 'bad_name', problem: 'reserved' });
  assert.deepEqual(await listProjects(cy), { ok: true, projects: [] });
  // Two at once with one idea: one project, made once.
  const both = await Promise.all([openProject(cy, { idea: 'Raced' }, now), openProject(cy, { idea: 'Raced' }, now)]);
  assert.deepEqual(both.map((r) => r.ok && r.created).sort(), [false, true]);
  assert.equal(((await listProjects(cy)) as { projects: Project[] }).projects.length, 1);
});

test('the caps: at most 3 live projects and 10 in all for one founder', { skip }, async () => {
  assert.deepEqual([LIVE_MAX, TOTAL_MAX], [3, 10]);
  const now = new Date('2026-12-09T12:00:00Z');
  const ada = await founder();
  for (let i = 1; i <= 3; i++) {
    const r = await openProject(ada, { idea: `Idea ${i}`, new_project: true }, now);
    assert.equal(r.ok && r.created, true, String(i));
  }
  assert.deepEqual(await openProject(ada, { idea: 'Idea 4', new_project: true }, now), { ok: false, reason: 'too_many', limit: 'live' });
  // A retry of an idea already there is still answered at the cap.
  const retry = await openProject(ada, { idea: 'Idea 2', new_project: true }, now);
  assert.equal(retry.ok && retry.created, false);
  // Killing one makes room, until there are 10 in all.
  for (let total = 4; total <= 10; total++) {
    await sql()`UPDATE brain_projects SET stage = 'killed' WHERE id = (SELECT min(id) FROM brain_projects WHERE builder_id = ${ada} AND stage <> 'killed')`;
    const r = await openProject(ada, { idea: `Idea ${total}`, new_project: true }, now);
    assert.equal(r.ok && r.created, true, String(total));
  }
  await sql()`UPDATE brain_projects SET stage = 'killed' WHERE builder_id = ${ada}`;
  for (const input of [{ idea: 'Idea 11' }, { idea: 'Idea 11', new_project: true }, { idea: 'none' }])
    assert.deepEqual(await openProject(ada, input, now), { ok: false, reason: 'too_many', limit: 'total' }, JSON.stringify(input));
  assert.equal(((await listProjects(ada)) as { projects: Project[] }).projects.length, 10);
  // Another founder's count is their own.
  const bob = await openProject(await founder(), { idea: 'Idea 1' }, now);
  assert.equal(bob.ok && bob.created, true);
  for (const line of [TOO_MANY_LIVE_LINE, TOO_MANY_TOTAL_LINE]) {
    assert.ok(line.length <= 80, line);
    assert.equal(/[—\u{1F300}-\u{1FAFF}]/u.test(line), false, line);
  }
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

test('the sign-in reply puts the link in the line the founder reads, as the record tool does', { skip }, async () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const [inst] = await sql()`INSERT INTO installations (token_hash) VALUES (${'brain-projects-' + Math.random()}) RETURNING id`;
  const id = inst.id as number;
  // No link: the plain line and no sign_in field.
  const plain = await signInReply(id, now);
  assert.deepEqual(plain, { show_to_builder: 'Sign in once and I remember you.' });
  // With sign-in configured: the link is in the line, and in `sign_in`.
  Object.assign(process.env, { GITHUB_OAUTH_CLIENT_ID: 'Iv1.client', GITHUB_OAUTH_CLIENT_SECRET: 'shh', EARNKIT_URL: 'https://earnkit.test/', EARNKIT_AUTH_SECRET: 'brain-projects-test-secret' });
  const r = await signInReply(id, now);
  assert.match(r.sign_in ?? '', /^https:\/\/earnkit\.test\/link\/[A-Za-z0-9_-]{16,}$/);
  assert.equal(r.show_to_builder, `Sign in once at ${r.sign_in} and I remember you.`);
  // Word for word the record tool's own unlinked get, for the same installation.
  const record = await mcpCall({ installationId: id, builderId: null, now }, 'record', { get: true });
  assert.equal(record.reply!.show_to_builder, r.show_to_builder);
  assert.equal(record.reply!.sign_in, r.sign_in);
});

test('a NUL byte or other control character is bad input or not found, never a database error', { skip }, async () => {
  const ada = await founder();
  await created(ada, { idea: 'Control characters', name: 'Nul Test' });
  // In the create input: refused before any write. Tab and newline are plain text.
  for (const c of ['\u0000', '\u0001', '\u0008', '\u000b', '\u000c', '\u001b', '\u001f', '\u007f']) {
    assert.deepEqual(await createProject(ada, { idea: `An idea${c} with a control character` }), { ok: false, reason: 'bad_input' }, JSON.stringify(c));
    assert.deepEqual(await createProject(ada, { idea: 'An idea', name: `Na${c}me` }), { ok: false, reason: 'bad_input' }, JSON.stringify(c));
  }
  assert.deepEqual(await createProject(ada, { idea: '\u0000' }), { ok: false, reason: 'bad_input' });
  assert.deepEqual((await listProjects(ada) as { projects: Project[] }).projects.map((p) => p.slug), ['nul-test']);
  const kept = await created(ada, { idea: 'Line one\r\nLine two\twith a tab\rLine three', name: 'Kept Lines' });
  assert.equal(kept.idea_raw, 'Line one\nLine two\twith a tab\nLine three');
  // In a slug: not found, by every read, with no query made (a NUL in a parameter would make Postgres throw).
  for (const slug of ['nul-test\u0000', '\u0000', 'nul\u0000test', 'nul-test\u0001', 'x'.repeat(5000)]) {
    assert.deepEqual(await getProject(ada, slug), NOT_FOUND, JSON.stringify(slug.slice(0, 20)));
    assert.deepEqual(await resolveProject(ada, slug), NOT_FOUND, JSON.stringify(slug.slice(0, 20)));
    assert.equal(await inTx(undefined, (tx) => lockProject(tx, ada, slug)), null, JSON.stringify(slug.slice(0, 20)));
  }
  // The proof that no query is made: a database handle that throws when used.
  const noDb = (() => {
    throw new Error('queried');
  }) as unknown as ReturnType<typeof sql>;
  assert.deepEqual(await getProject(ada, 'nul-test\u0000', noDb), NOT_FOUND);
  assert.deepEqual(await resolveProject(ada, 'Nul Test', noDb), NOT_FOUND);
  assert.equal(await lockProject(noDb as never, ada, 'nul_test'), null);
  await assert.rejects(getProject(ada, 'nul-test', noDb), /queried/);
  assert.equal(normalSlug(' Nul-Test '), 'nul-test');
  for (const bad of ['', 'nul test', 'nul-test\u0000', '-nul', 7, null, undefined]) assert.equal(normalSlug(bad), null, JSON.stringify(bad));
});

test('a slug that reads as EarnKit, a payment company or a mail or name server is refused', { skip }, async () => {
  for (const w of ['earnkit', 'stripe', 'admin', 'support', 'billing', 'login', 'secure', 'official', 'verify', 'payment', 'checkout', 'account', 'security']) {
    assert.ok(TRUST_WORDS.includes(w) || BRAND_WORDS.includes(w), w);
    for (const s of [w, `${w}-pay`, `acme-${w}`, `acme-${w}-2`, `my-${w}-page`]) assert.equal(slugProblem(s), 'reserved', s);
  }
  assert.equal(TRUST_WORDS.length, 13);
  for (const s of ['www', 'www2', 'www10', 'mail', 'mail1', 'ns', 'ns1', 'ns3', 'ns42', 'mx', 'mx0', 'mx10']) assert.equal(slugProblem(s), 'reserved', s);
  // A brand word anywhere, with hyphens and digits dropped; another trust word as a part with digits or a plural "s".
  for (const s of ['stripe2-checkout', 'earnkitsupport', 'stripe-payments', 'stripes', 'earnkitty', 'earn-kit', 'my-pay-pal', 'paypal-me', 'tokenfi2', 's3tripe',
    'acme-payments', 'acme-admin2', 'support1-desk', 'my-accounts', '2login', 'acme-billing9s'])
    assert.equal(slugProblem(s), 'reserved', s);
  assert.deepEqual([...BRAND_WORDS], ['earnkit', 'stripe', 'paypal', 'tokenfi']);
  // A4 fix round: a trust word anywhere in the slug is refused, hyphens dropped and look-alike digits read as letters
  // (0 o, 1 i, 3 e, 4 a, 5 s, 7 t); so is a slug whose first part is an infrastructure label. A longer word that
  // holds one by chance is refused too: the founder picks another name.
  assert.deepEqual([...TRUST_WORDS], ['login', 'signin', 'checkout', 'support', 'secure', 'official', 'verify', 'verified', 'billing', 'payment', 'account', 'admin', 'security']);
  // A7 fixes: seven more first parts, and i, l and 1 read as one letter.
  assert.deepEqual([...INFRA_LABELS], ['www', 'mail', 'ns', 'mx', 'api', 'mcp', 'docs', 'app', 'brain', 'cdn', 'static', 'status', 'email', 'smtp', 'auth', 'oauth', 'dashboard', 'help', 'pay']);
  for (const s of ['strlpe', 'paypa1', 'paypai', 'bi11ing', 'logln', 'earnklt', 'str1pe-shop', 'my-paypai', 'slgnin', 'offlcial', 'verlfy-me', 'adm1n', 'admln', 'b1lling', 'earnk1t', 'tokenfl',
    'email-me', 'smtp-relay', 'auth-2', 'oauth-app', 'dashboard-x', 'help-desk', 'pay-me', 'pay2-now'])
    assert.equal(slugProblem(s), 'reserved', s);
  // Look-alikes made of other letters are out of reach of a word list: accepted.
  for (const s of ['eamkit', 'stnpe', 'emails', 'helper-bots', 'paying-guests', 'author-tools', 'dashboards']) assert.equal(slugProblem(s), null, s);
  for (const s of ['stripe2-pay', 'earnkit2', 'earnkitsupport', 'getearnkit', 'officialstripe', 'securepay', 'supports', 'logins', 'admins', 'administrator', 'verified',
    'my-payments', 'my-accounts', 'str1pe', 'earnk1t', 'earn-kit', 'log-in', 'sign-in', 'www-2', 'mail-server', 'ns1-x', 'api-docs', 'mcp-server', 'brain-api',
    'administer', 'supporters', 'accounting', 'mx-tools', 'verified-plumbers', 'api-2', 's7r1p3', 'p4yp4l', '5ecure-shop', 'l0g1n-page', 'st1ripe', 'pay-ment', 'app-2', 'cdn9-files', 'docs-site',
    'static-pages', 'status-board', '70k3nf1'])
    assert.equal(slugProblem(s), 'reserved', s);
  // An infrastructure label is refused as the first part only, and only as the whole part.
  for (const s of ['nsfw-filter', 'mailroom', 'wwwx', 'apple-pie', 'my-api', 'docsy', 'statuses', 'dog-groomers', 'groom-book', 'second-idea', 'acme-co-2'])
    assert.equal(slugProblem(s), null, s);
  // A generated slug always passes: the generator draws again until its own output does.
  for (let i = 0; i < 2000; i++) {
    const slug = generatedSlug();
    assert.match(slug, /^p-[0-9a-f]{10}$/);
    assert.equal(slugProblem(slug), null, slug);
  }
  // A generated slug always passes: its parts are "p" and hex digits.
  for (let i = 0; i < 200; i++) {
    const hex = Array.from({ length: 10 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
    assert.equal(slugProblem(`p-${hex}`), null, hex);
  }
  const ada = await founder();
  for (const name of ['Stripe Billing', 'EarnKit Support', 'Acme Official', 'secure checkout', 'WWW2', 'Mail1', 'ns1'])
    assert.deepEqual(await createProject(ada, { idea: 'x', name }), { ok: false, reason: 'bad_name', problem: 'reserved' }, name);
  for (const name of ['a', 'Zz', '42'])
    assert.deepEqual(await createProject(ada, { idea: 'x', name }), { ok: false, reason: 'bad_name', problem: 'malformed' }, name);
  assert.deepEqual(await listProjects(ada), { ok: true, projects: [] });
  assert.match((await created(ada, { idea: 'An idea with no name' })).slug, /^p-[0-9a-f]{10}$/);
  // A clash suffix never makes a refused slug out of a good one.
  assert.equal((await created(ada, { idea: 'x', name: 'Trusty' })).slug, 'trusty');
  assert.equal((await created(ada, { idea: 'y', name: 'Trusty' })).slug, 'trusty-2');
});

test('lockProject reads a slug the way the resolver does', { skip }, async () => {
  const [ada, bob] = [await founder(), await founder()];
  const p = await created(ada, { idea: 'lock by any case', name: 'Lock Case' });
  for (const slug of ['lock-case', 'Lock-Case', '  LOCK-CASE \n']) {
    const resolved = await resolveProject(ada, slug);
    assert.equal(resolved.ok && resolved.project.id, p.id, JSON.stringify(slug));
    const locked = await inTx(undefined, (tx) => lockProject(tx, ada, slug));
    assert.equal(locked?.id, p.id, JSON.stringify(slug));
    // Still the founder's own only.
    assert.equal(await inTx(undefined, (tx) => lockProject(tx, bob, slug)), null);
  }
  assert.equal(await inTx(undefined, (tx) => lockProject(tx, ada, 'lock case')), null);
});

test('create refuses bad input and offers no way to set a Stripe key name, a stage or an owner', { skip }, async () => {
  const ada = await founder();
  const bad: unknown[] = [
    {}, { idea: '' }, { idea: '   ' }, { idea: 7 }, { idea: 'x'.repeat(IDEA_MAX + 1) }, { idea: 'x', name: '' }, { idea: 'x', name: 'n'.repeat(81) }, null, 'idea',
    { idea: 'x', stripe_test_key_name: 'STRIPE_OTHER' }, { idea: 'x', stripe_live_key_name: 'STRIPE_OTHER' }, { idea: 'x', stage: 'sell' },
    { idea: 'x', builder_id: 1 }, { idea: 'x', slug: 'www' }, { idea: 'x', currency: 'USD' },
  ];
  for (const input of bad)
    assert.deepEqual(await createProject(ada, input), input && typeof input === 'object' && String((input as { idea?: unknown }).idea).length > IDEA_MAX ? { ok: false, reason: 'bad_input', problem: 'idea_too_long' } : { ok: false, reason: 'bad_input' }, JSON.stringify(input).slice(0, 80));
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

test('Phase B fix round: a new project gets a payment tag of its own, and the tag is not reissued when a slug is', { skip }, async () => {
  const ada = await founder();
  const first = await createProject(ada, { idea: 'A booking page for dog groomers', name: 'Tag Reuse Check' });
  assert.ok(first.ok);
  assert.match(first.project.payment_tag, PAYMENT_TAG);
  assert.equal(first.project.slug, 'tag-reuse-check');
  assert.equal((await getProject(ada, 'tag-reuse-check') as { project: Project }).project.payment_tag, first.project.payment_tag);
  // The account's projects are deleted (as an account delete does); the slug is free again, the tag is not given again.
  await sql()`DELETE FROM brain_projects WHERE id = ${first.project.id}`;
  const grace = await founder();
  const second = await createProject(grace, { idea: 'Something else', name: 'Tag Reuse Check' });
  assert.ok(second.ok);
  assert.equal(second.project.slug, 'tag-reuse-check');
  assert.match(second.project.payment_tag, PAYMENT_TAG);
  assert.notEqual(second.project.payment_tag, first.project.payment_tag);
  assert.notEqual(second.project.payment_tag, second.project.slug);
});

test('a new project takes its four settings from the founder\'s latest other project, and the defaults when there is none', { skip }, async () => {
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${Math.floor(Math.random() * 2e9)}, ${'brain-settings-' + Math.random()}) RETURNING id`;
  const id = b.id as number;
  const settings = (p: Project) => [p.time_zone, p.brief_time, p.usage_share_pct, p.usage_reset_dow];
  const first = await createProject(id, { idea: 'Invoices for plumbers' });
  assert.ok(first.ok);
  assert.deepEqual(settings(first.project), ['Asia/Kolkata', '09:30', 75, 1]);
  // The operator sets the first project; an older project's values are not the ones taken.
  await sql()`UPDATE brain_projects SET time_zone = 'America/New_York', brief_time = '07:30', usage_share_pct = 60, usage_reset_dow = 0 WHERE id = ${first.project.id}`;
  const second = await createProject(id, { idea: 'Booking for groomers' });
  assert.ok(second.ok);
  assert.deepEqual(settings(second.project), ['America/New_York', '07:30', 60, 0]);
  await sql()`UPDATE brain_projects SET usage_reset_dow = 3 WHERE id = ${second.project.id}`;
  const third = await createProject(id, { idea: 'none' });
  assert.ok(third.ok);
  assert.deepEqual(settings(third.project), ['America/New_York', '07:30', 60, 3]);
  // Another founder's settings are never taken.
  const [o] = await sql()`INSERT INTO builders (github_id, login) VALUES (${Math.floor(Math.random() * 2e9)}, ${'brain-settings-' + Math.random()}) RETURNING id`;
  const other = await createProject(o.id as number, { idea: 'Tax help' });
  assert.ok(other.ok);
  assert.deepEqual(settings(other.project), ['Asia/Kolkata', '09:30', 75, 1]);
});

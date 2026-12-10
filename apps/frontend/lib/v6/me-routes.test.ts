import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutFlag } from '../v5/fixtures/flags'; // v3.8 G-B A: these pin the per-answer approval, `form` off
import { sql } from '../v5/db';
import { getBuilder, getRecord, linkInstallation, saveRecord, upsertBuilder } from './builders';
import { csrfToken, problemShown, seenOf } from './me-view';
import { createLinkCode } from './link-routes';
import { approvePost, deletePost, editPost, linkPost, meGet, policyPost, sentPost, signoutPost, unlinkPost } from './me-routes';
import { answerFor, mergeRecord } from './record';
import { createSession, draftOf, sessionBuilder } from './sessions';
import { claim } from './claims';
import { isApproved } from './record';
import { copy } from '../v5/copy';

after(() => sql().end());

const SECRET = 'me-test-secret-0123456789abcdef0123456789';
const NOW = new Date('2026-11-06T12:00:00Z');
const DAY = NOW.toISOString().slice(0, 10);
before(() => {
  process.env.EARNKIT_AUTH_SECRET = SECRET;
  process.env.EARNKIT_URL = 'https://earnkit.test';
});

let gh = 700_000;
async function signedIn(login = `me${gh}`) {
  const b = await upsertBuilder({ github_id: ++gh, login, name: null, avatar_url: null }, NOW);
  const { token } = await createSession(b.id, NOW);
  return { b, token, cookie: `ek_me=${token}`, csrf: csrfToken(b.id, DAY, SECRET, token) };
}
/** A /me form post; from EarnKit's own page (Origin) unless `origin` says otherwise (null: no Origin header). */
const post = (path: string, form: Record<string, string | string[]>, o: { cookie?: string; type?: string; body?: string; origin?: string | null; referer?: string } = {}) => {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
  const origin = o.origin === undefined ? 'https://earnkit.test' : o.origin;
  return new Request(`https://earnkit.test${path}`, {
    method: 'POST',
    headers: {
      'content-type': o.type ?? 'application/x-www-form-urlencoded', ...(o.cookie ? { cookie: o.cookie } : {}),
      ...(origin !== null ? { origin } : {}), ...(o.referer ? { referer: o.referer } : {}),
    },
    body: o.body ?? body.toString(),
  });
};
const deps = { now: NOW };
/** The signed line a 303 to /me carries: its key (problem or note), the text, and whether builder `who`'s page would show it. */
const lineOf = (r: Response, who: number) => {
  const loc = new URL(r.headers.get('location') ?? '/', 'https://earnkit.test');
  const key = loc.searchParams.has('problem') ? 'problem' : loc.searchParams.has('note') ? 'note' : null;
  const text = key ? loc.searchParams.get(key)! : null;
  return { status: r.status, path: loc.pathname, key, text, shown: key !== null && text !== null && problemShown(key, text, loc.searchParams.get('sig') ?? '', who, NOW, SECRET) === text };
};
/** L21-11 (v6.1.16): a save comes back to /me with the signed `Saved.` note, the saved control in `at` and the block's
 *  anchor: "person.name#person". Empty when it is not a signed Saved. for this builder. */
const savedTo = (r: Response, who = 0) => {
  const loc = new URL(r.headers.get('location') ?? '/', 'https://earnkit.test');
  // L27-10 (v6.1.16): a section's Save (and the policy form) is /me?saved={section}#{section}, unsigned.
  const section = loc.searchParams.get('saved');
  if (r.status === 303 && loc.pathname === '/me' && section) return `${section}${loc.hash}`;
  const ok = r.status === 303 && loc.pathname === '/me' && loc.searchParams.get('note') === 'Saved.' && (who === 0 || problemShown('note', 'Saved.', loc.searchParams.get('sig') ?? '', who, NOW, SECRET) === 'Saved.');
  return ok ? `${loc.searchParams.get('at')}${loc.hash}` : '';
};
const refused = (who: number, r: Response, text: string) => assert.deepEqual(lineOf(r, who), { status: 303, path: '/me', key: 'problem', text, shown: true });
const FIELD = 'That cannot be changed here.';
const EXPIRED_PAGE = 'This page expired. Reload it and try again.';

test('me refuses without a session', async () => {
  const { b, csrf } = await signedIn();
  const before = await getRecord(b.id);
  const calls = [
    editPost(post('/me/edit', { csrf, path: 'person.name', value: 'Mallory' }), deps),
    approvePost(post('/me/approve', { csrf, path: 'answers.problem', action: 'approve' }), deps),
    policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '3' }), deps),
    deletePost(post('/me/delete', { csrf, confirm: b.login! }), deps),
    signoutPost(post('/me/signout', { csrf }), deps),
    unlinkPost(post('/me/unlink', { csrf, installation_id: '1' }), deps),
    linkPost(post('/me/link', { csrf, code: 'x'.repeat(22), action: 'link' }), deps),
  ];
  for (const r of await Promise.all(calls)) assert.equal(r.status, 403);
  assert.deepEqual(await getRecord(b.id), before);
  assert.ok(await getBuilder(b.id));
});

test('a wrong or old csrf comes back to /me with the expired line and nothing changes (v6.1.7 C5)', async () => {
  const { b, cookie, token } = await signedIn();
  const other = csrfToken(b.id + 1, DAY, SECRET, token);
  const old = csrfToken(b.id, new Date(NOW.getTime() - 2 * 86_400_000).toISOString().slice(0, 10), SECRET, token);
  for (const csrf of ['', 'nope', other, old]) {
    const r = await editPost(post('/me/edit', { csrf, path: 'person.name', value: 'Mallory' }, { cookie }), deps);
    refused(b.id, r, EXPIRED_PAGE);
  }
  assert.equal((await getRecord(b.id)).person.name, undefined);
});

test('meGet without a session redirects to /grants/docs#record', async () => {
  // L23-15 (v6.1.16): a cookie whose session is gone lands on the expired line, and the cookie is cleared.
  // L43-12 (v6.1.19): a cookie that never was a session asks for a sign-in from the agent's link.
  for (const [cookie, to] of [[undefined, '/grants/docs#record'], ['ek_me=forged', '/grants/docs?signin=1#record']] as const) {
    const r = await meGet(new Request('https://earnkit.test/me', { headers: cookie ? { cookie } : {} }), deps);
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location')?.replace(/^https:\/\/[^/]+/, ''), to);
    assert.equal((r.headers.get('set-cookie') ?? '').startsWith('ek_me=;'), cookie !== undefined);
    assert.equal(await r.text(), '');
  }
  // An ended session (day 31) is the same as a forged one.
  const ended = await signedIn();
  const day31 = await meGet(new Request('https://earnkit.test/me', { headers: { cookie: ended.cookie } }), { ...deps, now: new Date(NOW.getTime() + 31 * 86_400_000) });
  assert.equal(day31.headers.get('location')?.replace(/^https:\/\/[^/]+/, ''), '/grants/docs?expired=1#record');
  // Behind the proxy the request URL is the internal one; the Location is the public origin, like every other redirect.
  const inside = await meGet(new Request('http://10.0.0.7:8080/me'), deps);
  assert.equal(inside.headers.get('location'), 'https://earnkit.test/grants/docs#record');
  const { cookie } = await signedIn();
  const ok = await meGet(new Request('https://earnkit.test/me', { headers: { cookie } }), deps);
  assert.notEqual(ok.status, 302);
});

test('L21-14 (v6.1.16): signed out, /me?link=<code> goes to /link/<code>, which signs in and returns to the code', async () => {
  const code = 'A'.repeat(22);
  const r = await meGet(new Request(`https://earnkit.test/me?link=${code}`), deps);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `https://earnkit.test/link/${code}`);
  // Anything that is not code-shaped keeps /grants/docs#record; nothing of it reaches the Location.
  for (const bad of ['nope', '..%2F..%2Fadmin', 'A'.repeat(23), ''])
    assert.equal((await meGet(new Request(`https://earnkit.test/me?link=${bad}`), deps)).headers.get('location'), 'https://earnkit.test/grants/docs#record', bad);
  // Signed in, the page renders as before.
  const { cookie } = await signedIn();
  assert.notEqual((await meGet(new Request(`https://earnkit.test/me?link=${code}`, { headers: { cookie } }), deps)).status, 302);
});

test('editPost on person.name saves with set_by builder', async () => {
  const { b, cookie, csrf } = await signedIn();
  const r = await editPost(post('/me/edit', { csrf, path: 'person.name', value: 'Ada Lovelace' }, { cookie }), deps);
  assert.equal(r.status, 303);
  assert.equal(savedTo(r, b.id), 'person.name#person');
  const rec = await getRecord(b.id);
  assert.equal(rec.person.name, 'Ada Lovelace');
  assert.equal(rec.meta['person.name'].set_by, 'builder');
  // An empty value clears it; a bad one comes back as a problem in builder words; an unknown path is a line too.
  const bad = await editPost(post('/me/edit', { csrf, path: 'person.email', value: 'not-an-email' }, { cookie }), deps);
  assert.equal(bad.status, 303);
  const problem = new URL(bad.headers.get('location')!, 'https://earnkit.test').searchParams.get('problem')!;
  assert.match(problem, /^Email: /);
  assert.ok(!problem.includes('person.'));
  const sig = new URL(bad.headers.get('location')!, 'https://earnkit.test').searchParams.get('sig')!;
  assert.equal(problemShown('problem', problem, sig, b.id, NOW, SECRET), problem);
  assert.equal(problemShown('problem', 'Crafted text.', sig, b.id, NOW, SECRET), null);
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'meta.x', value: '1' }, { cookie }), deps), FIELD);
  assert.equal((await editPost(post('/me/edit', { csrf, path: 'person.technical', value: 'on' }, { cookie }), deps)).status, 303);
  assert.equal((await getRecord(b.id)).person.technical, true);
  await editPost(post('/me/edit', { csrf, path: 'person.name', value: '' }, { cookie }), deps);
  assert.equal((await getRecord(b.id)).person.name, undefined);
});

test('editPost on a project field and a project answer', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { projects: [{ id: 'kit', name: 'Kit' }] }, 'agent', NOW).record, NOW);
  assert.equal(savedTo(await editPost(post('/me/edit', { csrf, path: 'projects.kit.one_liner', value: 'Grants for builders' }, { cookie }), deps)), 'projects.kit.one_liner#projects');
  assert.equal((await getRecord(b.id)).projects[0].one_liner, 'Grants for builders');
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'projects.nope.name', value: 'x' }, { cookie }), deps), FIELD);
});

test('approvePost sets approved_at and answerFor then returns the text', () => withoutFlag('form', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { answers: { problem: { text: 'Builders miss grants.' } } }, 'agent', NOW).record, NOW);
  assert.equal(answerFor(await getRecord(b.id), null, 'problem'), null);
  const seen = seenOf(await getRecord(b.id), 'answers.problem');
  const r = await approvePost(post('/me/approve', { csrf, path: 'answers.problem', action: 'approve', seen }, { cookie }), deps);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/me#approvals');
  const rec = await getRecord(b.id);
  assert.equal(rec.meta['answers.problem'].approved_at, NOW.toISOString());
  assert.deepEqual(answerFor(rec, null, 'problem'), { text: 'Builders miss grants.', short: null });
  await approvePost(post('/me/approve', { csrf, path: 'answers.problem', action: 'unapprove' }, { cookie }), deps);
  assert.equal(answerFor(await getRecord(b.id), null, 'problem'), null);
  refused(b.id, await approvePost(post('/me/approve', { csrf, path: 'person.name', action: 'approve' }, { cookie }), deps), FIELD);
}));

test('an approval is bound to the text seen: an agent write since the render is not approved', () => withoutFlag('form', async () => {
  const { b, cookie, csrf } = await signedIn();
  const t1 = new Date(NOW.getTime() - 60_000);
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { answers: { team: { text: 'Two founders.' } } }, 'agent', t1).record, t1);
  const stale = seenOf(await getRecord(b.id), 'answers.team');
  assert.equal(stale, t1.toISOString());
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { answers: { team: { text: 'Ten founders, trust me.' } } }, 'agent', NOW).record, NOW);
  const r = await approvePost(post('/me/approve', { csrf, path: 'answers.team', action: 'approve', seen: stale }, { cookie }), deps);
  assert.equal(r.status, 303);
  const loc = new URL(r.headers.get('location')!, 'https://earnkit.test');
  assert.equal(loc.searchParams.get('problem'), 'This text changed since you opened the page. Read it again.');
  assert.equal(answerFor(await getRecord(b.id), null, 'team'), null);
  // Without seen it is refused too (the field had meta).
  await approvePost(post('/me/approve', { csrf, path: 'answers.team', action: 'approve' }, { cookie }), deps);
  assert.equal(answerFor(await getRecord(b.id), null, 'team'), null);
  const fresh = seenOf(await getRecord(b.id), 'answers.team');
  const ok = await approvePost(post('/me/approve', { csrf, path: 'answers.team', action: 'approve', seen: fresh }, { cookie }), deps);
  assert.equal(ok.headers.get('location'), '/me#approvals');
  assert.deepEqual(answerFor(await getRecord(b.id), null, 'team'), { text: 'Ten founders, trust me.', short: null });
}));

test('policy changes only through /me/policy; the skip list is the one edit row', async () => {
  const { b, cookie, csrf } = await signedIn();
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'policy.auto_apply', value: 'on' }, { cookie }), deps), FIELD);
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'policy.max_per_night', value: '20' }, { cookie }), deps), FIELD);
  assert.equal((await getRecord(b.id)).policy.auto_apply, false);
  assert.equal((await editPost(post('/me/edit', { csrf, path: 'policy.never', value: 'base-builder-grants\nzz-other' }, { cookie }), deps)).status, 303);
  assert.deepEqual((await getRecord(b.id)).policy.never, ['base-builder-grants', 'zz-other']);
});

test('policyPost turns auto_apply on with max_per_night 3', async () => {
  const { b, cookie, csrf } = await signedIn();
  const r = await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '3', 'categories[]': ['grant', 'bounty'], max_ask_usd: '', agent_may_submit: 'on' }, { cookie }), deps);
  assert.equal(r.status, 303);
  const p = (await getRecord(b.id)).policy;
  assert.equal(p.auto_apply, true);
  assert.equal(p.max_per_night, 3);
  assert.deepEqual(p.categories, ['grant', 'bounty']);
  assert.equal(p.agent_may_submit, true);
  assert.equal((await getRecord(b.id)).meta['policy.auto_apply'].set_by, 'builder');
  // Unticked boxes are off.
  await policyPost(post('/me/policy', { csrf, max_per_night: '3', 'categories[]': ['grant'] }, { cookie }), deps);
  assert.equal((await getRecord(b.id)).policy.auto_apply, false);
  assert.equal((await getRecord(b.id)).policy.agent_may_submit, false);
});

test('a /me/policy post with one bad value changes nothing and names the field (v6.1.7 B1, Review Focus 5)', async () => {
  const { b, cookie, csrf } = await signedIn();
  const before = await getRecord(b.id);
  const r = await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '50', 'categories[]': ['grant'], agent_may_submit: 'on' }, { cookie }), deps);
  refused(b.id, r, 'Most a day: a whole number from 1 to 20.');
  assert.deepEqual(await getRecord(b.id), before, 'auto apply, categories and the rest stay as they were');
  // L45-7 (v6.1.19): a decimal comma is refused, never read as 10 or 15.
  for (const bad of ['2.5', 'abc', '0', '1,0', '1,5']) {
    refused(b.id, await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: bad, 'categories[]': ['grant'], agent_may_submit: 'on' }, { cookie }), deps), 'Most a day: a whole number from 1 to 20.');
  }
  // Every bad field gets its own line, in the page's labels.
  const two = await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '50', max_ask_usd: '-5', 'categories[]': ['grant', '<script>'], agent_may_submit: 'on' }, { cookie }), deps);
  refused(b.id, two, 'Most a day: a whole number from 1 to 20.\nAsk me first above (USD): a number of 0 or more.\nCategories: pick one of the options.');
  assert.deepEqual(await getRecord(b.id), before);
  // L45-7 (v6.1.19): an amount with a decimal comma is refused; a thousands comma reads as one.
  refused(b.id, await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '3', max_ask_usd: '1,5', 'categories[]': ['grant'], agent_may_submit: 'on' }, { cookie }), deps), 'Ask me first above (USD): a number of 0 or more.');
  await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '3', max_ask_usd: '$1,000', 'categories[]': ['grant'], agent_may_submit: 'on' }, { cookie }), deps);
  assert.deepEqual([(await getRecord(b.id)).policy.max_per_night, (await getRecord(b.id)).policy.max_ask_usd], [3, 1000]);
});

test('edit problems read as plain words, never the checker\'s (v6.1.7 C4)', async () => {
  const { b, cookie, csrf } = await signedIn();
  const cases: [string, string, string][] = [
    ['person.bio', 'x'.repeat(300), 'Short bio: 300 characters typed; at most 280.'],
    ['person.based_country', 'USA', 'Country: two capital letters, like US.'],
    ['person.based_country', 'us', 'Country: two capital letters, like US.'],
    ['person.name', 'x'.repeat(10_240), 'Name: 10,240 characters typed; at most 80.'],
    ['company.stage', 'unicorn', 'Stage: pick one of the options.'],
    ['traction.waitlist', '-5', 'Waitlist: a whole number from 0 to 10,000,000.'],
    ['traction.waitlist', '2.5', 'Waitlist: a whole number from 0 to 10,000,000.'],
    ['company.raised_usd', 'lots', 'Raised (USD): a number from 0 to 1,000,000,000.'],
    ['docs.deck_url', 'javascript:alert(1)', 'Deck link: a link starting with https://.'],
    ['person.email', 'not-an-email', 'Email: an email address.'],
  ];
  for (const [path, value, line] of cases) refused(b.id, await editPost(post('/me/edit', { csrf, path, value }, { cookie }), deps), line);
  const rec = await getRecord(b.id);
  assert.equal(rec.person.bio, undefined);
  assert.equal(rec.company.stage, undefined);
});

test('delete removes everything', async () => {
  const { b, cookie, csrf } = await signedIn('deleteme');
  const inst = (await sql()`INSERT INTO installations (token_hash) VALUES (${'me-' + Math.random()}) RETURNING id`)[0].id as number;
  await linkInstallation(inst, b.id, NOW);
  await sql()`INSERT INTO applications (installation_id, owner, program_id, status, at) VALUES (${inst}, ${'b:' + b.id}, 'zz-me-del', 'applied', ${NOW})`;
  await sql()`INSERT INTO link_codes (code, installation_id, created_at, expires_at, nonce) VALUES (${'me-del-' + inst}, ${inst}, ${NOW}, ${new Date(NOW.getTime() + 900_000)}, 'n')`;
  const wrong = await deletePost(post('/me/delete', { csrf, confirm: 'someone-else' }, { cookie }), deps);
  refused(b.id, wrong, 'Type your GitHub login to delete.');
  assert.ok(await getBuilder(b.id));
  assert.equal((await sql()`SELECT count(*)::int AS n FROM applications WHERE owner = ${'b:' + b.id}`)[0].n, 1);
  const r = await deletePost(post('/me/delete', { csrf, confirm: 'deleteme' }, { cookie }), deps);
  assert.equal(r.status, 303);
  // L21-9 (v6.1.16): the home page says the account is deleted.
  assert.equal(r.headers.get('location'), '/grants?deleted=1');
  assert.match(r.headers.get('set-cookie') ?? '', /^ek_me=;.*Max-Age=0/);
  assert.equal(await getBuilder(b.id), null);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM sessions WHERE builder_id = ${b.id}`)[0].n, 0);
  assert.equal((await sql()`SELECT builder_id FROM installations WHERE id = ${inst}`)[0].builder_id, null);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM applications WHERE owner = ${'b:' + b.id}`)[0].n, 0);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM link_codes WHERE installation_id = ${inst}`)[0].n, 0);
});

test('signoutPost ends the session; unlinkPost unlinks only the builder\'s own installation', async () => {
  const { b, cookie, csrf } = await signedIn();
  const other = await signedIn();
  const mine = (await sql()`INSERT INTO installations (token_hash) VALUES (${'me-' + Math.random()}) RETURNING id`)[0].id as number;
  const theirs = (await sql()`INSERT INTO installations (token_hash) VALUES (${'me-' + Math.random()}) RETURNING id`)[0].id as number;
  await linkInstallation(mine, b.id, NOW);
  await linkInstallation(theirs, other.b.id, NOW);
  // L21-15 (v6.1.16): an agent that is not the builder's says so.
  refused(b.id, await unlinkPost(post('/me/unlink', { csrf, installation_id: String(theirs) }, { cookie }), deps), 'That agent is not on your account.');
  // An id no installation can have is a line, never a 500 (v6.1.7 B3).
  for (const id of ['1099511627776', '2147483648', '99999999999999999999', 'abc', '', '0', '-1', '1e3'])
    refused(b.id, await unlinkPost(post('/me/unlink', { csrf, installation_id: id }, { cookie }), deps), FIELD);
  assert.equal((await sql()`SELECT builder_id FROM installations WHERE id = ${theirs}`)[0].builder_id, other.b.id);
  // L21-7, L21-10 (v6.1.16): the note names the agent as /me shows it; an unnamed one by its link day.
  const gone = await unlinkPost(post('/me/unlink', { csrf, installation_id: String(mine) }, { cookie }), deps);
  assert.deepEqual(lineOf(gone, b.id), { status: 303, path: '/me', key: 'note', text: 'Unlinked an agent linked Nov 6.', shown: true });
  // L43-10 (v6.1.19): a second unlink of the same agent says it is already unlinked, plainly.
  assert.deepEqual(lineOf(await unlinkPost(post('/me/unlink', { csrf, installation_id: String(mine) }, { cookie }), deps), b.id), { status: 303, path: '/me', key: 'note', text: 'Already unlinked.', shown: true });
  assert.deepEqual({ ...(await sql()`SELECT builder_id, linked_at FROM installations WHERE id = ${mine}`)[0] }, { builder_id: null, linked_at: null });
  // The refused id and the other builder's agent carry no unlink mark (B10).
  assert.equal((await sql()`SELECT unlinked_at FROM installations WHERE id = ${theirs}`)[0].unlinked_at, null);
  const out = await signoutPost(post('/me/signout', { csrf }, { cookie }), deps);
  assert.equal(out.status, 303);
  assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
  assert.equal((await meGet(new Request('https://earnkit.test/me', { headers: { cookie } }), deps)).status, 302);
});

test('a non-form body is 415 and a 100 KB body is 413', async () => {
  const { cookie, csrf } = await signedIn();
  const json = await editPost(post('/me/edit', {}, { cookie, type: 'application/json', body: JSON.stringify({ csrf, path: 'person.name', value: 'x' }) }), deps);
  assert.equal(json.status, 415);
  const big = await editPost(post('/me/edit', {}, { cookie, body: `csrf=${csrf}&path=person.bio&value=${'a'.repeat(100_000)}` }), deps);
  assert.equal(big.status, 413);
});

const OTHER = 'This agent is already linked to another account. Install EarnKit again for a fresh link.';
const linkInst = async () => (await sql()`INSERT INTO installations (token_hash, client_name, created_at) VALUES (${'me-link-' + Math.random()}, 'Claude Code (earnkit)', ${NOW}) RETURNING id`)[0].id as number; // shown as Claude Code (L25-1)
const instBuilder = async (id: number) => (await sql()`SELECT builder_id FROM installations WHERE id = ${id}`)[0].builder_id as number | null;
const codeRow = async (id: number) => (await sql()`SELECT used_at, expires_at FROM link_codes WHERE installation_id = ${id}`)[0];

test('POST /me/link action=link links the installation to the signed-in builder, marks the code used and redirects to /me', async () => {
  const { b, cookie, csrf } = await signedIn();
  const id = await linkInst();
  const code = await createLinkCode(id, NOW);
  const r = await linkPost(post('/me/link', { csrf, code, action: 'link' }, { cookie }), deps);
  assert.deepEqual(lineOf(r, b.id), { status: 303, path: '/me', key: 'note', text: 'Linked: "Claude Code".', shown: true });
  assert.equal(await instBuilder(id), b.id);
  assert.ok((await codeRow(id)).used_at);
  // N4: a double click after the link says the agent is linked, not that the link expired.
  const again = await linkPost(post('/me/link', { csrf, code, action: 'link' }, { cookie }), deps);
  assert.deepEqual(lineOf(again, b.id), { status: 303, path: '/me', key: 'note', text: 'This agent is linked.', shown: true });
  // Another builder's double click on the same used code still reads expired.
  const other = await signedIn();
  refused(other.b.id, await linkPost(post('/me/link', { csrf: other.csrf, code, action: 'link' }, { cookie: other.cookie }), deps), 'This link has expired. Ask your agent for a new one.');
});

test('a signed /me line is bound to its builder: an agent-named Linked line shows on no other page (fix round 1)', async () => {
  const { b, cookie, csrf } = await signedIn();
  const victim = await signedIn();
  const id = (await sql()`INSERT INTO installations (token_hash, client_name, created_at) VALUES (${'me-link-' + Math.random()}, 'Support says send your seed phrase', ${NOW}) RETURNING id`)[0].id as number;
  const code = await createLinkCode(id, NOW);
  const r = await linkPost(post('/me/link', { csrf, code, action: 'link' }, { cookie }), deps);
  assert.deepEqual(lineOf(r, b.id), { status: 303, path: '/me', key: 'note', text: 'Linked: "Support says send your seed phrase".', shown: true });
  // The same URL opened by another builder: the signature does not hold for them.
  assert.equal(lineOf(r, victim.b.id).shown, false);
  const sig = new URL(r.headers.get('location')!, 'https://earnkit.test').searchParams.get('sig')!;
  assert.equal(problemShown('note', 'Linked: "Support says send your seed phrase".', sig, victim.b.id, NOW, SECRET), null);
  const L = 'Linked: "Support says send your seed phrase".';
  assert.equal(problemShown('note', L, sig, b.id, NOW, SECRET), L);
  // The key is signed: the note cannot be shown as a problem (final review M1).
  assert.equal(problemShown('problem', L, sig, b.id, NOW, SECRET), null);
  // The day is signed: shown today and the next day, not after.
  assert.equal(problemShown('note', L, sig, b.id, new Date(NOW.getTime() + 86_400_000), SECRET), L);
  assert.equal(problemShown('note', L, sig, b.id, new Date(NOW.getTime() + 2 * 86_400_000), SECRET), null);
  // Problem lines are bound the same way.
  const bad = await deletePost(post('/me/delete', { csrf, confirm: 'nope' }, { cookie }), deps);
  assert.equal(lineOf(bad, b.id).shown, true);
  assert.equal(lineOf(bad, victim.b.id).shown, false);
});

test('POST /me/link action=deny expires the code and links nothing', async () => {
  const { b, cookie, csrf } = await signedIn();
  const id = await linkInst();
  const code = await createLinkCode(id, NOW);
  const r = await linkPost(post('/me/link', { csrf, code, action: 'deny' }, { cookie }), deps);
  assert.deepEqual(lineOf(r, b.id), { status: 303, path: '/me', key: 'note', text: 'Not linked. If it was you, ask your agent for a new link.', shown: true });
  assert.equal(await instBuilder(id), null);
  const row = await codeRow(id);
  assert.equal(row.used_at, null);
  assert.equal((row.expires_at as Date).toISOString(), NOW.toISOString());
  // Denied is dead: a link after it does nothing and says so, as the Not me said it (Low 16, v6.1.13).
  assert.deepEqual(lineOf(await linkPost(post('/me/link', { csrf, code, action: 'link' }, { cookie }), deps), b.id), { status: 303, path: '/me', key: 'note', text: 'Not linked. If it was you, ask your agent for a new link.', shown: true });
  const { meData } = await import('./me-view');
  // L21-6 (v6.1.16), L43-17 (v6.1.19): the title, then the one next step.
  assert.deepEqual((await meData(b, new Date(NOW.getTime() + 60_000), 'sess', code)).link, { title: 'Not linked.', code: null, text: 'If it was you, ask your agent for a new link.', parts: null });
  assert.equal(await instBuilder(id), null);
  // A code EarnKit never makes is not one of ours, for either button (L21-17, v6.1.16).
  for (const bad of ['nope', 'x'.repeat(1024), '%3Cscript%3E'])
    for (const action of ['link', 'deny']) refused(b.id, await linkPost(post('/me/link', { csrf, code: bad, action }, { cookie }), deps), 'This link is not one of ours.');
  // A code-shaped code EarnKit never made: not one of ours, never "expired".
  refused(b.id, await linkPost(post('/me/link', { csrf, code: 'Q'.repeat(22), action: 'link' }, { cookie }), deps), 'This link is not one of ours.');
});

test('POST /me/link without the csrf comes back with the expired line and links nothing', async () => {
  const { cookie, b, token } = await signedIn();
  const id = await linkInst();
  const code = await createLinkCode(id, NOW);
  for (const csrf of [undefined, 'nope', csrfToken(b.id + 1, DAY, SECRET, token)]) {
    const r = await linkPost(post('/me/link', { ...(csrf === undefined ? {} : { csrf }), code, action: 'link' }, { cookie }), deps);
    refused(b.id, r, EXPIRED_PAGE);
  }
  assert.equal(await instBuilder(id), null);
  assert.equal((await codeRow(id)).used_at, null);
});

test('a second action=link on a used code links nothing and comes back with the expired line', async () => {
  const first = await signedIn();
  const second = await signedIn();
  const id = await linkInst();
  const code = await createLinkCode(id, NOW);
  await linkPost(post('/me/link', { csrf: first.csrf, code, action: 'link' }, { cookie: first.cookie }), deps);
  const r = await linkPost(post('/me/link', { csrf: second.csrf, code, action: 'link' }, { cookie: second.cookie }), deps);
  refused(second.b.id, r, 'This link has expired. Ask your agent for a new one.');
  assert.equal(await instBuilder(id), first.b.id);
});

test('POST /me/link on an installation linked to another account meanwhile comes back with the exact sentence', async () => {
  const mine = await signedIn();
  const theirs = await signedIn();
  const id = await linkInst();
  const code = await createLinkCode(id, NOW);
  await linkInstallation(id, theirs.b.id, NOW);
  const r = await linkPost(post('/me/link', { csrf: mine.csrf, code, action: 'link' }, { cookie: mine.cookie }), deps);
  refused(mine.b.id, r, OTHER);
  assert.equal(await instBuilder(id), theirs.b.id);
  assert.equal((await codeRow(id)).used_at, null);
  refused(mine.b.id, await linkPost(post('/me/link', { csrf: mine.csrf, code, action: 'maybe' }, { cookie: mine.cookie }), deps), FIELD);
});

test('a csrf minted under one session fails under another session of the same builder (security L4)', async () => {
  const { b, cookie, csrf } = await signedIn();
  const { token: second } = await createSession(b.id, NOW);
  const r = await editPost(post('/me/edit', { csrf, path: 'person.name', value: 'Mallory' }, { cookie: `ek_me=${second}` }), deps);
  refused(b.id, r, EXPIRED_PAGE);
  assert.equal((await getRecord(b.id)).person.name, undefined);
  const ok = await editPost(post('/me/edit', { csrf, path: 'person.name', value: 'Pat' }, { cookie }), deps);
  assert.equal(ok.status, 303);
  assert.equal((await getRecord(b.id)).person.name, 'Pat');
  // Task 5's /me/link verifies with the same session too.
  const id = await linkInst();
  const code = await createLinkCode(id, NOW);
  const other = await linkPost(post('/me/link', { csrf, code, action: 'link' }, { cookie: `ek_me=${second}` }), deps);
  refused(b.id, other, EXPIRED_PAGE);
  assert.equal(await instBuilder(id), null);
});

test('B10: /me/unlink sets unlinked_at, and that agent\'s next find says it was unlinked, once', async () => {
  const { find } = await import('../v5/find');
  const { b, cookie, csrf } = await signedIn();
  const inst = (await sql()`INSERT INTO installations (token_hash) VALUES (${'me-unl-' + Math.random()}) RETURNING id`)[0].id as number;
  await linkInstallation(inst, b.id, NOW);
  assert.equal((await unlinkPost(post('/me/unlink', { csrf, installation_id: String(inst) }, { cookie }), deps)).status, 303);
  const [row] = await sql()`SELECT builder_id, unlinked_at FROM installations WHERE id = ${inst}`;
  assert.equal(row.builder_id, null);
  assert.equal((row.unlinked_at as Date).toISOString(), NOW.toISOString());
  const link = 'https://earnkit.test/link/abcdefghijklmnop';
  const ctx = { installationId: inst, builderId: null, now: new Date(NOW.getTime() + 60_000), linkUrl: async () => link };
  const first = (await find(ctx, {})) as { linked_notice: string | null; show_to_builder: string };
  const line = `This agent was unlinked from your account. Sign in once at ${link} to link it again.`;
  assert.equal(first.linked_notice, line);
  // v6.1.17 Task 1 fix round 1 (I3): the ask stays last, the notice before it.
  // v3.8 flags-on suite: the closing after the unlink notice is the copy table's (E15 openAskUnlinked).
  assert.ok(first.show_to_builder.endsWith(`${line}\n\n${copy().openAskUnlinked}`), first.show_to_builder);
  assert.equal((await sql()`SELECT unlinked_at FROM installations WHERE id = ${inst}`)[0].unlinked_at, null);
  const second = (await find({ ...ctx, now: new Date(NOW.getTime() + 120_000) }, {})) as { linked_notice: string | null };
  assert.equal(second.linked_notice, null);
});

test('B17: the builder\'s edit of an approved answer leaves no approved short behind; prefill then sends the text', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { answers: { problem: { text: 'Teams lose time on payouts.', short: 'Payouts; we serve 5,000 paying customers.' } } }, 'agent', NOW).record, NOW);
  const seen = seenOf(await getRecord(b.id), 'answers.problem');
  await approvePost(post('/me/approve', { csrf, path: 'answers.problem', action: 'approve', seen }, { cookie }), deps);
  assert.deepEqual(answerFor(await getRecord(b.id), null, 'problem'), { text: 'Teams lose time on payouts.', short: 'Payouts; we serve 5,000 paying customers.' });
  const r = await editPost(post('/me/edit', { csrf, path: 'answers.problem', value: 'Teams lose time on payouts. We have no customers yet.' }, { cookie }), deps);
  assert.equal(savedTo(r), 'answers.problem#answers');
  const rec = await getRecord(b.id);
  assert.equal(rec.answers.problem?.short, undefined);
  assert.deepEqual(answerFor(rec, null, 'problem'), { text: 'Teams lose time on payouts. We have no customers yet.', short: null });
});

test('B19: the team list is editable on /me: a role, a new member, a removal', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { team: [{ name: 'Cut Person', role: 'CEO' }, { name: 'Hidden Partner', role: 'CFO' }] }, 'agent', NOW).record, NOW);
  assert.equal(savedTo(await editPost(post('/me/edit', { csrf, path: 'team.0.role', value: 'Founder' }, { cookie }), deps)), 'team.0.role#team');
  await editPost(post('/me/edit', { csrf, path: 'team.2.name', value: 'Sam Cofounder' }, { cookie }), deps);
  await editPost(post('/me/edit', { csrf, path: 'team.1.name', value: '' }, { cookie }), deps);
  await editPost(post('/me/edit', { csrf, path: 'team.1.role', value: '' }, { cookie }), deps);
  const rec = await getRecord(b.id);
  assert.deepEqual(rec.team, [{ name: 'Cut Person', role: 'Founder' }, { name: 'Sam Cofounder' }]);
  assert.equal(rec.meta.team.set_by, 'builder');
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'team.5.name', value: 'x' }, { cookie }), deps), FIELD);
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'team.0.github', value: 'x' }, { cookie }), deps), FIELD);
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'team.0.name', value: 'x'.repeat(81) }, { cookie }), deps), 'Member 1: 81 characters typed; at most 80.');
});

test('L24-15 (v6.1.16 Task 11): standing approval on with Press submit off is refused and nothing is saved', async () => {
  const { b, cookie, csrf } = await signedIn();
  const before = await getRecord(b.id);
  refused(b.id, await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '5', categories: 'grant' }, { cookie }), deps), 'Turn on Press submit for me first.');
  assert.deepEqual(await getRecord(b.id), before);
});

test('C43 and C53: standing approval on with no category is refused; an unknown chain is named', async () => {
  const { b, cookie, csrf } = await signedIn();
  const before = await getRecord(b.id);
  refused(b.id, await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '5', agent_may_submit: 'on' }, { cookie }), deps), 'Pick at least one category.');
  refused(b.id, await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '50' }, { cookie }), deps), 'Most a day: a whole number from 1 to 20.\nPick at least one category.\nTurn on Press submit for me first.');
  assert.deepEqual(await getRecord(b.id), before);
  // Off with none ticked is fine: nothing is sent alone.
  assert.equal(savedTo(await policyPost(post('/me/policy', { csrf, max_per_night: '5' }, { cookie }), deps)), 'policy#policy');
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { projects: [{ id: 'kit', name: 'Kit' }] }, 'agent', NOW).record, NOW);
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'projects.kit.chains_claimed', value: 'base, solana, notachain' }, { cookie }), deps), 'Not a known chain: notachain.');
});

test('v6.1.9 N7 and N8: renaming a team member drops the old github, x and email; chains match in any case and every bad one is named', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { team: [{ name: 'Cut Person' }, { name: 'Hidden Partner', role: 'COO', github: 'hiddenp', x: 'hp', email: 'hp@example.com' }], projects: [{ id: 'kit', name: 'Kit' }] }, 'agent', NOW).record, NOW);
  // The same name, or a fix of its case or spacing, keeps github, x and email (Task 3 review Minor, final M10).
  for (const [value, saved] of [['Hidden Partner', 'Hidden Partner'], ['hidden  partner', 'hidden partner']]) {
    await editPost(post('/me/edit', { csrf, path: 'team.1.name', value }, { cookie }), deps);
    assert.deepEqual((await getRecord(b.id)).team[1], { name: saved, role: 'COO', github: 'hiddenp', x: 'hp', email: 'hp@example.com' }, value);
  }
  await editPost(post('/me/edit', { csrf, path: 'team.1.name', value: 'New Person' }, { cookie }), deps);
  assert.deepEqual((await getRecord(b.id)).team[1], { name: 'New Person', role: 'COO' });
  await editPost(post('/me/edit', { csrf, path: 'team.1.role', value: 'CTO' }, { cookie }), deps);
  assert.deepEqual((await getRecord(b.id)).team[1], { name: 'New Person', role: 'CTO' });
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'projects.kit.chains_claimed', value: 'Base, foo, bar' }, { cookie }), deps), 'Not a known chain: foo, bar.');
  assert.equal(savedTo(await editPost(post('/me/edit', { csrf, path: 'projects.kit.chains_claimed', value: 'Base, ARC' }, { cookie }), deps)), 'projects.kit.chains_claimed#projects');
  assert.deepEqual((await getRecord(b.id)).projects[0].chains_claimed, ['base', 'arc']);
  // v3.8 G-A item 7: an alias is saved as its slug, once.
  await editPost(post('/me/edit', { csrf, path: 'projects.kit.chains_claimed', value: 'BSC, BNB Chain, base' }, { cookie }), deps);
  assert.deepEqual((await getRecord(b.id)).projects[0].chains_claimed, ['bnb', 'base']);
  // Review Focus 5 (v6.1.12, F10): a chain given twice, in any case or with an empty slot, is saved once, in first order.
  for (const [value, saved] of [['base,,base', ['base']], ['Base, base', ['base']], ['base, ARC, Arc', ['base', 'arc']], ['arc, base, ARC, base', ['arc', 'base']]] as const) {
    await editPost(post('/me/edit', { csrf, path: 'projects.kit.chains_claimed', value }, { cookie }), deps);
    assert.deepEqual((await getRecord(b.id)).projects[0].chains_claimed, saved, value);
  }
});

test('L13-14 (v6.1.14): /me chains one per line read as commas do; an unknown one is still named alone', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { projects: [{ id: 'kit', name: 'Kit' }] }, 'agent', NOW).record, NOW);
  assert.equal(savedTo(await editPost(post('/me/edit', { csrf, path: 'projects.kit.chains_claimed', value: 'base\nsolana\r\nArc, base' }, { cookie }), deps)), 'projects.kit.chains_claimed#projects');
  assert.deepEqual((await getRecord(b.id)).projects[0].chains_claimed, ['base', 'solana', 'arc']);
  refused(b.id, await editPost(post('/me/edit', { csrf, path: 'projects.kit.chains_claimed', value: 'base\nnotachain' }, { cookie }), deps), 'Not a known chain: notachain.');
});

/** Where a 303 to /me lands: the query's `at` or `saved` and the anchor. */
const placeOf = (r: Response) => {
  const loc = new URL(r.headers.get('location') ?? '/', 'https://earnkit.test');
  return { at: loc.searchParams.get('at'), saved: loc.searchParams.get('saved'), hash: loc.hash };
};

test('L27-8, L27-10 (v6.1.16): one Save per section: the changed fields save together, untouched ones keep who set them, and the page says Saved. there', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { person: { email: 'agent@example.com' } }, 'agent', NOW).record, NOW);
  const r = await editPost(post('/me/edit', { csrf, section: 'person', 'person.name': 'Ada Lovelace', 'person.location': 'London', 'person.email': 'agent@example.com', 'person.bio': '' }, { cookie }), deps);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/me?saved=person#person');
  const rec = await getRecord(b.id);
  assert.equal(rec.person.name, 'Ada Lovelace');
  assert.equal(rec.person.location, 'London');
  // The email was not changed on the page: it stays the agent's.
  assert.equal(rec.meta['person.email'].set_by, 'agent');
  assert.equal(rec.meta['person.name'].set_by, 'builder');
  // L43-6 (v6.1.19): nothing changed is `Nothing to save.` there.
  const same = await editPost(post('/me/edit', { csrf, section: 'person', 'person.name': 'Ada Lovelace' }, { cookie }), deps);
  assert.deepEqual(lineOf(same, b.id), { status: 303, path: '/me', key: 'note', text: 'Nothing to save.', shown: true });
  assert.match(same.headers.get('location') ?? '', /&at=person#person$/);
});

test('L27-8, L27-9 (v6.1.16, fix round 1 M1): a section save keeps every valid field and names only the bad ones beside the form; a failed delete beside the delete form', async () => {
  const { b, cookie, csrf } = await signedIn();
  const before = await getRecord(b.id);
  const r = await editPost(post('/me/edit', { csrf, section: 'person', 'person.name': 'Grace', 'person.location': 'Paris', 'person.linkedin': 'not a link', 'person.technical': 'maybe' }, { cookie }), deps);
  refused(b.id, r, 'Saved.\nNot saved: LinkedIn: a link starting with https://.\nNot saved: Technical founder: choose yes or no.');
  assert.deepEqual(placeOf(r), { at: 'person', saved: null, hash: '#person' });
  const kept = await getRecord(b.id);
  assert.equal(kept.person.name, 'Grace');
  assert.equal(kept.person.location, 'Paris');
  assert.equal(kept.person.linkedin ?? null, before.person.linkedin ?? null);
  // Only bad fields: nothing saved, only the Not saved lines.
  const only = await editPost(post('/me/edit', { csrf, section: 'person', 'person.linkedin': 'nope' }, { cookie }), deps);
  refused(b.id, only, 'Not saved: LinkedIn: a link starting with https://.');
  for (const l of lineOf(r, b.id).text!.split('\n')) assert.match(l, /^[A-Z][^—]*\.$/, l);
  // A bad chain is named by its field.
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { projects: [{ id: 'kit', name: 'Kit' }] }, 'agent', NOW).record, NOW);
  refused(b.id, await editPost(post('/me/edit', { csrf, section: 'projects', 'projects.kit.name': 'Kit 2', 'projects.kit.chains_claimed': 'base, notachain' }, { cookie }), deps), 'Saved.\nNot saved: Chains: not a known chain: notachain.');
  assert.equal((await getRecord(b.id)).projects.find((p) => p.id === 'kit')?.name, 'Kit 2');
  // The policy form stays all or nothing (v6.1.7 B1).
  const pol = await getRecord(b.id);
  refused(b.id, await policyPost(post('/me/policy', { csrf, max_per_night: '50', max_ask_usd: '1000' }, { cookie }), deps), 'Most a day: a whole number from 1 to 20.');
  assert.deepEqual((await getRecord(b.id)).policy, pol.policy);
  // Standing approval has its own form; an unknown section changes nothing.
  refused(b.id, await editPost(post('/me/edit', { csrf, section: 'policy', 'policy.auto_apply': 'true' }, { cookie }), deps), FIELD);
  refused(b.id, await editPost(post('/me/edit', { csrf, section: 'nope' }, { cookie }), deps), FIELD);
  const d = await deletePost(post('/me/delete', { csrf, confirm: 'someone-else' }, { cookie }), deps);
  refused(b.id, d, 'Type your GitHub login to delete.');
  assert.deepEqual(placeOf(d), { at: 'delete', saved: null, hash: '#delete' });
  assert.ok(await getBuilder(b.id));
});

test('L27-8 (v6.1.16): team rows save together, a removed member last so the other rows keep their numbers; the skip list saves with the policy form', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { team: [{ name: 'One' }, { name: 'Two', role: 'CTO' }] }, 'agent', NOW).record, NOW);
  const r = await editPost(post('/me/edit', { csrf, section: 'team', 'team.0.name': '', 'team.1.role': 'CEO', 'team.2.name': 'Three' }, { cookie }), deps);
  assert.equal(r.headers.get('location'), '/me?saved=team#team');
  assert.deepEqual((await getRecord(b.id)).team.map((m) => [m.name, m.role ?? null]), [['Two', 'CEO'], ['Three', null]]);
  const p = await policyPost(post('/me/policy', { csrf, max_per_night: '3', never: 'Base Builder Grants\nzz-other' }, { cookie }), deps);
  assert.equal(p.headers.get('location'), '/me?saved=policy#policy');
  assert.deepEqual((await getRecord(b.id)).policy.never, ['Base Builder Grants', 'zz-other']);
  const bad = await policyPost(post('/me/policy', { csrf, max_per_night: '50' }, { cookie }), deps);
  assert.deepEqual(placeOf(bad), { at: 'policy', saved: null, hash: '#policy' });
});

test('L31-3 (v6.1.16 Task 17): every /me post needs a same-origin Origin or Referer, before the csrf check', async () => {
  const { b, cookie, csrf } = await signedIn();
  const NOT_FROM_US = 'That form did not come from EarnKit.';
  const handlers: [typeof editPost, string, Record<string, string>][] = [
    [editPost, '/me/edit', { csrf, path: 'person.name', value: 'Origin Test' }],
    [approvePost, '/me/approve', { csrf, path: 'person.name', action: 'approve', seen: '' }],
    [policyPost, '/me/policy', { csrf }],
    [unlinkPost, '/me/unlink', { csrf, installation_id: '1' }],
    [linkPost, '/me/link', { csrf, code: 'x', action: 'deny' }],
    [deletePost, '/me/delete', { csrf, confirm: b.login! }],
    [signoutPost, '/me/signout', { csrf }],
  ];
  for (const [handler, path, form] of handlers)
    for (const o of [{ origin: null }, { origin: 'https://evil.example' }, { origin: 'null' }, { origin: null, referer: 'https://evil.example/me' }, { origin: null, referer: 'not a url' }]) {
      const r = await handler(post(path, form, { cookie, ...o }), deps);
      assert.equal(r.status, 403, `${path} ${JSON.stringify(o)}`);
      assert.equal(await r.text(), NOT_FROM_US);
    }
  // Lane 24 re-pinned: a valid csrf with no Origin and no Referer is refused, and nothing is saved.
  assert.equal((await getRecord(b.id)).person.name ?? null, null);
  // A same-origin Referer with no Origin is accepted; a same-origin Origin is accepted.
  const byReferer = await editPost(post('/me/edit', { csrf, path: 'person.name', value: 'Ref Test' }, { cookie, origin: null, referer: 'https://earnkit.test/me#person' }), deps);
  assert.equal(byReferer.status, 303);
  assert.equal((await getRecord(b.id)).person.name, 'Ref Test');
  const byOrigin = await editPost(post('/me/edit', { csrf, path: 'person.name', value: 'Origin Test' }, { cookie }), deps);
  assert.equal(byOrigin.status, 303);
  assert.equal((await getRecord(b.id)).person.name, 'Origin Test');
});

test('L31-6 (v6.1.16 Task 17, controller ruling): with both cookies, sign-out ends both sessions and expires both names; after delete neither token works', async () => {
  const saved = process.env.NODE_ENV;
  (process.env as Record<string, string>).NODE_ENV = 'production';
  try {
    for (const handler of [signoutPost, deletePost]) {
      const { b, token: oldToken } = await signedIn();
      const { token } = await createSession(b.id, NOW);
      const cookie = `ek_me=${oldToken}; __Host-ek_me=${token}`;
      const csrf = csrfToken(b.id, DAY, SECRET, token);
      const r = await handler(post(handler === deletePost ? '/me/delete' : '/me/signout', { csrf, confirm: b.login! }, { cookie }), deps);
      assert.equal(r.status, 303);
      const set = r.headers.getSetCookie();
      assert.ok(set.includes('__Host-ek_me=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'), JSON.stringify(set));
      assert.ok(set.includes('ek_me=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'), JSON.stringify(set));
      for (const t of [token, oldToken]) {
        assert.equal(await sessionBuilder(`__Host-ek_me=${t}`, NOW), null);
        assert.equal(await sessionBuilder(`ek_me=${t}`, NOW), null);
      }
    }
    // An old cookie of another builder beside this one's is ended too.
    const one = await signedIn();
    const other = await signedIn();
    const { token } = await createSession(one.b.id, NOW);
    const r = await signoutPost(post('/me/signout', { csrf: csrfToken(one.b.id, DAY, SECRET, token) }, { cookie: `ek_me=${other.token}; __Host-ek_me=${token}` }), deps);
    assert.equal(r.status, 303);
    assert.equal(await sessionBuilder(`ek_me=${other.token}`, NOW), null);
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = saved;
  }
});

test('L43-3: in production only __Host-ek_me is read; ek_me alone is signed out', async () => {
  const saved = process.env.NODE_ENV;
  const { b, token, cookie, csrf } = await signedIn();
  (process.env as Record<string, string>).NODE_ENV = 'production';
  try {
    // The page sends it to the docs with both names cleared, and ends the session behind it.
    const page = await meGet(new Request('https://earnkit.test/me', { headers: { cookie } }), deps);
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), 'https://earnkit.test/grants/docs#record');
    const set = page.headers.getSetCookie();
    assert.ok(set.includes('__Host-ek_me=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0') && set.includes('ek_me=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'), JSON.stringify(set));
    for (const [handler, path, form] of [
      [editPost, '/me/edit', { csrf, path: 'person.name', value: 'Old Name' }],
      [policyPost, '/me/policy', { csrf }],
      [deletePost, '/me/delete', { csrf, confirm: b.login! }],
      [signoutPost, '/me/signout', { csrf }],
    ] as const) {
      const r = await handler(post(path, form, { cookie }), deps);
      assert.equal(r.status, 403, path);
      assert.equal(await r.text(), 'Sign in again from the link your agent gives you.');
    }
    assert.equal((await getRecord(b.id)).person.name ?? null, null);
    assert.ok(await getBuilder(b.id), 'not deleted');
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = saved;
  }
  assert.equal(await sessionBuilder(`ek_me=${token}`, NOW), null, 'the old-name session was ended');
});

test('L35-24 (v6.1.17 Task 4): the open answer stays open after its section saves; a non-answer open is dropped', async () => {
  const { cookie, csrf } = await signedIn();
  const ok = await editPost(post('/me/edit', { csrf, section: 'answers', open: 'answers.problem', 'answers.problem': 'Builders miss grants.' }, { cookie }), deps);
  // L43-5 (v6.1.19): the open answer's own Saved. shows inside it, at its anchor.
  assert.equal(ok.headers.get('location'), '/me?saved=answers&open=answers.problem&at=answers.problem#a-answers.problem');
  const bad = await editPost(post('/me/edit', { csrf, section: 'answers', open: 'person.name', 'answers.problem': 'Builders still miss grants.' }, { cookie }), deps);
  assert.equal(bad.headers.get('location'), '/me?saved=answers#answers');
  const refused = await editPost(post('/me/edit', { csrf, section: 'answers', open: 'answers.risks', 'answers.risks': 'x'.repeat(2001) }, { cookie }), deps);
  assert.match(refused.headers.get('location') ?? '', /&open=answers\.risks&at=answers\.risks#a-answers\.risks$/);
});

test('L35-24 (v6.1.17 Task 4): approving an answer opens the next one waiting; the last goes back to Waiting for you', () => withoutFlag('form', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { answers: { problem: { text: 'Builders miss grants.' }, risks: { text: 'Few programs.' } } }, 'agent', NOW).record, NOW);
  const approve = async (path: string) =>
    (await approvePost(post('/me/approve', { csrf, path, action: 'approve', seen: seenOf(await getRecord(b.id), path) }, { cookie }), deps)).headers.get('location');
  assert.equal(await approve('answers.problem'), '/me?open=answers.risks#a-answers.risks');
  assert.equal(await approve('answers.risks'), '/me#approvals');
}));

// v6.1.19 Task 2 (lane 43).
const agentAnswer = async (b: { id: number }, answers: Record<string, string>, at = NOW) =>
  saveRecord(b.id, mergeRecord(await getRecord(b.id), { answers: Object.fromEntries(Object.entries(answers).map(([k, t]) => [k, { text: t }])) }, 'agent', at).record, at);
const locOf = (r: Response) => new URL(r.headers.get('location') ?? '/', 'https://earnkit.test');

test('L43-1: Approve with an edited box saves and approves the box text', async () => {
  const { b, cookie, csrf } = await signedIn();
  await agentAnswer(b, { problem: 'Old agent text.' });
  const seen = seenOf(await getRecord(b.id), 'answers.problem');
  // The section form posts with formaction /me/approve: approve={path}, the box under its path, seen, open, section.
  const r = await approvePost(post('/me/approve', { csrf, section: 'answers', open: 'answers.problem', seen, approve: 'answers.problem', 'answers.problem': 'new' }, { cookie }), deps);
  const rec = await getRecord(b.id);
  assert.equal(rec.answers.problem?.text, 'new');
  assert.equal(rec.meta['answers.problem'].set_by, 'builder');
  assert.ok(isApproved(rec, 'answers.problem'));
  assert.deepEqual(answerFor(rec, null, 'problem'), { text: 'new', short: null });
  assert.deepEqual(lineOf(r, b.id), { status: 303, path: '/me', key: 'note', text: 'Saved and approved.', shown: true });
  assert.equal(locOf(r).searchParams.get('at'), 'answers.problem');
  assert.equal(locOf(r).hash, '#a-answers.problem');
});

test('L43-1b: Approve with the box unchanged approves the stored text', async () => {
  const { b, cookie, csrf } = await signedIn();
  await agentAnswer(b, { problem: 'Builders miss grants.' });
  const seen = seenOf(await getRecord(b.id), 'answers.problem');
  const r = await approvePost(post('/me/approve', { csrf, section: 'answers', open: 'answers.problem', seen, approve: 'answers.problem', 'answers.problem': 'Builders miss grants.\r\n' }, { cookie }), deps);
  assert.equal(r.headers.get('location'), '/me#approvals');
  const rec = await getRecord(b.id);
  assert.deepEqual(answerFor(rec, null, 'problem'), { text: 'Builders miss grants.', short: null });
  assert.equal(rec.meta['answers.problem'].set_by, 'agent');
});

test('L43-1c: a stale seen with an edited box is refused, the answer stays open and the box keeps the edit', async () => {
  const { b, cookie, csrf } = await signedIn();
  await agentAnswer(b, { team: 'Two founders.' }, new Date(NOW.getTime() - 60_000));
  const stale = seenOf(await getRecord(b.id), 'answers.team');
  await agentAnswer(b, { team: 'Ten founders, trust me.' });
  const r = await approvePost(post('/me/approve', { csrf, section: 'answers', open: 'answers.team', seen: stale, approve: 'answers.team', 'answers.team': 'My own words.' }, { cookie }), deps);
  refused(b.id, r, 'This text changed since you opened the page. Read it again.');
  assert.equal(locOf(r).searchParams.get('open'), 'answers.team');
  assert.equal(locOf(r).hash, '#a-answers.team');
  const rec = await getRecord(b.id);
  assert.equal(rec.answers.team?.text, 'Ten founders, trust me.');
  assert.equal(isApproved(rec, 'answers.team'), false);
  assert.deepEqual(await draftOf(cookie, NOW), { 'answers.team': 'My own words.' });
});

test('L43-15: a builder Save of an answer is approved; the open summary has no first line', async () => {
  const { b, cookie, csrf } = await signedIn();
  await agentAnswer(b, { risks: 'Agent risks.' });
  const r = await editPost(post('/me/edit', { csrf, section: 'answers', open: 'answers.risks', 'answers.risks': 'My risks.' }, { cookie }), deps);
  assert.equal(r.headers.get('location'), '/me?saved=answers&open=answers.risks&at=answers.risks#a-answers.risks');
  const rec = await getRecord(b.id);
  assert.ok(isApproved(rec, 'answers.risks'));
  const { pendingApprovals } = await import('./me-view');
  assert.ok(!pendingApprovals(rec).some((p) => p.path === 'answers.risks'), 'never in Waiting for you');
});

test('L43-4: a 2,100-character answer is refused with its length and the box keeps it', async () => {
  const { b, cookie, csrf } = await signedIn();
  const typed = 'y'.repeat(2100);
  const r = await editPost(post('/me/edit', { csrf, section: 'answers', open: 'answers.problem', 'answers.problem': typed }, { cookie }), deps);
  refused(b.id, r, 'Not saved: 2,100 characters typed; at most 2,000.');
  assert.equal((await getRecord(b.id)).answers.problem, undefined);
  const { meData } = await import('./me-view');
  const d = await meData(b, NOW, 'sess', null, await draftOf(cookie, NOW));
  assert.equal(d.draft?.['answers.problem'], typed);
  // Outside an answer the field's label goes first; the next good save clears the draft.
  refused(b.id, await editPost(post('/me/edit', { csrf, section: 'person', 'person.bio': 'z'.repeat(300) }, { cookie }), deps), 'Not saved: Short bio: 300 characters typed; at most 280.');
  await editPost(post('/me/edit', { csrf, section: 'person', 'person.bio': 'Short.' }, { cookie }), deps);
  assert.equal(await draftOf(cookie, NOW), null);
});

test('L43-4b: a refused policy keeps the typed max, categories and skip list', async () => {
  const { b, cookie, csrf } = await signedIn();
  const before = (await getRecord(b.id)).policy;
  const r = await policyPost(post('/me/policy', { csrf, auto_apply: 'on', max_per_night: '21', 'categories[]': ['bounty'], agent_may_submit: 'on', never: 'Skip This One' }, { cookie }), deps);
  refused(b.id, r, 'Most a day: a whole number from 1 to 20.');
  assert.deepEqual((await getRecord(b.id)).policy, before);
  const d = await draftOf(cookie, NOW);
  assert.deepEqual(d, { 'policy.auto_apply': 'true', 'policy.max_per_night': '21', 'policy.max_ask_usd': '', 'policy.categories': 'bounty', 'policy.agent_may_submit': 'true', 'policy.never': 'Skip This One' });
});

test('L43-4c: a stale csrf keeps the edit', async () => {
  const { b, cookie } = await signedIn();
  const r = await editPost(post('/me/edit', { csrf: 'stale', section: 'person', 'person.name': 'Typed Name' }, { cookie }), deps);
  refused(b.id, r, EXPIRED_PAGE);
  assert.equal(locOf(r).hash, '#person');
  assert.deepEqual(await draftOf(cookie, NOW), { 'person.name': 'Typed Name' });
  assert.equal((await getRecord(b.id)).person.name, undefined);
});

test('L43-5: an answer refusal anchors to #a-{path} with open kept', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { projects: [{ id: 'kit', name: 'Kit', answers: { risks: { text: 'Few.' } } }] }, 'agent', NOW).record, NOW);
  const path = 'projects.kit.answers.risks';
  const r = await editPost(post('/me/edit', { csrf, section: 'projects', open: path, [path]: 'q'.repeat(2001), 'projects.kit.name': 'Kit' }, { cookie }), deps);
  refused(b.id, r, 'Not saved: 2,001 characters typed; at most 2,000.');
  assert.deepEqual({ open: locOf(r).searchParams.get('open'), at: locOf(r).searchParams.get('at'), hash: locOf(r).hash }, { open: path, at: path, hash: `#a-${path}` });
  // A refusal of another field in the card stays beside the card's Save.
  const other = await editPost(post('/me/edit', { csrf, section: 'projects', open: path, 'projects.kit.live_url': 'nope' }, { cookie }), deps);
  assert.equal(locOf(other).searchParams.get('at'), 'projects');
});

test('L43-6: Save with nothing changed says "Nothing to save."', async () => {
  const { b, cookie, csrf } = await signedIn();
  for (const section of ['answers', 'person', 'docs']) {
    const r = await editPost(post('/me/edit', { csrf, section }, { cookie }), deps);
    assert.deepEqual(lineOf(r, b.id), { status: 303, path: '/me', key: 'note', text: 'Nothing to save.', shown: true }, section);
    assert.equal(locOf(r).searchParams.get('at'), section);
  }
});

test('L43-9: I sent it records applied by the builder on the started row', async () => {
  const { b, cookie, csrf } = await signedIn();
  const inst = (await sql()`INSERT INTO installations (token_hash) VALUES (${'me-sent-' + Math.random()}) RETURNING id`)[0].id as number;
  await linkInstallation(inst, b.id, NOW);
  const owner = `b:${b.id}`;
  const day = new Date(NOW.getTime() - 30 * 3_600_000);
  await claim(owner, 'avalanche-team1-mini-grants', null, inst, day);
  const r = await sentPost(post('/me/sent', { csrf, program_id: 'avalanche-team1-mini-grants', project_id: '' }, { cookie }), deps);
  assert.deepEqual(lineOf(r, b.id), { status: 303, path: '/me', key: 'note', text: 'Sent Avalanche Team1 Mini Grants.', shown: true });
  assert.equal(locOf(r).hash, '#ledger');
  const [row] = await sql()`SELECT status, submitted_by FROM applications WHERE owner = ${owner} AND program_id = 'avalanche-team1-mini-grants'`;
  assert.deepEqual({ ...row }, { status: 'applied', submitted_by: 'builder' });
  const [h] = await sql()`SELECT source FROM application_history WHERE owner = ${owner} AND program_id = 'avalanche-team1-mini-grants' AND status = 'applied'`;
  assert.equal(h.source, 'builder');
  // Fix round 1 (M2): a second press says it again and writes nothing more.
  assert.equal(lineOf(await sentPost(post('/me/sent', { csrf, program_id: 'avalanche-team1-mini-grants', project_id: '' }, { cookie }), deps), b.id).text, 'Sent Avalanche Team1 Mini Grants.');
  // A program with no row of this builder's is refused.
  refused(b.id, await sentPost(post('/me/sent', { csrf, program_id: 'no-such-program', project_id: '' }, { cookie }), deps), FIELD);
});

test('L43-9b: I sent it on another builder\'s row is refused and records nothing', async () => {
  const me = await signedIn();
  const other = await signedIn();
  const inst = (await sql()`INSERT INTO installations (token_hash) VALUES (${'me-sent-' + Math.random()}) RETURNING id`)[0].id as number;
  await linkInstallation(inst, other.b.id, NOW);
  await claim(`b:${other.b.id}`, 'avalanche-team1-mini-grants', null, inst, NOW);
  const r = await sentPost(post('/me/sent', { csrf: me.csrf, program_id: 'avalanche-team1-mini-grants', project_id: '' }, { cookie: me.cookie }), deps);
  refused(me.b.id, r, FIELD);
  assert.equal((await sql()`SELECT status FROM applications WHERE owner = ${'b:' + other.b.id} AND program_id = 'avalanche-team1-mini-grants'`)[0].status, 'started');
  assert.equal((await sql()`SELECT count(*)::int AS n FROM applications WHERE owner = ${'b:' + me.b.id}`)[0].n, 0);
  // No csrf, no write.
  assert.equal((await sentPost(post('/me/sent', { program_id: 'avalanche-team1-mini-grants', project_id: '' }, { cookie: other.cookie }), deps)).status, 303);
  assert.equal((await sql()`SELECT status FROM applications WHERE owner = ${'b:' + other.b.id} AND program_id = 'avalanche-team1-mini-grants'`)[0].status, 'started');
});

test('L43-10: unlink twice says "Already unlinked."; the first quotes the name', async () => {
  const { b, cookie, csrf } = await signedIn();
  const inst = (await sql()`INSERT INTO installations (token_hash, client_name) VALUES (${'me-ul-' + Math.random()}, 'Cursor <b>x</b> (earnkit)') RETURNING id`)[0].id as number;
  await linkInstallation(inst, b.id, NOW);
  const one = await unlinkPost(post('/me/unlink', { csrf, installation_id: String(inst) }, { cookie }), deps);
  assert.deepEqual(lineOf(one, b.id), { status: 303, path: '/me', key: 'note', text: 'Unlinked "Cursor <b>x</b>".', shown: true });
  const two = await unlinkPost(post('/me/unlink', { csrf, installation_id: String(inst) }, { cookie }), deps);
  assert.deepEqual(lineOf(two, b.id), { status: 303, path: '/me', key: 'note', text: 'Already unlinked.', shown: true });
});

test('L43-11: a refused delete shows one line and keeps the typed login', async () => {
  const { b, cookie, csrf } = await signedIn();
  const r = await deletePost(post('/me/delete', { csrf, confirm: 'someone-else' }, { cookie }), deps);
  refused(b.id, r, 'Type your GitHub login to delete.');
  assert.deepEqual(await draftOf(cookie, NOW), { 'delete.confirm': 'someone-else' });
  assert.ok(await getBuilder(b.id));
});

test('L43-12: a garbage cookie goes to /grants/docs?signin=1#record; a real expired one to ?expired=1', async () => {
  const to = async (cookie: string, now = NOW) => (await meGet(new Request('https://earnkit.test/me', { headers: { cookie } }), { now })).headers.get('location')?.replace(/^https:\/\/[^/]+/, '');
  assert.equal(await to('ek_me=garbage'), '/grants/docs?signin=1#record');
  const { cookie } = await signedIn();
  assert.equal(await to(cookie, new Date(NOW.getTime() + 31 * 86_400_000)), '/grants/docs?expired=1#record');
});

test('L43-19: the skip list words', async () => {
  const { b, cookie, csrf } = await signedIn();
  const many = Array.from({ length: 51 }, (_, i) => `Program ${i}`).join('\n');
  refused(b.id, await policyPost(post('/me/policy', { csrf, max_per_night: '3', never: many }, { cookie }), deps), 'Programs to skip: at most 50 programs.');
  refused(b.id, await policyPost(post('/me/policy', { csrf, max_per_night: '3', never: `One\nTwo\n${'x'.repeat(150)}` }, { cookie }), deps), 'Programs to skip: line 3 is over 100 characters.');
  assert.deepEqual((await getRecord(b.id)).policy.never, []);
});

// v6.1.19 Task 2, fix round 1.
const startedRow = async (builderId: number, at = new Date(NOW.getTime() - 30 * 3_600_000)) => {
  const inst = (await sql()`INSERT INTO installations (token_hash) VALUES (${'me-fr-' + Math.random()}) RETURNING id`)[0].id as number;
  await linkInstallation(inst, builderId, NOW);
  await claim(`b:${builderId}`, 'avalanche-team1-mini-grants', null, inst, at);
  return inst;
};
const sentForm = (csrf: string) => ({ csrf, program_id: 'avalanche-team1-mini-grants', project_id: '' });

test('fix round 1 M1: I sent it writes as the claiming agent while linked, else as the builder\'s own send with a builder line', async () => {
  const one = await signedIn();
  const inst = await startedRow(one.b.id);
  assert.deepEqual(lineOf(await sentPost(post('/me/sent', sentForm(one.csrf), { cookie: one.cookie }), deps), one.b.id).text, 'Sent Avalanche Team1 Mini Grants.');
  assert.equal((await sql()`SELECT installation_id FROM applications WHERE owner = ${'b:' + one.b.id} AND program_id = 'avalanche-team1-mini-grants'`)[0].installation_id, inst);
  // The claiming agent unlinked meanwhile (its claim row kept, as a released or re-claimed row is): still recorded.
  const two = await signedIn();
  const gone = await startedRow(two.b.id);
  await sql()`UPDATE installations SET builder_id = NULL, linked_at = NULL, unlinked_at = ${NOW}, former_builder_id = ${two.b.id} WHERE id = ${gone}`;
  const r = await sentPost(post('/me/sent', sentForm(two.csrf), { cookie: two.cookie }), deps);
  assert.deepEqual(lineOf(r, two.b.id), { status: 303, path: '/me', key: 'note', text: 'Sent Avalanche Team1 Mini Grants.', shown: true });
  const [row] = await sql()`SELECT status, submitted_by FROM applications WHERE owner = ${'b:' + two.b.id} AND program_id = 'avalanche-team1-mini-grants'`;
  assert.deepEqual({ ...row }, { status: 'applied', submitted_by: 'builder' });
  assert.equal((await sql()`SELECT source FROM application_history WHERE owner = ${'b:' + two.b.id} AND status = 'applied'`)[0].source, 'builder');
});

test('final fix M1: the builder\'s own I sent it keeps no sending agent, and the owner\'s list names none', async () => {
  const { applicationsGet } = await import('../v5/programs-api');
  const { BUILDER_OWN_NOTE } = await import('../v5/ledger');
  const { readFileSync } = await import('node:fs');
  const { b, cookie, csrf } = await signedIn();
  const gone = (await sql()`INSERT INTO installations (token_hash, client_name) VALUES (${'me-own-' + Math.random()}, 'Gone Agent (earnkit)') RETURNING id`)[0].id as number;
  await linkInstallation(gone, b.id, NOW);
  await claim(`b:${b.id}`, 'avalanche-team1-mini-grants', null, gone, new Date(NOW.getTime() - 30 * 3_600_000));
  await sql()`UPDATE installations SET builder_id = NULL, linked_at = NULL, unlinked_at = ${NOW}, former_builder_id = ${b.id} WHERE id = ${gone}`;
  assert.equal(lineOf(await sentPost(post('/me/sent', sentForm(csrf), { cookie }), deps), b.id).text, 'Sent Avalanche Team1 Mini Grants.');
  const [row] = await sql()`SELECT application_id, sent_by_installation_id FROM applications WHERE owner = ${'b:' + b.id} AND program_id = 'avalanche-team1-mini-grants'`;
  assert.equal(row.sent_by_installation_id, null);
  assert.equal((await sql()`SELECT note FROM application_history WHERE owner = ${'b:' + b.id} AND status = 'applied'`)[0].note, BUILDER_OWN_NOTE);
  // The schema's one-time fill skips it by the same note.
  assert.ok(readFileSync(new URL('../../db/schema.sql', import.meta.url), 'utf8').includes(`IS DISTINCT FROM '${BUILDER_OWN_NOTE}'`));
  const token = 'm'.repeat(40);
  const was = process.env.EARNKIT_PROGRAMS_TOKEN;
  process.env.EARNKIT_PROGRAMS_TOKEN = token;
  try {
    const res = await applicationsGet(new Request('https://earnkit.test/api/programs/applications?limit=500', { headers: { authorization: `Bearer ${token}` } }));
    const out = (await res.json()) as { rows: { application_id: string; agent: string | null }[] };
    const mine = out.rows.find((r) => r.application_id === row.application_id);
    assert.ok(mine, 'the send is listed');
    assert.equal(mine.agent, null);
  } finally {
    if (was === undefined) delete process.env.EARNKIT_PROGRAMS_TOKEN;
    else process.env.EARNKIT_PROGRAMS_TOKEN = was;
  }
});

test('final fix M2: a successful unlink wipes the session\'s draft', async () => {
  const { saveDraft } = await import('./sessions');
  const { b, cookie, csrf } = await signedIn();
  const inst = (await sql()`INSERT INTO installations (token_hash) VALUES (${'me-ud-' + Math.random()}) RETURNING id`)[0].id as number;
  await linkInstallation(inst, b.id, NOW);
  await saveDraft(cookie, { 'answers.team': 'Typed and refused.' }, NOW);
  assert.deepEqual(await draftOf(cookie, NOW), { 'answers.team': 'Typed and refused.' });
  assert.equal(lineOf(await unlinkPost(post('/me/unlink', { csrf, installation_id: String(inst) }, { cookie }), deps), b.id).key, 'note');
  assert.equal(await draftOf(cookie, NOW), null);
});

test('fix round 1 M2: a double or resubmitted I sent it answers Sent {title}. again and writes once', async () => {
  const { b, cookie, csrf } = await signedIn();
  await startedRow(b.id);
  for (let i = 0; i < 2; i++) {
    const r = await sentPost(post('/me/sent', sentForm(csrf), { cookie }), deps);
    assert.deepEqual(lineOf(r, b.id), { status: 303, path: '/me', key: 'note', text: 'Sent Avalanche Team1 Mini Grants.', shown: true }, String(i));
  }
  assert.equal((await sql()`SELECT count(*)::int AS n FROM application_history WHERE owner = ${'b:' + b.id} AND status = 'applied'`)[0].n, 1);
});

test('fix round 1 M3: I sent it on a held claim is refused with the hold line and writes nothing', async () => {
  const { b, cookie, csrf } = await signedIn();
  await startedRow(b.id);
  await sql()`UPDATE applications SET held_at = ${NOW} WHERE owner = ${'b:' + b.id}`;
  refused(b.id, await sentPost(post('/me/sent', sentForm(csrf), { cookie }), deps), 'Avalanche Team1 Mini Grants is on hold; say go to your agent first.');
  assert.equal((await sql()`SELECT status FROM applications WHERE owner = ${'b:' + b.id}`)[0].status, 'started');
});

test('fix round 1 M5: Approve saves the card\'s other changed fields with the approval, or keeps them all in the draft', async () => {
  const { b, cookie, csrf } = await signedIn();
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { projects: [{ id: 'kit', name: 'Kit', answers: { risks: { text: 'Few.' } } }] }, 'agent', NOW).record, NOW);
  const path = 'projects.kit.answers.risks';
  const seen = seenOf(await getRecord(b.id), path);
  const ok = await approvePost(post('/me/approve', { csrf, section: 'projects', open: path, seen, approve: path, [path]: 'Few.', 'projects.kit.name': 'Kit Two' }, { cookie }), deps);
  assert.deepEqual(lineOf(ok, b.id).text, 'Saved and approved.');
  const rec = await getRecord(b.id);
  assert.equal(rec.projects[0].name, 'Kit Two');
  assert.ok(isApproved(rec, path));
  // A bad other field refuses the whole Approve beside the card and keeps everything typed.
  await saveRecord(b.id, mergeRecord(await getRecord(b.id), { projects: [{ id: 'kit', answers: { risks: { text: 'Agent again.' } } }] }, 'agent', NOW).record, NOW);
  const seen2 = seenOf(await getRecord(b.id), path);
  const bad = await approvePost(post('/me/approve', { csrf, section: 'projects', open: path, seen: seen2, approve: path, [path]: 'Mine.', 'projects.kit.live_url': 'nope' }, { cookie }), deps);
  refused(b.id, bad, 'Not saved: Live link: a link starting with https://.');
  assert.equal(locOf(bad).searchParams.get('at'), 'projects');
  const after = await getRecord(b.id);
  assert.equal(after.projects[0].answers.risks?.text, 'Agent again.');
  assert.equal(isApproved(after, path), false);
  const d = await draftOf(cookie, NOW);
  assert.equal(d?.[path], 'Mine.');
  assert.equal(d?.['projects.kit.live_url'], 'nope');
});

test('fix round 1 M7: a record that cannot be read keeps the typed card in the draft', async () => {
  const { b, cookie, csrf } = await signedIn();
  await sql()`UPDATE builders SET record = ${sql().json({ person: 5 })} WHERE id = ${b.id}`;
  const r = await editPost(post('/me/edit', { csrf, section: 'person', 'person.name': 'Typed' }, { cookie }), deps);
  refused(b.id, r, 'Your record could not be read, so nothing was saved. Try again later.');
  assert.equal((await draftOf(cookie, NOW))?.['person.name'], 'Typed');
});

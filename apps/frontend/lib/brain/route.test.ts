/**
 * Brain v2.0 task 1: /mcp serves the four grant tools to every caller, `brain` on or off. The brain tools get their
 * own address (task 14). What is kept from v1: who has `brain` on. `brain` is on for a request when EARNKIT_FLAGS
 * names it, or when the caller's linked builder's GitHub account id is on EARNKIT_BRAIN_GITHUB_IDS (Phase B fix
 * round: ids, not logins, because a login can be renamed and registered again by someone else). A login, a client
 * name, a person's test reason and the owner/test preview never turn it on. Every test sets and clears the env itself, so the file
 * passes under `pnpm test` and `pnpm test:flags-on`.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { BRAIN_SCRUB_LINE, BRAIN_SCRUB_REMOVED, SCRUB_LINE, brainRecorded, scrubToolCalls, withScrubNote } from '../v5/secrets';
import { flagOn } from '../v5/flags';
import { saveInstallation } from '../v5/installations';
import { createHash } from 'node:crypto';
import { POST } from '../../app/mcp/route';
import { POST as BRAIN_POST } from '../../app/mcp/brain/route';
import { brainLookup } from '../v5/mcp-http';
import { linkInstallation, upsertBuilder } from '../v6/builders';
import { brainForInstallation, brainGithubIds, isBrainGithubId, previewForInstallation, withBrainFlag } from '../v6/flag-preview';
import base from './fixtures/tools-067a2cec.json';

after(() => sql().end());

const ENV_KEYS = ['EARNKIT_FLAGS', 'EARNKIT_BRAIN_GITHUB_IDS', 'EARNKIT_OWNER_LOGINS', 'EARNKIT_DOGFOOD_LOGINS', 'EARNKIT_TEST_INSTALLATIONS'];
const clear = () => {
  for (const k of ENV_KEYS) delete process.env[k];
};
beforeEach(clear);
process.env.EARNKIT_URL = 'https://earnkit.test';
afterEach(clear);

const NOW = new Date();
let n = 0;
const uniq = (p: string) => `${p}-${process.pid}-${++n}`;
let gh = 930_000;
/** A fresh installation with this client name, linked to `login`'s builder when given. */
async function install(clientName: string | null, login?: string, audience: string | null = null) {
  const token = uniq('ek_brain_route');
  const id = await saveInstallation(token, clientName, audience);
  const githubId = login ? ++gh : null;
  const b = login ? await upsertBuilder({ github_id: githubId!, login, name: null, avatar_url: null }, NOW) : null;
  if (b) await linkInstallation(id, b.id, NOW);
  return { token, id, builderId: b?.id ?? null, githubId };
}
const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
const post = async (token: string, body: unknown) =>
  (await (await POST(new Request('https://earnkit.test/mcp', { method: 'POST', headers: { ...HEADERS, authorization: `Bearer ${token}` }, body: JSON.stringify(body) }))).json()) as {
    id: number;
    result: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[]; instructions?: string };
  };
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
const INIT = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } };
const call = (name: string, args: unknown = {}) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const names = async (token: string) => (await post(token, LIST)).result.tools!.map((t) => t.name);
const FOUR = ['find', 'track', 'record', 'screen'];
const brainRows = async () => (await sql()`SELECT count(*)::int AS c FROM brain_projects`)[0].c as number;

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const V1_TOOLS = ['checkin', 'report', 'money'] as const;
const unknownAnswer = (name: string) => JSON.parse(JSON.stringify(base.unknown_tool).replaceAll('nope', name));

test('route: a caller with brain on gets the four grant tools at /mcp, the pinned instructions, and no brain tool', async () => {
  const before = await brainRows();
  const on = await install('Grok Bot', uniq('Brain-Founder'));
  const off = await install('Grok Bot', uniq('someone-else'));
  const unlinked = await install('Grok Bot');
  const check = async (who: { token: string }) => {
    assert.deepEqual(await names(who.token), FOUR);
    assert.equal(sha((await post(who.token, INIT)).result.instructions!), base.instructions_sha256);
    for (const name of V1_TOOLS) assert.deepEqual(await post(who.token, call(name, { role: 'chief', idea: 'An idea' })), unknownAnswer(name), name);
    assert.deepEqual(await post(who.token, call('nope')), base.unknown_tool);
  };
  // On by the id list.
  process.env.EARNKIT_BRAIN_GITHUB_IDS = ` 1 , ${on.githubId} ,not-a-number,`;
  assert.equal(await brainForInstallation(on.id), true);
  for (const who of [on, off, unlinked]) await check(who);
  // On for everyone by EARNKIT_FLAGS.
  process.env.EARNKIT_FLAGS = 'brain';
  for (const who of [on, off, unlinked]) await check(who);
  assert.deepEqual(unknownAnswer('checkin'), base.unknown_checkin);
  assert.equal(await brainRows(), before);
});

test('who has brain on: the listed GitHub id only, never a login, a client name or the preview', async () => {
  const listed = await install('Grok Bot', uniq('renamed-founder'));
  process.env.EARNKIT_BRAIN_GITHUB_IDS = String(listed.githubId);
  const digits = await install('Grok Bot', String(listed.githubId));
  const sameLogin = await install('Grok Bot', uniq('renamed-founder'));
  await sql()`UPDATE builders SET login = (SELECT login FROM builders WHERE id = ${listed.builderId}) WHERE id = ${sameLogin.builderId}`;
  assert.equal(await brainForInstallation(listed.id), true);
  for (const other of [digits, sameLogin]) {
    assert.notEqual(other.githubId, listed.githubId);
    assert.equal(await brainForInstallation(other.id), false);
  }
  // A login on the list is not an id: it names nobody.
  const [{ login }] = await sql()<{ login: string }[]>`SELECT login FROM builders WHERE id = ${listed.builderId}`;
  process.env.EARNKIT_BRAIN_GITHUB_IDS = `${login},@${login}`;
  assert.deepEqual(brainGithubIds(), []);
  assert.equal(await brainForInstallation(listed.id), false);
  // A builder with no GitHub account (X only), and an unlinked caller, are never on it.
  const [x] = await sql()`INSERT INTO builders (x_user_id, x_handle) VALUES (${uniq('x')}, ${uniq('xh')}) RETURNING id`;
  const xInstall = await install('Grok Bot');
  await linkInstallation(xInstall.id, x.id as number, NOW);
  const unlinked = await install('Grok Bot');
  process.env.EARNKIT_BRAIN_GITHUB_IDS = `${listed.githubId},0,null,grok bot,${unlinked.id}`;
  assert.equal(await brainForInstallation(xInstall.id), false);
  assert.equal(await brainForInstallation(unlinked.id), false);
  // A test-named client has the owner/test preview and still not `brain`.
  const persona = await install('claude_test');
  process.env.EARNKIT_BRAIN_GITHUB_IDS = `claude_test,${listed.githubId}`;
  assert.equal(await previewForInstallation(persona.id), true);
  assert.equal(await brainForInstallation(persona.id), false);
});

test('the list: numeric ids only, trimmed, unset means nobody; a failed lookup follows EARNKIT_FLAGS', async () => {
  assert.deepEqual(brainGithubIds({}), []);
  assert.deepEqual(brainGithubIds({ EARNKIT_BRAIN_GITHUB_IDS: '' }), []);
  // Anything that is not a number is ignored: a login, a signed or spaced number, a decimal, a leading zero.
  assert.deepEqual(brainGithubIds({ EARNKIT_BRAIN_GITHUB_IDS: ' 583231 , @ada,,ada, 12,-5, 1 2, 3.0, 007, 0x1f, 1e3 ' }), ['583231', '12']);
  const env = { EARNKIT_BRAIN_GITHUB_IDS: '583231,12' };
  for (const id of ['583231', 583231, BigInt(12)]) assert.equal(isBrainGithubId(id, env), true, String(id));
  for (const id of ['58323', '5832310', ' 583231', '0583231', 'ada', '', 0, null, undefined]) assert.equal(isBrainGithubId(id, env), false, String(id));
  for (const id of ['', null, '583231']) assert.equal(isBrainGithubId(id, {}), false);
  // No list: no query is made (an id that is no installation would otherwise still be a query).
  assert.equal(await brainForInstallation(-1), false);
  const errors: unknown[] = [];
  const log = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  try {
    assert.equal(await withBrainFlag(async () => { throw new Error('db down'); }, async () => flagOn('brain')), false);
  } finally {
    console.error = log;
  }
  assert.equal(errors.length, 1);
  assert.equal(await withBrainFlag(async () => true, async () => flagOn('brain')), true);
  assert.equal(await withBrainFlag(async () => false, async () => flagOn('brain')), false);
  // Two requests at once keep their own context.
  const [a, b] = await Promise.all([
    withBrainFlag(async () => true, async () => { await new Promise((r) => setTimeout(r, 5)); return flagOn('brain'); }),
    withBrainFlag(async () => false, async () => { await new Promise((r) => setTimeout(r, 1)); return flagOn('brain'); }),
  ]);
  assert.deepEqual([a, b], [true, false]);
  // EARNKIT_FLAGS already names brain: no lookup at all.
  process.env.EARNKIT_FLAGS = 'brain';
  let looked = false;
  await withBrainFlag(async () => (looked = true), async () => null);
  assert.equal(looked, false);
});


test('the scrub lines: the brain line only for a call the route marks as a brain call; pure', () => {
  const key = 'sk_live_' + 'a1'.repeat(12);
  const reply = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ show_to_builder: 'Done.' }) }] } };
  const show = (m: unknown) => JSON.parse((m as typeof reply).result.content[0].text) as { scrub_note: string; show_to_builder: string };
  assert.deepEqual(show(withScrubNote(reply)), { scrub_note: SCRUB_LINE, show_to_builder: `${SCRUB_LINE}\n\nDone.` });
  assert.deepEqual(show(withScrubNote(reply, 'day')), { scrub_note: BRAIN_SCRUB_REMOVED, show_to_builder: `${BRAIN_SCRUB_REMOVED}\n\nDone.` });
  assert.equal(BRAIN_SCRUB_REMOVED, 'I removed something that looked like a secret key.');
  assert.equal(BRAIN_SCRUB_LINE, 'I removed something that looked like a secret key. The rest was recorded.');
  assert.equal(SCRUB_LINE, 'That looked like a secret key, so I removed it and saved nothing. If it was a live key, roll it now in that dashboard. Never paste keys in chat.');
  assert.deepEqual([...scrubToolCalls([call('find', { q: key })]).tools], [[1, 'find']]);
  for (const odd of [undefined, '', 'not json', '[]', 'null']) assert.equal(brainRecorded('report', false, odd), false);
  // The brain line says "the rest was recorded" only for a report that stored something.
  const stored = JSON.stringify({ project: {}, day: '2026-12-16', stored: { drafts: 2 } });
  const event = JSON.stringify({ project: {}, events: [{ index: 0, type: 'note', result: 'stored' }] });
  const nothing = JSON.stringify({ project: {}, day: '2026-12-16', rejected: [{ in: 'drafts', at: [0], reason: 'x' }], events: [{ result: 'rejected' }] });
  assert.deepEqual([stored, event, nothing, JSON.stringify({ ...JSON.parse(stored), already_reported: true })].map((t) => brainRecorded('report', false, t)), [true, true, false, false]);
  assert.deepEqual([brainRecorded('day', false, stored), brainRecorded('report', true, stored)], [false, false]);
});

const BRAIN = 'https://earnkit.test/mcp/brain';
const brainSend = (token: string, body: unknown) => BRAIN_POST(new Request(BRAIN, { method: 'POST', headers: { ...HEADERS, authorization: `Bearer ${token}` }, body: JSON.stringify(body) }));

test('the brain address: 404 for a caller with brain off, and a failed lookup is the retryable busy answer; /mcp makes no lookup', async () => {
  const on = await install('Grok Bot', uniq('Brain-Blip'), BRAIN);
  const off = await install('Grok Bot', uniq('Not-Brain'), BRAIN);
  const unlinked = await install('Grok Bot', undefined, BRAIN);
  const grants = await install('Grok Bot', uniq('Brain-Grants'));
  const real = brainLookup.forInstallation;
  const errors: unknown[] = [];
  const log = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  let looked = 0;
  try {
    process.env.EARNKIT_BRAIN_GITHUB_IDS = `${on.githubId},${grants.githubId}`;
    // Brain off: the address does not exist for them, whatever they send. An unlinked caller is never looked up.
    for (const who of [off, unlinked]) {
      for (const body of [LIST, INIT, call('day', {})]) {
        const r = await brainSend(who.token, body);
        assert.deepEqual([r.status, await r.json()], [404, { error: 'not_found' }]);
      }
    }
    assert.equal(await brainRows(), await brainRows());
    brainLookup.forInstallation = async (id) => {
      looked++;
      await sql()`SELECT * FROM no_such_table_for_the_brain_lookup WHERE id = ${id}`;
      return true;
    };
    for (const body of [LIST, call('day', {})]) {
      const r = await brainSend(on.token, body);
      assert.deepEqual([r.status, r.headers.get('retry-after')], [503, '30']);
      assert.deepEqual(await r.json(), { error: 'temporarily_unavailable', error_description: 'EarnKit is busy. Try again in a minute.' });
    }
    assert.deepEqual([looked, errors.length], [2, 2]);
    await brainSend(unlinked.token, LIST);
    assert.equal(looked, 2);
    // /mcp serves the four with no brain lookup at all, for a founder on the list too.
    assert.deepEqual(await names(grants.token), FOUR);
    assert.equal(looked, 2);
    // EARNKIT_FLAGS already names brain: no lookup, so nothing to fail.
    brainLookup.forInstallation = async () => {
      throw new Error('never called');
    };
    process.env.EARNKIT_FLAGS = 'brain';
    assert.notEqual((await brainSend(on.token, INIT)).status, 503);
    delete process.env.EARNKIT_FLAGS;
    assert.equal(await withBrainFlag(async () => { throw new Error('db down'); }, async () => 'ran', () => 'busy'), 'busy');
  } finally {
    brainLookup.forInstallation = real;
    console.error = log;
  }
});

test('the brain address for a caller with brain on: day and report only, find is unknown, a scrubbed call gets the brain line', async () => {
  const on = await install('Grok Bot', uniq('Brain-Chief'), BRAIN);
  process.env.EARNKIT_BRAIN_GITHUB_IDS = String(on.githubId);
  const send = async (body: unknown) => (await (await brainSend(on.token, body)).json()) as { result: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[]; instructions?: string } };
  assert.deepEqual((await send(LIST)).result.tools!.map((t) => t.name), ['day', 'report']);
  assert.match((await send(INIT)).result.instructions!, /^EarnKit runs one founder's company day\./);
  for (const name of ['find', 'track', 'checkin', 'money', 'score']) {
    const r = await send(call(name, {}));
    assert.deepEqual([r.result.isError, r.result.content![0].text.includes('The tools are day and report.')], [true, true], name);
  }
  // A day call starts the project; a key in a report is removed before the brain sees it, and the brain's line says so.
  const started = JSON.parse((await send(call('day', { idea: 'A bot team for solo founders', usage_pct: 10 }))).result.content![0].text) as { created?: boolean; orders?: unknown[] };
  assert.deepEqual([started.created, started.orders!.length], [true, 4]);
  const key = 'sk_live_' + 'b2'.repeat(12);
  const reply = (await send(call('report', { events: [{ type: 'note', payload: { text: key } }] }))).result.content![0].text;
  assert.equal(reply.includes(key), false);
  assert.equal((JSON.parse(reply) as { scrub_note: string }).scrub_note, BRAIN_SCRUB_LINE);
  assert.equal(JSON.stringify(await sql()`SELECT payload FROM brain_events WHERE project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${on.builderId})`).includes(key), false);
  // The same token at /mcp is no token there.
  assert.equal((await POST(new Request('https://earnkit.test/mcp', { method: 'POST', headers: { ...HEADERS, authorization: `Bearer ${on.token}` }, body: JSON.stringify(LIST) }))).status, 401);
});

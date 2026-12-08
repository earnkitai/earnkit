/**
 * Brain v1 A7 fixes: who gets the brain tools, at the /mcp route. `brain` is on for a request when EARNKIT_FLAGS
 * names it, or when the caller's linked builder's GitHub login is on EARNKIT_BRAIN_LOGINS. A client name, a person's
 * test reason and the owner/test preview never turn it on. Every test sets and clears the env itself, so the file
 * passes under `pnpm test` and `pnpm test:flags-on`.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { flagOn } from '../v5/flags';
import { saveInstallation } from '../v5/installations';
import { BRAIN_INSTRUCTIONS } from '../v5/tool-text';
import { POST } from '../../app/mcp/route';
import { linkInstallation, upsertBuilder } from '../v6/builders';
import { brainForInstallation, brainLogins, isBrainLogin, previewForInstallation, withBrainFlag } from '../v6/flag-preview';
import base from './fixtures/tools-067a2cec.json';

after(() => sql().end());

const ENV_KEYS = ['EARNKIT_FLAGS', 'EARNKIT_BRAIN_LOGINS', 'EARNKIT_OWNER_LOGINS', 'EARNKIT_DOGFOOD_LOGINS', 'EARNKIT_TEST_INSTALLATIONS'];
const clear = () => {
  for (const k of ENV_KEYS) delete process.env[k];
};
beforeEach(clear);
afterEach(clear);

const NOW = new Date();
let n = 0;
const uniq = (p: string) => `${p}-${process.pid}-${++n}`;
let gh = 930_000;
/** A fresh installation with this client name, linked to `login`'s builder when given. */
async function install(clientName: string | null, login?: string) {
  const token = uniq('ek_brain_route');
  const id = await saveInstallation(token, clientName);
  const b = login ? await upsertBuilder({ github_id: ++gh, login, name: null, avatar_url: null }, NOW) : null;
  if (b) await linkInstallation(id, b.id, NOW);
  return { token, id, builderId: b?.id ?? null };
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

test('route: a builder whose login is on EARNKIT_BRAIN_LOGINS gets the brain tools, and a checkin reaches the tool', async () => {
  const login = uniq('Brain-Founder');
  const on = await install('Grok Bot', login);
  const off = await install('Grok Bot', uniq('someone-else'));
  process.env.EARNKIT_BRAIN_LOGINS = ` other-login , @${login.toUpperCase()} ,`;
  assert.equal(flagOn('brain'), false);
  assert.deepEqual(await names(on.token), [...FOUR, 'checkin', 'report', 'money']);
  assert.deepEqual(await names(off.token), FOUR);
  // The call reaches the tool: a project is made and a step comes back, not the unknown-tool answer.
  const r = await post(on.token, call('checkin', { role: 'chief', idea: 'A booking page for dog groomers' }));
  assert.notEqual(r.result.isError, true, JSON.stringify(r));
  const reply = JSON.parse(r.result.content![0].text) as { created: boolean; step_id: string; project: { stage: string } };
  assert.deepEqual([reply.created, reply.project.stage, typeof reply.step_id], [true, 'intake', 'string']);
  assert.equal((await sql()`SELECT 1 FROM brain_projects WHERE builder_id = ${on.builderId}`).length, 1);
  // The instructions carry the brain sentence for that caller only.
  assert.ok((await post(on.token, INIT)).result.instructions!.endsWith(BRAIN_INSTRUCTIONS));
  assert.equal((await post(off.token, INIT)).result.instructions!.includes(BRAIN_INSTRUCTIONS), false);
  // The flag context ends with the request.
  assert.equal(flagOn('brain'), false);
});

test('route: with brain off for the caller, a call to checkin or report gets exactly the unknown-tool answer', async () => {
  const before = await brainRows();
  const linked = await install('Grok Bot', uniq('not-listed'));
  process.env.EARNKIT_BRAIN_LOGINS = 'somebody-else';
  for (const [name, args] of [['checkin', { role: 'chief', idea: 'An idea' }], ['report', { role: 'chief', outcome: 'done' }]] as const) {
    const r = await post(linked.token, call(name, args));
    assert.deepEqual(r, name === 'checkin' ? base.unknown_checkin : base.unknown_report, name);
  }
  assert.deepEqual(await post(linked.token, call('nope')), base.unknown_tool);
  assert.equal(await brainRows(), before);
});

test('route: a persona or test-named client with EARNKIT_FLAGS unset does not get checkin, though it gets the preview', async () => {
  const before = await brainRows();
  for (const clientName of ['claude_test', 'Lane 2', 'my-dogfood-agent', 'journey-runner', 'My Persona']) {
    // Unlinked, as such a client first arrives: it has the owner/test preview, and still no brain tools.
    const c = await install(clientName);
    assert.equal(await previewForInstallation(c.id), true, clientName);
    // And linked to a builder who is on no list.
    const linked = await install(clientName, uniq('persona-builder'));
    for (const who of [c, linked]) {
      assert.equal(await brainForInstallation(who.id), false, clientName);
      assert.deepEqual(await names(who.token), FOUR, clientName);
      // The unknown-tool answer (in the preview's reply shape, which these callers have): it names the four only.
      const r = await post(who.token, call('checkin', { role: 'chief', idea: 'An idea' }));
      assert.equal(r.result.isError, true, clientName);
      assert.ok(r.result.content![0].text.includes('No tool checkin. The tools are find, track, record and screen.'), r.result.content![0].text);
    }
  }
  // Nor does the owner/test env preview, an owner-flagged person, or a login list that is not the brain's.
  const owner = await install(null, uniq('an-owner'));
  await sql()`UPDATE people SET test_reason = 'owner', test_reason_source = 'test-fixture' WHERE id = (SELECT person_id FROM installations WHERE id = ${owner.id})`;
  const dog = uniq('dogfooder');
  process.env.EARNKIT_DOGFOOD_LOGINS = dog;
  process.env.EARNKIT_OWNER_LOGINS = dog;
  const listed = await install(null, dog);
  process.env.EARNKIT_TEST_INSTALLATIONS = String(listed.id);
  for (const c of [owner, listed]) {
    assert.equal(await previewForInstallation(c.id), true);
    assert.deepEqual(await names(c.token), FOUR);
  }
  assert.equal(await brainRows(), before);
});

test('route: an unlinked caller never gets the brain tools from the list; EARNKIT_FLAGS naming brain gives them to everyone', async () => {
  const unlinked = await install('Grok Bot');
  process.env.EARNKIT_BRAIN_LOGINS = 'grok bot,null,undefined,,';
  assert.equal(await brainForInstallation(unlinked.id), false);
  assert.deepEqual(await names(unlinked.token), FOUR);
  assert.deepEqual(await post(unlinked.token, call('checkin', { role: 'chief' })), base.unknown_checkin);
  process.env.EARNKIT_FLAGS = 'brain';
  assert.deepEqual(await names(unlinked.token), [...FOUR, 'checkin', 'report', 'money']);
  // Reached, and answered by the tool itself: a caller with no founder is asked to sign in.
  const r = await post(unlinked.token, call('checkin', { role: 'chief' }));
  assert.equal(r.result.isError, true);
  assert.equal((JSON.parse(r.result.content![0].text) as { reason: string }).reason, 'sign_in');
});

test('the list: trimmed, any letter case, unset means nobody; a failed lookup follows EARNKIT_FLAGS', async () => {
  assert.deepEqual(brainLogins({}), []);
  assert.deepEqual(brainLogins({ EARNKIT_BRAIN_LOGINS: '' }), []);
  assert.deepEqual(brainLogins({ EARNKIT_BRAIN_LOGINS: ' Jenil04 , @Ada,,ada ' }), ['jenil04', 'ada', 'ada']);
  const env = { EARNKIT_BRAIN_LOGINS: 'Jenil04' };
  assert.equal(isBrainLogin('JENIL04', env), true);
  for (const login of ['jenil', 'jenil044', '', null, undefined]) assert.equal(isBrainLogin(login, env), false, String(login));
  for (const login of ['', null, 'anyone']) assert.equal(isBrainLogin(login, {}), false);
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

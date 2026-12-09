/**
 * Brain v1 A7 fixes: who gets the brain tools, at the /mcp route. `brain` is on for a request when EARNKIT_FLAGS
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
import { BRAIN_INSTRUCTIONS } from '../v5/tool-text';
import { POST, brainLookup } from '../../app/mcp/route';
import { linkInstallation, upsertBuilder } from '../v6/builders';
import { brainForInstallation, brainGithubIds, isBrainGithubId, previewForInstallation, withBrainFlag } from '../v6/flag-preview';
import base from './fixtures/tools-067a2cec.json';

after(() => sql().end());

const ENV_KEYS = ['EARNKIT_FLAGS', 'EARNKIT_BRAIN_GITHUB_IDS', 'EARNKIT_OWNER_LOGINS', 'EARNKIT_DOGFOOD_LOGINS', 'EARNKIT_TEST_INSTALLATIONS'];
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

test('route: a builder whose GitHub id is on EARNKIT_BRAIN_GITHUB_IDS gets the brain tools, and a checkin reaches the tool', async () => {
  const login = uniq('Brain-Founder');
  const on = await install('Grok Bot', login);
  const off = await install('Grok Bot', uniq('someone-else'));
  process.env.EARNKIT_BRAIN_GITHUB_IDS = ` 1 , ${on.githubId} ,not-a-number,`;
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
  process.env.EARNKIT_BRAIN_GITHUB_IDS = '1';
  for (const [name, args] of [['checkin', { role: 'chief', idea: 'An idea' }], ['report', { role: 'chief', outcome: 'done' }]] as const) {
    const r = await post(linked.token, call(name, args));
    assert.deepEqual(r, name === 'checkin' ? base.unknown_checkin : base.unknown_report, name);
  }
  assert.deepEqual(await post(linked.token, call('nope')), base.unknown_tool);
  assert.equal(await brainRows(), before);
});

test('route: a builder whose login equals a listed value but whose id differs does not get the brain tools', async () => {
  const before = await brainRows();
  // The listed account, and a second account that now holds a login spelled like the list's entry: the login the
  // listed account once had, or the listed id's digits themselves.
  const listed = await install('Grok Bot', uniq('renamed-founder'));
  process.env.EARNKIT_BRAIN_GITHUB_IDS = String(listed.githubId);
  const digits = await install('Grok Bot', String(listed.githubId));
  const sameLogin = await install('Grok Bot', uniq('renamed-founder'));
  await sql()`UPDATE builders SET login = (SELECT login FROM builders WHERE id = ${listed.builderId}) WHERE id = ${sameLogin.builderId}`;
  assert.deepEqual(await names(listed.token), [...FOUR, 'checkin', 'report', 'money']);
  for (const other of [digits, sameLogin]) {
    assert.notEqual(other.githubId, listed.githubId);
    assert.equal(await brainForInstallation(other.id), false);
    assert.deepEqual(await names(other.token), FOUR);
    assert.deepEqual(await post(other.token, call('checkin', { role: 'chief', idea: 'An idea' })), base.unknown_checkin);
  }
  // A login on the list is not an id: it names nobody, the account that has that login included.
  const [{ login }] = await sql()<{ login: string }[]>`SELECT login FROM builders WHERE id = ${listed.builderId}`;
  process.env.EARNKIT_BRAIN_GITHUB_IDS = `${login},@${login}`;
  assert.deepEqual(brainGithubIds(), []);
  assert.deepEqual(await names(listed.token), FOUR);
  // A builder with no GitHub account (X only) is never on it.
  const [x] = await sql()`INSERT INTO builders (x_user_id, x_handle) VALUES (${uniq('x')}, ${uniq('xh')}) RETURNING id`;
  const xInstall = await install('Grok Bot');
  await linkInstallation(xInstall.id, x.id as number, NOW);
  process.env.EARNKIT_BRAIN_GITHUB_IDS = `${listed.githubId},0,null`;
  assert.equal(await brainForInstallation(xInstall.id), false);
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
    // A client name never turns them on, whatever the list holds: not its own words, not a listed id as its name.
    const named = await install('424242');
    process.env.EARNKIT_BRAIN_GITHUB_IDS = `${clientName},424242`;
    assert.deepEqual(await names(named.token), FOUR, clientName);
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
  process.env.EARNKIT_BRAIN_GITHUB_IDS = `grok bot,null,undefined,,${unlinked.id}`;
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

test('D2 review: a scrubbed brain call gets the brain\'s own line, never "saved nothing"; the four tools keep theirs', async () => {
  const on = await install('Grok Bot', uniq('Brain-Scrub'));
  process.env.EARNKIT_BRAIN_GITHUB_IDS = String(on.githubId);
  // A key shape made here, never a real key.
  const key = 'sk_live_' + 'a1'.repeat(12);
  const text = async (body: unknown) => {
    const r = await post(on.token, body);
    return { isError: r.result.isError === true, body: JSON.parse(r.result.content![0].text) as { scrub_note?: string; show_to_builder?: string; events?: { result: string }[]; rows?: unknown[] }, raw: JSON.stringify(r) };
  };
  await post(on.token, call('checkin', { role: 'chief', idea: 'A booking page for dog groomers' }));
  // report: the key is taken out of the note and the event's payload, and the rest is recorded.
  const reported = await text(call('report', { role: 'chief', note: `the key is ${key}`, events: [{ type: 'founder_yes', payload: { gate: 'first_offer', quote: 'yes' } }, { type: 'bot_note', payload: { text: `pasted ${key}` } }] }));
  assert.equal(reported.isError, false, reported.raw);
  assert.equal(reported.body.scrub_note, BRAIN_SCRUB_LINE);
  assert.equal(BRAIN_SCRUB_LINE, 'I removed something that looked like a secret key. The rest was recorded.');
  assert.deepEqual(reported.body.events!.map((e) => e.result), ['stored', 'stored']);
  for (const reply of [reported]) for (const words of ['saved nothing', key]) assert.equal(reply.raw.includes(words), false, words);
  const [{ c }] = await sql()`SELECT count(*)::int AS c FROM brain_events e JOIN brain_projects p ON p.id = e.project_id WHERE p.builder_id = ${on.builderId} AND e.type IN ('founder_yes', 'bot_note')`;
  assert.equal(c, 2);
  assert.equal((await sql()`SELECT 1 FROM brain_events e JOIN brain_projects p ON p.id = e.project_id WHERE p.builder_id = ${on.builderId} AND e.payload::text LIKE ${'%' + key + '%'}`).length, 0);
  // A reply with its own line for the founder leads with the brain's line.
  const offer = await text(call('report', { role: 'chief', note: key, events: [{ type: 'offer_set', payload: { product_name: 'Ledger Lint' } }] }));
  assert.ok(offer.body.show_to_builder!.startsWith(`${BRAIN_SCRUB_LINE}\n\nThe terms page still needs:`), offer.raw);
  // checkin and money: the same line.
  const checked = await text(call('checkin', { role: 'growth', project: key }));
  const money = await text(call('money', { project: key }));
  for (const reply of [checked, money]) {
    assert.equal(reply.raw.includes('saved nothing'), false, reply.raw);
    assert.equal(reply.raw.includes(key), false);
  }
  // A refused call recorded nothing, so its line stops after the first sentence.
  assert.equal(checked.isError, true);
  assert.equal(checked.body.scrub_note, BRAIN_SCRUB_REMOVED);
  assert.equal(BRAIN_SCRUB_REMOVED, 'I removed something that looked like a secret key.');
  assert.ok(checked.body.show_to_builder!.startsWith(`${BRAIN_SCRUB_REMOVED}\n\n`));
  assert.equal(money.body.scrub_note, BRAIN_SCRUB_REMOVED);
  const read = await text(call('money', { project: undefined, note: key }));
  assert.equal(read.raw.includes('saved nothing'), false);
  // The four tools keep their line, byte for byte.
  const record = await text(call('record', { action: 'set', facts: { bio: key } }));
  assert.ok(record.raw.includes('saved nothing') || /Saved \d/.test(record.body.show_to_builder ?? ''), record.raw);
  assert.equal(record.raw.includes('The rest was recorded'), false);
  assert.equal(SCRUB_LINE, 'That looked like a secret key, so I removed it and saved nothing. If it was a live key, roll it now in that dashboard. Never paste keys in chat.');
  // A caller without the brain tools who calls one by name gets the unknown-tool answer, with no word of the brain's.
  const off = await install('Grok Bot', uniq('no-brain'));
  const unknown = await post(off.token, call('report', { role: 'chief', note: key }));
  assert.equal(unknown.result.isError, true);
  assert.equal(JSON.stringify(unknown).includes('The rest was recorded'), false);
  assert.equal(JSON.stringify(unknown).includes(BRAIN_SCRUB_REMOVED), false);
  // Pure: the default is the old line.
  const reply = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ show_to_builder: 'Done.' }) }] } };
  const show = (m: unknown) => (JSON.parse((m as typeof reply).result.content[0].text) as { scrub_note: string; show_to_builder: string });
  assert.deepEqual(show(withScrubNote(reply)), { scrub_note: SCRUB_LINE, show_to_builder: `${SCRUB_LINE}\n\nDone.` });
  assert.deepEqual(show(withScrubNote(reply, 'money')), { scrub_note: BRAIN_SCRUB_REMOVED, show_to_builder: `${BRAIN_SCRUB_REMOVED}\n\nDone.` });
  assert.deepEqual([...scrubToolCalls([call('report', { note: key }), call('find', { q: key }), call('money', {})]).tools], [[1, 'find']]);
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

test('second review: "The rest was recorded." only on a report that stored an event or closed a run', async () => {
  const on = await install('Grok Bot', uniq('Brain-Scrub-2'));
  process.env.EARNKIT_BRAIN_GITHUB_IDS = String(on.githubId);
  const key = 'sk_live_' + 'b2'.repeat(12);
  const text = async (body: unknown) => {
    const r = await post(on.token, body);
    return { isError: r.result.isError === true, body: JSON.parse(r.result.content![0].text) as { scrub_note?: string; run_id?: string | null; events?: { result: string }[]; already_reported?: boolean }, raw: JSON.stringify(r) };
  };
  const line = (r: { raw: string; body: { scrub_note?: string } }) => [r.body.scrub_note, r.raw.includes('The rest was recorded')];
  const removed = [BRAIN_SCRUB_REMOVED, false];
  // A checkin that was served, with a key in its idea: nothing "was recorded" in the report's sense.
  const started = await text(call('checkin', { role: 'chief', idea: `A booking page for dog groomers ${key}` }));
  assert.equal(started.isError, false, started.raw);
  assert.deepEqual(line(started), removed);
  // money, reference_for and help.
  assert.deepEqual(line(await text(call('money', { note: key }))), removed);
  const step = (JSON.parse(started.raw) as { result: { content: { text: string }[] } }).result.content[0].text;
  const served = JSON.parse(step) as { step_id: string; run_id: string };
  assert.deepEqual(line(await text(call('checkin', { role: 'chief', reference_for: served.step_id, idea: key }))), removed);
  assert.deepEqual(line(await text(call('report', { role: 'chief', help: true, note: key }))), removed);
  // A report whose events were all rejected, outside a step.
  const rejected = await text(call('report', { role: 'chief', events: [{ type: 'founder_yes', source: 'untrusted', payload: { gate: 'first_offer', quote: key } }] }));
  assert.deepEqual([rejected.isError, rejected.body.events?.map((e) => e.result)], [false, ['rejected']], rejected.raw);
  assert.deepEqual(line(rejected), removed);
  // A report that stored an event, and its replay under the same report_key.
  const stored = await text(call('report', { role: 'chief', report_key: 'k-1', events: [{ type: 'bot_note', payload: { text: `pasted ${key}` } }] }));
  assert.deepEqual(line(stored), [BRAIN_SCRUB_LINE, true]);
  const replay = await text(call('report', { role: 'chief', report_key: 'k-1', events: [{ type: 'bot_note', payload: { text: `pasted ${key}` } }] }));
  assert.equal(replay.body.already_reported, true, replay.raw);
  assert.deepEqual(line(replay), removed);
  // A report that closed a run and carried no event.
  const closed = await text(call('report', { role: 'chief', run_id: served.run_id, outcome: 'done', note: key }));
  assert.deepEqual([closed.body.run_id, line(closed)], [served.run_id, [BRAIN_SCRUB_LINE, true]]);
  // The same run reported again closes nothing.
  assert.deepEqual(line(await text(call('report', { role: 'chief', run_id: served.run_id, outcome: 'done', note: key }))), removed);

  // Pure.
  const j = JSON.stringify;
  assert.equal(brainRecorded('report', false, j({ run_id: null, outcome: null, events: [{ result: 'stored' }] })), true);
  assert.equal(brainRecorded('report', false, j({ run_id: '7', outcome: 'done', events: [] })), true);
  assert.equal(brainRecorded('report', false, j({ run_id: '7', outcome: null, run_open: true, events: [{ result: 'duplicate' }] })), false);
  assert.equal(brainRecorded('report', false, j({ run_id: '7', outcome: 'done', already_reported: true, events: [{ result: 'stored' }] })), false);
  assert.equal(brainRecorded('report', false, j({ run_id: null, outcome: 'done', events: [{ result: 'rejected' }] })), false);
  assert.equal(brainRecorded('report', true, j({ run_id: '7', outcome: 'done' })), false);
  for (const tool of ['checkin', 'money', 'find']) assert.equal(brainRecorded(tool, false, j({ run_id: '7', outcome: 'done', events: [{ result: 'stored' }] })), false);
  for (const odd of [undefined, '', 'not json', '[]', 'null']) assert.equal(brainRecorded('report', false, odd), false);
});

test('second review: a failed brain lookup with a list set is the retryable busy answer, never "no such tool"', async () => {
  const on = await install('Grok Bot', uniq('Brain-Blip'));
  const send = (body: unknown) => POST(new Request('https://earnkit.test/mcp', { method: 'POST', headers: { ...HEADERS, authorization: `Bearer ${on.token}` }, body: JSON.stringify(body) }));
  const real = brainLookup.forInstallation;
  const errors: unknown[] = [];
  const log = console.error;
  console.error = (...a: unknown[]) => void errors.push(a);
  let looked = 0;
  try {
    process.env.EARNKIT_BRAIN_GITHUB_IDS = String(on.githubId);
    // The database fails under the lookup, as it does in a blip.
    brainLookup.forInstallation = async (id) => {
      looked++;
      await sql()`SELECT * FROM no_such_table_for_the_brain_lookup WHERE id = ${id}`;
      return true;
    };
    for (const body of [LIST, call('checkin', { role: 'chief' }), call('find', {})]) {
      const r = await send(body);
      assert.deepEqual([r.status, r.headers.get('retry-after')], [503, '30']);
      const answer = (await r.json()) as { error: string; error_description: string };
      assert.deepEqual(answer, { error: 'temporarily_unavailable', error_description: 'EarnKit is busy. Try again in a minute.' });
      assert.equal(JSON.stringify(answer).includes('not a tool'), false);
    }
    assert.deepEqual([looked, errors.length], [3, 3]);
    // An unlinked caller can never be on the list: no lookup is made for it, so it is never told to try again.
    const unlinked = await install('Grok Bot');
    const before = looked;
    const plain = await POST(new Request('https://earnkit.test/mcp', { method: 'POST', headers: { ...HEADERS, authorization: `Bearer ${unlinked.token}` }, body: JSON.stringify(LIST) }));
    assert.deepEqual([plain.status, looked], [200, before]);
    assert.deepEqual(((await plain.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name), FOUR);
    // The next request, with the database back: the tools are there.
    brainLookup.forInstallation = real;
    assert.deepEqual(await names(on.token), [...FOUR, 'checkin', 'report', 'money']);
    // EARNKIT_FLAGS already names brain: no lookup, so nothing to fail.
    brainLookup.forInstallation = async () => {
      throw new Error('never called');
    };
    process.env.EARNKIT_FLAGS = 'brain';
    assert.equal((await send(LIST)).status, 200);
    delete process.env.EARNKIT_FLAGS;
    // The list empty or unset: the real lookup makes no query and cannot fail; the four tools, as before.
    brainLookup.forInstallation = real;
    for (const list of ['', ' , ', undefined]) {
      if (list === undefined) delete process.env.EARNKIT_BRAIN_GITHUB_IDS;
      else process.env.EARNKIT_BRAIN_GITHUB_IDS = list;
      assert.deepEqual(await names(on.token), FOUR);
      assert.deepEqual(await post(on.token, call('checkin', { role: 'chief' })), base.unknown_checkin);
    }
    // Without a `failed` answer the helper still follows EARNKIT_FLAGS (the pure rule, unchanged).
    assert.equal(await withBrainFlag(async () => { throw new Error('db down'); }, async () => flagOn('brain')), false);
    assert.equal(await withBrainFlag(async () => { throw new Error('db down'); }, async () => 'ran', () => 'busy'), 'busy');
  } finally {
    brainLookup.forInstallation = real;
    console.error = log;
  }
});

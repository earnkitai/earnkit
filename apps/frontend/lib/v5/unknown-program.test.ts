/**
 * v3.9.3: a program the catalog lacks. find and track say it is not in the catalog (never "Say its full name." to a
 * builder who gave one) and the agent hears how to have it added: find with the name and its official page as
 * program_url, which records one request (program_writes, action `request`) and makes no program.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from './db';
import { programFixture } from './fixtures/program';
import { mcpCall } from './fixtures/mcp-call';
import { CATALOG_ADD_NOTE, upsertProgram } from './programs';
import { ADD_ASKED, ADD_LIMITED } from './find';
import { ADD_HELD } from '../v6/program-resolve';
import { PRIVATE_OR_CATALOG, track } from './track';
import { markList } from './installations';
import { ownerDigest } from './owner-digest';
import { flagOn } from './flags';

after(() => sql().end());

const NOW = new Date('2026-12-07T08:00:00Z');
const UNKNOWN = (name: string) => `"${name}" is not in the EarnKit catalog yet. I can find its official page and ask EarnKit to add it.`;

async function installation() {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'unknown-' + Math.random()}) RETURNING id`;
  return r.id as number;
}
const ctx = (id: number, now = NOW) => ({ installationId: id, builderId: null, now });
const requests = async () =>
  (await sql()<{ program_id: string | null; result: string; reason: string; body: { title: string; url: string } }[]>`
    SELECT program_id, result, reason, body FROM program_writes WHERE action = 'request' ORDER BY id`).map((r) => ({ ...r }));

test('v3.9.3: an unknown name with no page: not in the catalog, the agent hears how to add it, nothing is written', async () => {
  const r = await mcpCall(ctx(await installation()), 'find', { program_id: 'Zqx Builder Fund' });
  assert.equal(r.isError, true, r.text);
  assert.equal(r.reply!.show_to_builder, UNKNOWN('Zqx Builder Fund'));
  assert.doesNotMatch(r.text, /Say its full name/);
  assert.ok((r.reply!.agent_note as string).startsWith(CATALOG_ADD_NOTE), r.reply!.agent_note as string);
  assert.match(r.reply!.agent_note as string, /never ask the builder/);
  assert.deepEqual(await requests(), []);
});

test('v3.9.3: an unknown name with its official page records one request, says so, and makes no program', async () => {
  const id = await installation();
  const url = 'https://Grants.Example.org/zqx-fund';
  const r = await mcpCall(ctx(id), 'find', { program_id: 'Zqx Grant Fund', program_url: url });
  assert.equal(r.isError, false, r.text);
  // v3.9.4: with private_rows on (flags-on run), find also saves the builder's private row, and says so.
  const privateOn = flagOn('private_rows');
  assert.equal(r.reply!.show_to_builder, `${ADD_ASKED('Zqx Grant Fund')}${privateOn ? ADD_HELD : ''}`);
  if (!privateOn) {
    assert.equal(r.reply!.show_to_builder, 'I asked EarnKit to add "Zqx Grant Fund" from its official page. It is listed once that page is checked.');
    assert.match(r.reply!.agent_note as string, /^Recorded a request to add this page to the catalog; nothing else was written\. EarnKit adds it once the official page is verified, never guessing its reward, deadline or form\. Call find with it again after it is in the catalog\./);
  } else assert.match(r.reply!.agent_note as string, /^Recorded a request to add this page to the catalog; saved it as private program private-zqx-grant-fund, for this builder only\. Pending verification: /);
  assert.equal(r.reply!.program, null);
  // The host is lower-cased as the URL parser writes it; one row, no program id, nothing in programs.
  assert.deepEqual(await requests(), [{ program_id: null, result: 'requested', reason: 'Zqx Grant Fund: https://grants.example.org/zqx-fund', body: { title: 'Zqx Grant Fund', url: 'https://grants.example.org/zqx-fund' } }]);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM programs WHERE file->>'source_url' = 'https://grants.example.org/zqx-fund'`)[0].n, 0);
  // The same page again, from another installation: already recorded, still one row. v3.9.4: said as pending
  // verification (the request is found), with that installation's own private row under private_rows.
  const again = await mcpCall(ctx(await installation()), 'find', { program_id: 'Zqx Grant Fund', program_url: 'https://grants.example.org/zqx-fund' });
  assert.equal(again.isError, false, again.text);
  assert.match(again.reply!.agent_note as string, privateOn
    ? /^A request to add this page to the catalog was already recorded\. Saved it as private program private-zqx-grant-fund, for this builder only\. Pending verification: /
    : /^A request to add this page to the catalog was already recorded\. Pending verification: /);
  assert.equal((await requests()).length, 1);
  // The owner's digest names it.
  const digest = await ownerDigest(new Date(NOW.getTime() + 3_600_000));
  assert.ok(digest.writes.requested?.includes('Zqx Grant Fund: https://grants.example.org/zqx-fund'), JSON.stringify(digest.writes));
  assert.match(digest.text ?? '', /Programs builders asked to add\n- Zqx Grant Fund: https:\/\/grants\.example\.org\/zqx-fund/);
  // v3.9.4: with private_rows on, the row exists at once and the note names its id (no "call track with the name").
  assert.equal((r.reply!.agent_note as string).includes('saved it as private program private-zqx-grant-fund'), privateOn);
  assert.equal((r.reply!.agent_note as string).includes('call track with the name as program_id'), false);
});

test('v3.9.3: a bad program_url is an input error and records nothing', async () => {
  for (const bad of ['http://grants.example.org/zqx', 'not a link', `https://example.org/${'x'.repeat(500)}`, 42]) {
    const r = await mcpCall(ctx(await installation()), 'find', { program_id: 'Zqx Bad Fund', program_url: bad });
    assert.equal(r.isError, true, String(bad));
    assert.equal(r.reply!.show_to_builder, '', String(bad));
    assert.match(r.reply!.agent_note as string, /^Nothing was recorded\. program_url: .+; fix it and call again\.$/, String(bad));
  }
  const http = await mcpCall(ctx(await installation()), 'find', { program_id: 'Zqx Bad Fund', program_url: 'http://grants.example.org/zqx' });
  assert.match(http.reply!.agent_note as string, /program_url: url: an https link/);
  assert.equal((await requests()).filter((x) => x.body.title === 'Zqx Bad Fund').length, 0);
});

test('v3.9.3: suggestions and list numbers are unchanged with a page, and record nothing', async () => {
  for (const n of [1, 2]) await upsertProgram(programFixture({ id: `v393-quark-${n}`, title: `Quarkly Grant ${n}` }), 'file', NOW);
  const before = (await requests()).length;
  const id = await installation();
  const pick = await mcpCall(ctx(id), 'find', { program_id: 'quarkly', program_url: 'https://example.org/quarkly' });
  assert.match(pick.reply!.show_to_builder as string, /^Which program do you mean: Quarkly Grant [12] or Quarkly Grant [12]\?$/);
  await markList(id, 'h', NOW, ['v393-quark-1', 'v393-quark-2']);
  const gone = await mcpCall(ctx(id), 'find', { program_id: '#9', program_url: 'https://example.org/nine' });
  assert.equal(gone.reply!.show_to_builder, "Number 9 is not in the list. Say a number from the last list or the program's name.");
  assert.doesNotMatch(gone.reply!.agent_note as string, /Not in the catalog/);
  const empty = await mcpCall(ctx(id), 'find', { program_url: 'https://example.org/no-name' });
  assert.match(empty.reply!.agent_note as string, /program_url was not read: pass it with the name as program_id/);
  assert.equal((await requests()).length, before);
});

test('v3.9.3: a page that is a catalog program\'s own is that program, never a request', async () => {
  await upsertProgram(programFixture({ id: 'v393-page', title: 'Pagewise Grant', source_url: 'https://pagewise.example.org/grant' }), 'file', NOW);
  const before = (await requests()).length;
  const r = await mcpCall(ctx(await installation()), 'find', { program_id: 'Some Other Name', program_url: 'https://PAGEWISE.example.org/grant' });
  assert.equal(r.isError, false, r.text);
  assert.equal((r.reply!.program as { id: string }).id, 'v393-page');
  assert.equal((await requests()).length, before);
});

test('v3.9.3: over the day\'s limit, nothing is recorded and the builder hears why', async () => {
  const id = await installation();
  for (let n = 0; n < 10; n++) await mcpCall(ctx(id), 'find', { program_id: `Zqx Limit ${n}`, program_url: `https://limit.example.org/${n}` });
  const r = await mcpCall(ctx(id), 'find', { program_id: 'Zqx Limit 10', program_url: 'https://limit.example.org/10' });
  assert.equal(r.isError, true, r.text);
  assert.equal(r.reply!.show_to_builder, ADD_LIMITED('Zqx Limit 10'));
  assert.equal((await requests()).filter((x) => x.body.url === 'https://limit.example.org/10').length, 0);
});

test('v3.9.3: track on an unknown name says the same line, and its note points at find for the catalog', async () => {
  const c = { installationId: await installation(), builderId: null, now: NOW };
  const r = await track(c, { program_id: 'Zqx Track Fund', status: 'started' });
  assert.equal(r.refused, true);
  assert.equal(r.show_to_builder, UNKNOWN('Zqx Track Fund'));
  assert.ok(r.agent_note.includes(CATALOG_ADD_NOTE), r.agent_note);
  // A builder's own send of a program the catalog lacks, no page: with private_rows, the catalog add and the private
  // row side by side; without, the catalog add alone.
  const own = await track(c, { program_id: 'Zqx Track Fund', status: 'applied', submitted_by: 'builder', ...(flagOn('track_v2') ? { proof: { confirmation: 'confirmation email' } } : {}) });
  assert.equal(own.show_to_builder, UNKNOWN('Zqx Track Fund'));
  assert.equal(own.agent_note.includes(PRIVATE_OR_CATALOG), flagOn('private_rows'), own.agent_note);
  assert.ok(own.agent_note.includes(CATALOG_ADD_NOTE), own.agent_note);
});

test('v3.9.3: with private_rows on, track still saves the builder\'s private row from program_url', async () => {
  const saved = process.env.EARNKIT_FLAGS;
  process.env.EARNKIT_FLAGS = 'track_v2,private_rows';
  try {
    const c = { installationId: await installation(), builderId: null, now: NOW };
    const r = await track(c, { program_id: 'Zqx Private Fund', status: 'applied', submitted_by: 'builder', program_url: 'https://private.example.org/zqx', proof: { confirmation: 'confirmation email 2026-12-06' }, sent_at: '2026-12-06' });
    assert.equal(r.refused, undefined, r.agent_note);
    assert.equal(r.program_id, 'private-zqx-private-fund');
    assert.match(r.agent_note, /^Saved private-zqx-private-fund as a private program\./);
    assert.equal((await requests()).filter((x) => x.body.url === 'https://private.example.org/zqx').length, 0);
  } finally {
    if (saved === undefined) delete process.env.EARNKIT_FLAGS;
    else process.env.EARNKIT_FLAGS = saved;
  }
});

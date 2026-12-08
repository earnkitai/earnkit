/**
 * v3.9.4: a private or pending program never dead-ends find, track or the draft check (the Solo Founders Program run).
 * find returns it as `unlisted_program` (pending verification, or private), track resolves it by name, `private-` id or
 * page, and the draft check runs the generic check on it and stores the draft on the owner's private application. One
 * resolver (`resolveProgram`) serves every path. Called through the tool handlers; flags set per test.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { programFixture } from '../v5/fixtures/program';
import { CATALOG_ADD_NOTE, echoName, upsertProgram } from '../v5/programs';
import { ADD_ASKED, ADD_LIMITED } from '../v5/find';
import { track } from '../v5/track';
import { PRIVATE_BUILDER_SENDS, privatePrograms, savePrivate } from './private-programs';
import { PENDING_TITLE_SCAN, pendingRequest } from '../v5/program-requests';
import { ADD_HELD, BY_NAME_ONLY, BY_PAGE_ONLY, CHECK_NOTHING, PENDING_HELD, PENDING_LINE, PRIVATE_HELD_LINE, genericProgramOf, resolveProgram } from './program-resolve';
import { checkDraft } from './draft-check';
import { EMPTY_RECORD } from './record';

after(() => sql().end());

const ALL = 'private_rows,track_v2,draft_check,reply_fields,proof_first';
const saved = process.env.EARNKIT_FLAGS;
beforeEach(() => {
  process.env.EARNKIT_FLAGS = ALL;
});
afterEach(() => {
  if (saved === undefined) delete process.env.EARNKIT_FLAGS;
  else process.env.EARNKIT_FLAGS = saved;
});
const flags = (f: string) => {
  process.env.EARNKIT_FLAGS = f;
};

const NOW = new Date('2026-12-08T09:00:00Z');
let n = 0;
/** A title and page unique to this file's run (requests are global). */
const program = (what: string) => {
  const k = `${++n}${Math.random().toString(36).slice(2, 6)}`;
  return { title: `Solo ${what} Program ${k}`, url: `https://solo${k}.example.org/program` };
};
const slug = (title: string) => `private-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
async function ctx() {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'resolve-' + Math.random()}) RETURNING id`;
  // v3.9.5: find and the check read a private program's live form; these direct calls serve none (no DNS in tests).
  const readPage = async (url: string): Promise<string> => {
    throw new Error(`not served in tests: ${url}`);
  };
  return { installationId: r.id as number, builderId: null, now: NOW, readPage };
}
const owner = (c: { installationId: number }) => `i:${c.installationId}`;
const requestsAt = async (url: string) => (await sql()`SELECT 1 FROM program_writes WHERE action = 'request' AND body->>'url' = ${url}`).length;
const appRow = async (o: string, id: string) =>
  (await sql()<{ status: string; project_id: string | null; draft_text: Record<string, string> | null; draft_check: { pass: boolean } | null; submitted_by: string | null }[]>`
    SELECT status, project_id, draft_text, draft_check, submitted_by FROM applications WHERE owner = ${o} AND program_id = ${id}`);
const unlisted = (r: { reply: Record<string, unknown> | null }) => r.reply!.unlisted_program as Record<string, unknown> | undefined;
const CLEAN = { why_you: 'I build tools for solo founders and ship them every week.', what: 'A small app that helps one person run a company.' };

// Bug 1: find.

test('bug 1, flags on: find with the name and page records one request and saves the private row; it is returned', async () => {
  const c = await ctx();
  const p = program('Founders');
  const r = await mcpCall(c, 'find', { program_id: p.title, program_url: p.url });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.reply!.show_to_builder, `${ADD_ASKED(p.title)}${ADD_HELD}`);
  assert.equal(r.reply!.program, null);
  assert.deepEqual(unlisted(r), { id: slug(p.title), title: p.title, url: p.url, status: 'pending_verification', details_from: 'builder', sent_by: 'builder' });
  assert.match(r.reply!.agent_note as string, /only the builder sends a private program/i);
  assert.equal(await requestsAt(p.url), 1);
  assert.equal((await privatePrograms(owner(c))).length, 1);
});

test('bug 1, flags on: find again by name, by the page alone, by the private id and by the page as program_id: pending, the same program, no new rows', async () => {
  const c = await ctx();
  const p = program('Again');
  const first = await mcpCall(c, 'find', { program_id: p.title, program_url: p.url });
  const want = unlisted(first);
  for (const args of [{ program_id: p.title }, { program_url: p.url }, { program_id: slug(p.title) }, { program_id: p.url }, { program_id: p.title, program_url: p.url }]) {
    const r = await mcpCall(c, 'find', args);
    assert.equal(r.isError, false, `${JSON.stringify(args)} ${r.text}`);
    assert.equal(r.reply!.show_to_builder, `${PENDING_LINE(p.title)}${PENDING_HELD}`, JSON.stringify(args));
    assert.doesNotMatch(r.reply!.show_to_builder as string, /not in the EarnKit catalog/);
    assert.deepEqual(unlisted(r), want, JSON.stringify(args));
    assert.match(r.reply!.agent_note as string, new RegExp(`program_id ${slug(p.title)}`));
    assert.match(r.reply!.agent_note as string, /states no reward, deadline or form/);
  }
  assert.equal(await requestsAt(p.url), 1);
  assert.equal((await privatePrograms(owner(c))).length, 1);
});

test('bug 1, private_rows off: the first find is v3.9.3\'s; again by name or page it is pending, with no id and no private row', async () => {
  flags('draft_check,track_v2');
  const c = await ctx();
  const p = program('Off');
  const first = await mcpCall(c, 'find', { program_id: p.title, program_url: p.url });
  assert.equal(first.reply!.show_to_builder, ADD_ASKED(p.title));
  assert.match(first.reply!.agent_note as string, /^Recorded a request to add this page to the catalog; nothing else was written\./);
  assert.equal(unlisted(first), undefined);
  // By name alone the page is the request's (unverified); by the page the caller gives, it is theirs.
  for (const [args, fromRequest] of [[{ program_id: p.title }, true], [{ program_url: p.url }, false]] as const) {
    const r = await mcpCall(c, 'find', args);
    assert.equal(r.isError, false, r.text);
    assert.equal(r.reply!.show_to_builder, PENDING_LINE(p.title));
    assert.deepEqual(unlisted(r), { title: p.title, url: p.url, status: 'pending_verification', details_from: 'request', ...(fromRequest ? { url_from: 'request_unverified' } : {}), sent_by: 'builder' });
  }
  assert.equal(await requestsAt(p.url), 1);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM private_programs WHERE owner = ${owner(c)}`)[0].n, 0);
});

test('bug 1: the builder\'s own details come back from their row; a pending-only reply carries none', async () => {
  const c = await ctx();
  const p = program('Details');
  await track(c, { action: 'add_private', private: { title: p.title, url: p.url, organizer: 'Solo Org', reward: 'Up to $2,000', ends_at: '2026-12-20T23:59:00+05:30', tz: 'Asia/Kolkata', note: 'Apply by email.' } });
  const r = await mcpCall(c, 'find', { program_id: p.title, program_url: p.url });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(unlisted(r), {
    id: slug(p.title), title: p.title, url: p.url, status: 'pending_verification', organizer: 'Solo Org', reward: 'Up to $2,000',
    ends_at: '2026-12-20T23:59:00+05:30', tz: 'Asia/Kolkata', note: 'Apply by email.', details_from: 'builder', sent_by: 'builder',
  });
  assert.equal(r.reply!.show_to_builder, `${PENDING_LINE(p.title)}${PENDING_HELD} You gave me: Up to $2,000, closes Dec 20.`);
  // Another owner, flag off: the request only (title and page), never the first owner's details.
  flags('');
  const other = await mcpCall(await ctx(), 'find', { program_id: p.title });
  assert.deepEqual(unlisted(other), { title: p.title, url: p.url, status: 'pending_verification', details_from: 'request', url_from: 'request_unverified', sent_by: 'builder' });
  assert.doesNotMatch(other.text, /2,000|Solo Org|Apply by email|private-/);
});

test('bug 1: a private row with no request is private; a find by its name alone files no request', async () => {
  const c = await ctx();
  const p = program('Quiet');
  await track(c, { action: 'add_private', private: { title: p.title, url: p.url } });
  const r = await mcpCall(c, 'find', { program_id: p.title });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.reply!.show_to_builder, PRIVATE_HELD_LINE(p.title));
  assert.equal((unlisted(r) as { status: string }).status, 'private');
  assert.match(r.reply!.agent_note as string, /^Private program: /);
  assert.equal(await requestsAt(p.url), 0);
});

test('bug 1: another owner sees the pending title and page only; by name nothing is saved, with their own page their own row', async () => {
  const a = await ctx();
  const p = program('Shared');
  await track(a, { action: 'add_private', private: { title: p.title, url: p.url, reward: 'Up to $9,000', note: 'secret note' } });
  await mcpCall(a, 'find', { program_id: p.title, program_url: p.url });
  const b = await ctx();
  // Review S2b: a request matched by name alone is unverified: no row is saved, the page is marked as the request's.
  const r = await mcpCall(b, 'find', { program_id: p.title });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.reply!.show_to_builder, PENDING_LINE(p.title));
  assert.deepEqual(unlisted(r), { title: p.title, url: p.url, status: 'pending_verification', details_from: 'request', url_from: 'request_unverified', sent_by: 'builder' });
  assert.ok((r.reply!.agent_note as string).includes(BY_NAME_ONLY(p.title)), r.reply!.agent_note as string);
  assert.doesNotMatch(r.text, /9,000|secret note/);
  assert.equal((await privatePrograms(owner(b))).length, 0);
  // With the page the caller gives: their own row, known through the request (not 'builder' details).
  const own = await mcpCall(b, 'find', { program_id: p.title, program_url: p.url });
  assert.deepEqual(unlisted(own), { id: slug(p.title), title: p.title, url: p.url, status: 'pending_verification', details_from: 'request', sent_by: 'builder' });
  assert.doesNotMatch(own.text, /9,000|secret note/);
  assert.equal((await privatePrograms(owner(b)))[0].reward, undefined);
  // A private row with no request, by its id, from another owner: the unknown-program refusal, word for word.
  const q = program('Owned');
  await track(a, { action: 'add_private', private: { title: q.title, url: q.url } });
  const id = slug(q.title);
  const miss = await mcpCall(await ctx(), 'find', { program_id: id });
  assert.equal(miss.isError, true);
  assert.equal(miss.reply!.show_to_builder, `"${id}" is not in the EarnKit catalog yet. I can find its official page and ask EarnKit to add it.`);
});

test('bug 1: once the program is in the catalog at that page under another title, the old name with the page is that program', async () => {
  flags('');
  const p = program('Later');
  await mcpCall(await ctx(), 'find', { program_id: p.title, program_url: p.url });
  await upsertProgram(programFixture({ id: `v394-later-${n}`, title: `Renamed Grant ${n}`, source_url: p.url }), 'file', NOW);
  flags(ALL);
  const r = await mcpCall(await ctx(), 'find', { program_id: p.title, program_url: p.url });
  assert.equal(r.isError, false, r.text);
  assert.equal((r.reply!.program as { id: string }).id, `v394-later-${n}`);
  assert.equal(unlisted(r), undefined);
  // Re-review 1: by the old name alone the request's page is unverified, so it never leads to the catalog program.
  const byName = await mcpCall(await ctx(), 'find', { program_id: p.title });
  assert.equal(byName.reply!.program, null, byName.text);
  assert.equal((unlisted(byName) as { url_from?: string }).url_from, 'request_unverified');
});

test('bug 1: a page alone that nothing knows is named as not read, and the list is the reply', async () => {
  const r = await mcpCall(await ctx(), 'find', { program_url: 'https://nothing.example.org/v394' });
  assert.equal(r.isError, false, r.text);
  assert.equal('program' in r.reply!, false);
  assert.match(r.reply!.agent_note as string, /program_url was not read: pass it with the name as program_id/);
  assert.equal(await requestsAt('https://nothing.example.org/v394'), 0);
});

test('bug 1, reply_fields on: a pending or private program reads ok, nothing_ready', async () => {
  const c = await ctx();
  const p = program('Fields');
  for (const r of [await mcpCall(c, 'find', { program_id: p.title, program_url: p.url }), await mcpCall(c, 'find', { program_id: p.title })]) {
    assert.equal(r.reply!.status, 'ok', r.text);
    assert.equal(r.reply!.state, 'nothing_ready');
  }
});

// Bug 2: the draft check.

test('bug 2: track started with the page, then the check by private id, by title and by page: checked and stored', async () => {
  const c = await ctx();
  const p = program('Check');
  const started = await track(c, { program_id: p.title, program_url: p.url, status: 'started' });
  assert.equal(started.refused, undefined, started.agent_note);
  const id = slug(p.title);
  assert.equal(started.program_id, id);
  for (const [k, args] of [['id', { program_id: id }], ['title', { program_id: p.title }], ['page', { program_id: p.url }], ['program_url', { program_id: 'Some Other Words', program_url: p.url }]] as const) {
    const fields = { ...CLEAN, note: `by ${k}` };
    const r = await track(c, { action: 'check', ...args, fields });
    if (k === 'program_url') {
      // A name that is not the row's with its page is a new program to the check: nothing found by that name.
      assert.equal(r.refused, true, r.agent_note);
      continue;
    }
    assert.equal(r.refused, undefined, `${k}: ${r.agent_note}`);
    assert.equal(r.check?.pass, true, `${k}: ${JSON.stringify(r.check?.problems)}`);
    assert.match(r.agent_note, /^The draft passed the generic check\. EarnKit has no form or rules for private-/);
    assert.match(r.agent_note, /Stored on the application\. Only the builder sends it; an agent never sends a private program\.$/);
    const [row] = await appRow(owner(c), id);
    assert.deepEqual(row.draft_text, fields, k);
    assert.equal(row.draft_check?.pass, true);
  }
});

test('bug 2: the generic check fails what it can read: numbers, links, filler, em dashes, unproven claims', async () => {
  const c = await ctx();
  const p = program('Generic');
  await track(c, { action: 'add_private', private: { title: p.title, url: p.url, reward: 'Up to $2,000' } });
  const check = async (fields: Record<string, string>, extra: Record<string, unknown> = {}) => (await track(c, { action: 'check', program_id: p.title, fields, ...extra })).check!;
  // Arbitrary keys, no program name: no unknown_field, missing or program_not_named.
  assert.equal((await check({ anything_at_all: 'We ship a small tool for founders.' })).pass, true);
  const kinds = async (f: Record<string, string>) => (await check(f)).problems.map((x) => x.kind);
  assert.deepEqual(await kinds({ a: 'It has 4,812 paying teams.' }), ['unsupported_number']);
  assert.deepEqual(await kinds({ a: 'See https://unknown.example.net/demo for it.' }), ['unsupported_link']);
  assert.deepEqual(await kinds({ a: 'A seamless tool.' }), ['filler']);
  assert.deepEqual(await kinds({ a: 'One tool — for one founder.' }), ['filler']);
  // The program's own page and reward figure, and a proof link the agent passes, are supported.
  assert.equal((await check({ a: `We read ${p.url} and ask for $2,000.` })).pass, true);
  assert.equal((await check({ a: 'Demo: https://demo.example.net/x' }, { proof_links: ['https://demo.example.net/x'] })).pass, true);
  // proof_first: a first-person traction claim with no proof item fails, and the proof list is returned.
  const unproven = await check({ a: 'We have 300 users already.' });
  assert.ok(unproven.problems.some((x) => x.kind === 'unproven_claim'), JSON.stringify(unproven.problems));
  assert.ok(Array.isArray(unproven.proof));
});

test('bug 2: with no application yet, the check starts it (no project) and stores; on a sent row it stores and keeps the state', async () => {
  const c = await ctx();
  const p = program('Start');
  await track(c, { action: 'add_private', private: { title: p.title, url: p.url } });
  const id = slug(p.title);
  assert.equal((await appRow(owner(c), id)).length, 0);
  const r = await track(c, { action: 'check', program_id: id, fields: CLEAN, project_id: 'x' });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.match(r.agent_note, /project and project_id were not read/);
  const [row] = await appRow(owner(c), id);
  assert.equal(row.status, 'started');
  assert.equal(row.project_id, null);
  assert.deepEqual(row.draft_text, CLEAN);
  const sent = await track(c, { program_id: id, status: 'applied', submitted_by: 'builder', proof: { confirmation: 'Application received' } });
  assert.equal(sent.refused, undefined, sent.agent_note);
  const later = { ...CLEAN, what: 'The same app, one more sentence.' };
  await track(c, { action: 'check', program_id: id, fields: later });
  const [after] = await appRow(owner(c), id);
  assert.equal(after.status, 'applied');
  assert.deepEqual(after.draft_text, later);
});

test('bug 2: a pending program with the caller\'s page is saved and stored; by name alone, or private_rows off, it is returned unstored', async () => {
  flags('track_v2');
  const p = program('Pending');
  await mcpCall(await ctx(), 'find', { program_id: p.title, program_url: p.url });
  flags(ALL);
  const c = await ctx();
  // Review S2b: by name alone the check runs and is returned, and no row is saved from the request.
  const byName = await track(c, { action: 'check', program_id: p.title, fields: CLEAN });
  assert.equal(byName.refused, undefined, byName.agent_note);
  assert.equal(byName.check?.pass, true);
  assert.equal(byName.program_id, undefined);
  assert.match(byName.agent_note, /Not stored: it matched a request by name only/);
  assert.equal((await privatePrograms(owner(c))).length, 0);
  const r = await track(c, { action: 'check', program_id: p.title, program_url: p.url, fields: CLEAN });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.equal(r.program_id, slug(p.title));
  assert.match(r.agent_note, /Stored on the application\./);
  assert.deepEqual((await appRow(owner(c), slug(p.title)))[0].draft_text, CLEAN);
  flags('draft_check');
  const d = await ctx();
  const off = await track(d, { action: 'check', program_id: p.url, fields: CLEAN });
  assert.equal(off.refused, undefined, off.agent_note);
  assert.equal(off.check?.pass, true);
  assert.match(off.agent_note, /^The draft passed the generic check\. EarnKit has no form or rules for "Solo Pending/);
  assert.match(off.agent_note, /Not stored: no row can hold it until the program is in the catalog\./);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM applications WHERE owner = ${owner(d)}`)[0].n, 0);
});

test('bug 2: another owner cannot check a private row; neither row nor request is the refusal with the catalog note', async () => {
  const a = await ctx();
  const p = program('Mine');
  await track(a, { action: 'add_private', private: { title: p.title, url: p.url } });
  const b = await ctx();
  for (const name of [slug(p.title), p.title]) {
    const r = await track(b, { action: 'check', program_id: name, fields: CLEAN });
    assert.equal(r.refused, true);
    assert.ok(r.agent_note.startsWith(CHECK_NOTHING), r.agent_note);
  }
  assert.equal((await sql()`SELECT count(*)::int AS n FROM applications WHERE owner = ${owner(b)}`)[0].n, 0);
  assert.equal((await privatePrograms(owner(b))).length, 0);
  const none = await track(b, { action: 'check', program_id: 'Zqx Nowhere Fund v394', fields: CLEAN });
  assert.equal(none.refused, true);
  assert.equal(none.agent_note, `${CHECK_NOTHING} ${CATALOG_ADD_NOTE}`);
});

test('bug 2: a passing generic check never lets an agent send a private program; the builder\'s own send records', async () => {
  const c = await ctx();
  const p = program('Send');
  await track(c, { program_id: p.title, program_url: p.url, status: 'started' });
  assert.equal((await track(c, { action: 'check', program_id: p.title, fields: CLEAN })).check?.pass, true);
  const agent = await track(c, { program_id: p.title, status: 'applied', final: CLEAN, proof: { confirmation: 'sent' } });
  assert.equal(agent.refused, true);
  assert.equal(agent.show_to_builder, PRIVATE_BUILDER_SENDS(p.title));
  const own = await track(c, { program_id: p.title, status: 'applied', submitted_by: 'builder', proof: { confirmation: 'sent' } });
  assert.equal(own.refused, undefined, own.agent_note);
  assert.equal((await appRow(owner(c), slug(p.title)))[0].submitted_by, 'builder');
});

test('the generic check is a flag on the pure check; without it a catalog check is unchanged', () => {
  const g = genericProgramOf({ id: 'private-x', title: 'X Fund', url: 'https://x.example.org/' }, NOW);
  const fields = { made_up_key: 'A small tool.' };
  assert.deepEqual(checkDraft(g, fields, EMPTY_RECORD, { now: NOW, generic: true }).problems, []);
  assert.deepEqual(checkDraft(g, fields, EMPTY_RECORD, { now: NOW }).problems.map((x) => x.kind), ['unknown_field', 'program_not_named']);
  const catalog = programFixture({ id: 'v394-catalog' });
  assert.deepEqual(checkDraft(catalog, fields, EMPTY_RECORD, { now: NOW }).problems.map((x) => x.kind), ['unknown_field', 'missing', 'program_not_named']);
});

// Consistency: track.

test('track on a pending program: by name alone it is said as pending (no write); with the caller\'s page the row is saved and tracked', async () => {
  flags('');
  const p = program('Track');
  await mcpCall(await ctx(), 'find', { program_id: p.title, program_url: p.url });
  const off = await track(await ctx(), { program_id: p.title, status: 'started' });
  assert.equal(off.refused, true);
  assert.equal(off.show_to_builder, PENDING_LINE(p.title));
  flags(ALL);
  const c = await ctx();
  // Review S2b: a request matched by name alone drives no track write.
  const byName = await track(c, { program_id: p.title, status: 'started' });
  assert.equal(byName.refused, true);
  assert.equal(byName.show_to_builder, PENDING_LINE(p.title));
  assert.ok(byName.agent_note.includes(BY_NAME_ONLY(p.title)), byName.agent_note);
  assert.equal((await privatePrograms(owner(c))).length, 0);
  const on = await track(c, { program_id: p.title, program_url: p.url, status: 'started' });
  assert.equal(on.refused, undefined, on.agent_note);
  assert.equal(on.program_id, slug(p.title));
  assert.match(on.agent_note, /as a private program \(EarnKit has been asked to add it; not checked yet\)/);
  assert.equal((await appRow(owner(c), slug(p.title)))[0].status, 'started');
});

test('interview and refile resolve an own private row by its title and by its page', async () => {
  for (const by of ['title', 'page'] as const) {
    const c = await ctx();
    const p = program('After');
    await track(c, { program_id: p.title, program_url: p.url, status: 'applied', submitted_by: 'builder', proof: { confirmation: 'sent' } });
    const id = slug(p.title);
    const name = by === 'title' ? p.title : p.url;
    const iv = await track(c, { program_id: name, status: 'interview' });
    assert.equal(iv.refused, undefined, `${by}: ${iv.agent_note}`);
    assert.equal(iv.agent_note, `Recorded interview on ${id}.`, by);
    const rf = await track(c, { action: 'refile', program_id: name, project: { name: 'Solo App' } });
    assert.ok(rf.agent_note.includes(id), `${by}: ${rf.agent_note}`);
  }
});

// The resolver.

test('resolveProgram: private id, catalog name, private title, page alone, catalog page, pending; private_rows off reads no row', async () => {
  const c = await ctx();
  const o = owner(c);
  const at = { now: NOW, privateOn: true };
  const p = program('Order');
  const catalogPage = `https://catalog${n}.example.org/`;
  await upsertProgram(programFixture({ id: `v394-order-${n}`, title: p.title, source_url: catalogPage }), 'file', NOW);
  await track(c, { action: 'add_private', private: { title: p.title, url: p.url } });
  // The catalog wins a title it holds; the private id still reaches the row.
  assert.equal((await resolveProgram(o, p.title, at)).kind, 'catalog');
  assert.equal((await resolveProgram(o, slug(p.title), at)).kind, 'private');
  const q = program('Row');
  await track(c, { action: 'add_private', private: { title: q.title, url: q.url } });
  assert.equal((await resolveProgram(o, q.title.toUpperCase(), at)).kind, 'private');
  assert.equal((await resolveProgram(o, '', { ...at, url: q.url })).kind, 'private');
  assert.equal((await resolveProgram(o, q.url, at)).kind, 'private');
  // A new name with a row's page is not that row. Review S5 ruling (kept as documented, and said in find's program_url
  // description): a private row is found by its page only with the page alone or as program_id; with a name, the name
  // decides (two of a builder's programs may share a page). A pending request at the page is the exception (review B1).
  assert.equal((await resolveProgram(o, 'Another Name Entirely', { ...at, url: q.url })).kind, 'none');
  assert.equal((await resolveProgram(o, q.title, { ...at, privateOn: false })).kind, 'none');
  assert.equal((await resolveProgram(o, slug(q.title), { ...at, privateOn: false })).kind, 'none');
  const page = await resolveProgram(o, catalogPage, at);
  assert.equal(page.kind === 'catalog' && page.by, 'page');
  const r = program('Req');
  flags('');
  await mcpCall(await ctx(), 'find', { program_id: r.title, program_url: r.url });
  assert.deepEqual(await resolveProgram(o, r.title.toLowerCase(), at), { kind: 'pending', title: r.title, url: r.url });
  // A word of the title is no private row and no request.
  assert.ok(!['private', 'pending'].includes((await resolveProgram(o, 'Row', { ...at, strict: true })).kind));
  // Review S2d: a request titled with a word a strict lookup never reads ("next") is no match for track, only for find.
  await mcpCall(await ctx(), 'find', { program_id: 'Next', program_url: `https://next${n}.example.org/` });
  assert.equal((await resolveProgram(o, 'next', { ...at, strict: true })).kind, 'none');
  flags(ALL);
  const refused = await track(c, { program_id: 'next', status: 'started' });
  assert.equal(refused.refused, true);
  assert.doesNotMatch(refused.show_to_builder, /not checked yet/);
});

// Review fixes (v3.9.4 review).

/** Files a request for `p` from a fresh owner with private_rows off, so no row of the caller's is made by it. */
async function requestFromAnother(p: { title: string; url: string }) {
  flags('');
  await mcpCall(await ctx(), 'find', { program_id: p.title, program_url: p.url });
  flags(ALL);
}
const DETAILS = { organizer: 'Solo Org', reward: 'Up to $2,000', ends_at: '2026-12-20T23:59:00+05:30', tz: 'Asia/Kolkata', note: 'Apply by email.' };

test('review B1: a request at the page of the caller\'s own row (by its title) is that row; no find, check or track replaces it', async () => {
  const c = await ctx();
  const p = program('Kept');
  await track(c, { action: 'add_private', private: { title: p.title, url: p.url, ...DETAILS } });
  await requestFromAnother(p);
  const before = await privatePrograms(owner(c));
  const alias = `Zqx Alias Words ${n}`;
  const r = await mcpCall(c, 'find', { program_id: alias, program_url: p.url });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(unlisted(r), { id: slug(p.title), title: p.title, url: p.url, status: 'pending_verification', ...DETAILS, details_from: 'builder', sent_by: 'builder' });
  const checked = await track(c, { action: 'check', program_id: alias, program_url: p.url, fields: CLEAN });
  assert.equal(checked.program_id, slug(p.title), checked.agent_note);
  const started = await track(c, { program_id: alias, program_url: p.url, status: 'started' });
  assert.equal(started.refused, undefined, started.agent_note);
  assert.deepEqual(await privatePrograms(owner(c)), before);
  assert.deepEqual((await appRow(owner(c), slug(p.title)))[0].draft_text, CLEAN);
});

test('review B1: a request at the page of the caller\'s one row there (another title) is that row too', async () => {
  const c = await ctx();
  const mine = program('Page');
  await track(c, { action: 'add_private', private: { title: mine.title, url: mine.url, ...DETAILS } });
  await requestFromAnother({ title: `Requested Under Another Title ${n}`, url: mine.url });
  const before = await privatePrograms(owner(c));
  const r = await mcpCall(c, 'find', { program_id: `Zqx Third Name ${n}`, program_url: mine.url });
  assert.equal((unlisted(r) as { id: string }).id, slug(mine.title), r.text);
  assert.deepEqual(await privatePrograms(owner(c)), before);
});

test('review B1: a save the builder did not ask for only creates; it never updates a row of that title', async () => {
  const c = await ctx();
  const p = program('Create');
  await track(c, { action: 'add_private', private: { title: p.title, url: p.url, ...DETAILS } });
  const out = await savePrivate(owner(c), { title: p.title.toUpperCase(), url: 'https://elsewhere.example.org/' }, NOW, { createOnly: true });
  assert.ok(!('limited' in out) && out.created === false);
  const [row] = await privatePrograms(owner(c));
  assert.equal(row.url, p.url);
  assert.equal(row.reward, DETAILS.reward);
});

test('review S1: the caller\'s own page wins over the request\'s; a request for it is filed as in v3.9.3', async () => {
  const p = program('Theirs');
  await requestFromAnother(p);
  const mine = (k: string) => `https://own-${k}-${n}.example.org/apply`;
  const c = await ctx();
  const r = await mcpCall(c, 'find', { program_id: p.title, program_url: mine('find') });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(unlisted(r), { id: slug(p.title), title: p.title, url: mine('find'), status: 'pending_verification', details_from: 'request', sent_by: 'builder' });
  assert.equal(await requestsAt(mine('find')), 1);
  assert.equal(await requestsAt(p.url), 1);
  assert.equal((await privatePrograms(owner(c)))[0].url, mine('find'));
  const d = await ctx();
  await track(d, { action: 'check', program_id: p.title, program_url: mine('check'), fields: CLEAN });
  assert.equal((await privatePrograms(owner(d)))[0]?.url, mine('check'));
  const e = await ctx();
  const t = await track(e, { program_id: p.title, program_url: mine('track'), status: 'started' });
  assert.equal(t.refused, undefined, t.agent_note);
  assert.equal((await privatePrograms(owner(e)))[0]?.url, mine('track'));
});

test('review S3: a builder\'s past send on a pending program takes the import bucket, not the 20 new private rows', async () => {
  const c = await ctx();
  for (let i = 0; i < 20; i++) await track(c, { action: 'add_private', private: { title: `Filler Row ${i} ${n}`, url: `https://filler${i}-${n}.example.org/` } });
  const p = program('Import');
  await requestFromAnother(p);
  const r = await track(c, { program_id: p.title, program_url: p.url, status: 'applied', submitted_by: 'builder', proof: { confirmation: 'sent' } });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.equal(r.program_id, slug(p.title));
});

test('review S5: find over the day\'s private rows keeps the request and says no row was saved', async () => {
  const c = await ctx();
  for (let i = 0; i < 20; i++) await track(c, { action: 'add_private', private: { title: `Spent Row ${i} ${n}`, url: `https://spent${i}-${n}.example.org/` } });
  const p = program('Spent');
  const r = await mcpCall(c, 'find', { program_id: p.title, program_url: p.url });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.reply!.show_to_builder, ADD_ASKED(p.title));
  assert.match(r.reply!.agent_note as string, /Today's limit of new private programs is spent, so it was not saved as a private program; the request stands\./);
  assert.equal(unlisted(r), undefined);
  assert.equal(await requestsAt(p.url), 1);
  assert.equal((await privatePrograms(owner(c))).length, 20);
});

test('review S5: over the day\'s requests with private_rows on, nothing is recorded or saved', async () => {
  const c = await ctx();
  for (let i = 0; i < 10; i++) {
    const q = program(`Req${i}`);
    assert.equal((await mcpCall(c, 'find', { program_id: q.title, program_url: q.url })).isError, false);
  }
  const p = program('Over');
  const r = await mcpCall(c, 'find', { program_id: p.title, program_url: p.url });
  assert.equal(r.isError, true, r.text);
  assert.equal(r.reply!.show_to_builder, ADD_LIMITED(p.title));
  assert.equal(await requestsAt(p.url), 0);
  assert.equal((await privatePrograms(owner(c))).length, 10);
});

test('review S2d: titles are echoed quoted (echoName) in builder lines and the check note', async () => {
  const c = await ctx();
  const p = program('Echo');
  await track(c, { action: 'add_private', private: { title: p.title, url: p.url } });
  assert.equal((await mcpCall(c, 'find', { program_id: p.title })).reply!.show_to_builder, `${echoName(p.title)} is saved for you only. It's on no public list, and only you send it.`);
  const q = program('EchoReq');
  await requestFromAnother(q);
  flags('draft_check');
  const off = await track(await ctx(), { action: 'check', program_id: q.title, fields: CLEAN });
  assert.ok(off.agent_note.includes(`EarnKit has no form or rules for ${echoName(q.title)}:`), off.agent_note);
});

// Re-review fixes.

test('re-review 1: find with a private row\'s name and a catalog page is that catalog program; no request is filed for it', async () => {
  const a = await ctx();
  const p = program('Foo');
  const listedPage = `https://listed${n}.example.org/apply`;
  await upsertProgram(programFixture({ id: `v394-listed-${n}`, title: `Listed Grant ${n}`, source_url: listedPage }), 'file', NOW);
  await track(a, { action: 'add_private', private: { title: p.title, url: p.url } });
  const r = await mcpCall(a, 'find', { program_id: p.title, program_url: listedPage });
  assert.equal(r.isError, false, r.text);
  assert.equal((r.reply!.program as { id: string }).id, `v394-listed-${n}`);
  assert.equal(unlisted(r), undefined);
  assert.equal(await requestsAt(listedPage), 0);
  // Another owner by that name alone: no request leads them to the catalog program, and nothing is written on it.
  const b = await ctx();
  assert.equal((await resolveProgram(owner(b), p.title, { now: NOW, strict: true, privateOn: true })).kind, 'none');
  const started = await track(b, { program_id: p.title, status: 'started' });
  assert.equal(started.refused, true, started.agent_note);
  assert.equal((await appRow(owner(b), `v394-listed-${n}`)).length, 0);
});

test('re-review 1: a request matched by title alone never leads to the catalog program at its page; the caller\'s own page does', async () => {
  // A request filed before the program was listed at its page (as before the fix): title Foo, page the catalog's.
  const p = program('Legacy');
  await requestFromAnother(p);
  await upsertProgram(programFixture({ id: `v394-legacy-${n}`, title: `Legacy Listed ${n}`, source_url: p.url }), 'file', NOW);
  const b = await ctx();
  const at = { now: NOW, strict: true, privateOn: true };
  assert.deepEqual(await resolveProgram(owner(b), p.title, at), { kind: 'pending', title: p.title, url: p.url });
  for (const args of [{ program_id: p.title, status: 'started' }, { program_id: p.title, status: 'interview' }, { action: 'refile', program_id: p.title, project: { name: 'Solo App' } }]) {
    const r = await track(b, args);
    assert.equal(r.refused, true, `${JSON.stringify(args)} ${r.agent_note}`);
  }
  const check = await track(b, { action: 'check', program_id: p.title, fields: CLEAN });
  assert.match(check.agent_note, /Not stored: it matched a request by name only/);
  assert.equal((await appRow(owner(b), `v394-legacy-${n}`)).length, 0);
  const byPage = await resolveProgram(owner(b), p.title, { ...at, url: p.url });
  assert.equal(byPage.kind === 'catalog' && byPage.row.id, `v394-legacy-${n}`);
});

test('re-review 2: a request matched by the page alone saves no row under its title; the builder\'s own name does', async () => {
  const p = program('PageOnly');
  await requestFromAnother(p);
  const c = await ctx();
  for (const args of [{ program_url: p.url }, { program_id: p.url }]) {
    const r = await mcpCall(c, 'find', args);
    assert.equal(r.isError, false, r.text);
    assert.equal(r.reply!.show_to_builder, PENDING_LINE(p.title), JSON.stringify(args));
    assert.ok((r.reply!.agent_note as string).includes(BY_PAGE_ONLY(p.title)), r.reply!.agent_note as string);
    assert.deepEqual(unlisted(r), { title: p.title, url: p.url, status: 'pending_verification', details_from: 'request', sent_by: 'builder' });
  }
  const started = await track(c, { program_id: p.url, status: 'started' });
  assert.equal(started.refused, true);
  assert.equal(started.show_to_builder, PENDING_LINE(p.title));
  assert.ok(started.agent_note.includes(BY_PAGE_ONLY(p.title)), started.agent_note);
  const sent = await track(c, { program_id: p.url, status: 'applied', submitted_by: 'builder', proof: { confirmation: 'sent' } });
  assert.equal(sent.refused, true);
  assert.doesNotMatch(sent.show_to_builder, /^Sent /);
  const checked = await track(c, { action: 'check', program_id: p.url, fields: CLEAN });
  assert.equal(checked.check?.pass, true);
  assert.match(checked.agent_note, /Not stored: it matched a request by its page alone/);
  assert.equal((await privatePrograms(owner(c))).length, 0);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM applications WHERE owner = ${owner(c)}`)[0].n, 0);
  // With the builder's own name and the page, their row under their name.
  const own = `My Own Name ${n}`;
  const r = await track(c, { program_id: own, program_url: p.url, status: 'started' });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.equal(r.program_id, slug(own));
  assert.deepEqual((await privatePrograms(owner(c))).map((x) => x.title), [own]);
});

test('review S4: a title lookup reads only the newest PENDING_TITLE_SCAN pending requests; by page it is unlimited', async () => {
  assert.equal(PENDING_TITLE_SCAN, 200);
  const p = program('Scan');
  await requestFromAnother(p);
  const same = (t: string) => t === p.title;
  assert.deepEqual(await pendingRequest(undefined, same), { title: p.title, url: p.url });
  const db = sql();
  const later = new Date(NOW.getTime() + 86_400_000);
  const filler = `https://scan-filler-${n}.example.org/`;
  await db`INSERT INTO program_writes (at, program_id, action, result, reason, body)
    SELECT ${later}, NULL, 'request', 'requested', 'filler', jsonb_build_object('title', 'Filler ' || i, 'url', ${filler} || i)
    FROM generate_series(1, ${PENDING_TITLE_SCAN}) AS i`;
  try {
    assert.equal(await pendingRequest(undefined, same), null);
    assert.deepEqual(await pendingRequest(p.url, same), { title: p.title, url: p.url });
  } finally {
    await db`DELETE FROM program_writes WHERE action = 'request' AND body->>'url' LIKE ${filler + '%'}`;
  }
  assert.deepEqual(await pendingRequest(undefined, same), { title: p.title, url: p.url });
});

test('review S5: the generic check\'s synthetic Program defaults never reach a reply or a stored row', async () => {
  const c = await ctx();
  const p = program('Synthetic');
  await track(c, { program_id: p.title, program_url: p.url, status: 'started' });
  const checked = await track(c, { action: 'check', program_id: p.title, fields: CLEAN });
  const found = await mcpCall(c, 'find', { program_id: p.title });
  const [app] = await sql()`SELECT to_jsonb(a) AS j FROM applications a WHERE owner = ${owner(c)} AND program_id = ${slug(p.title)}`;
  const [file] = await sql()`SELECT file FROM private_programs WHERE owner = ${owner(c)}`;
  const SYNTHETIC = /existing_work|min_product_score|sign_in|"submit"|verified_at|"status":"active"|in_person|any_chain|submission_requirements/;
  for (const [what, text] of [['check', JSON.stringify(checked)], ['find', found.text], ['application', JSON.stringify(app.j)], ['private row', JSON.stringify(file.file)]] as const)
    assert.doesNotMatch(text, SYNTHETIC, what);
});

/**
 * v3.8 G-B I F2: a builder's agent reports a wrong catalog date (track action report_date). It is stored, checked with
 * the official-page reader, and written through programs-api's checked path when the page states it word for word;
 * else kept for the operator and named in the daily digest.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { track } from '../v5/track';
import { programFixture } from '../v5/fixtures/program';
import { getProgram, upsertProgram } from '../v5/programs';
import { ownerDigest } from '../v5/owner-digest';
import { readReported } from './date-reports';
import { flagOn } from '../v5/flags';

after(() => sql().end());
let flags: string | undefined;
beforeEach(() => {
  flags = process.env.EARNKIT_FLAGS;
  process.env.EARNKIT_FLAGS = 'track_v2';
});
afterEach(() => {
  if (flags === undefined) delete process.env.EARNKIT_FLAGS;
  else process.env.EARNKIT_FLAGS = flags;
});

const NOW = new Date('2026-11-30T06:00:00Z');
const QUOTE = 'Applications close December 20, 2026 at 23:59 UTC.';
const PAGE = `<html><body><h1>Grants</h1><p>${QUOTE}</p><p>${'Builders apply here. '.repeat(80)}</p></body></html>`;
const readPage = async () => PAGE;
const write = { probe: async () => undefined, programsDir: null, onChange: () => undefined };
async function ctx() {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'dr-' + Math.random()}) RETURNING id`;
  return { installationId: r.id as number, builderId: null, now: NOW, readPage, write };
}
async function program(source: 'api' | 'file') {
  const id = `gbi-f2-${source}-${Math.random().toString(36).slice(2, 8)}`;
  await upsertProgram(programFixture({ id, title: `Date Grant ${id}`, ends_at: '2026-12-15T23:59:00Z', summary: 'Up to $5,000 per grant', verified_at: '2026-11-29', official_url: 'https://example.com/grants' }), source, NOW);
  return id;
}
const report = (id: string, over: Record<string, unknown> = {}) =>
  ({ action: 'report_date', program_id: id, field: 'ends_at', date: '2026-12-20T23:59:00Z', quote: QUOTE, source_url: 'https://example.com/grants', ...over });
const stored = async (id: string) => (await sql()<{ result: string; note: string }[]>`SELECT result, note FROM date_reports WHERE program_id = ${id} ORDER BY id`);

test('an API row whose official page states the reported date word for word is corrected through the checked write path', async () => {
  const c = await ctx();
  const id = await program('api');
  const r = await track(c, report(id));
  assert.equal(r.refused, undefined, r.agent_note);
  assert.match(r.agent_note, /^applied: ends_at is now 2026-12-20T23:59:00.000Z/);
  assert.equal((await getProgram(id))!.file.ends_at, '2026-12-20T23:59:00.000Z');
  assert.deepEqual((await stored(id)).map((x) => x.result), ['applied']);
  const [audit] = await sql()<{ result: string; reason: string | null }[]>`SELECT result, reason FROM program_writes WHERE program_id = ${id} ORDER BY id DESC LIMIT 1`;
  assert.deepEqual([audit.result, audit.reason], ['updated', 'ends_at reported by a builder; the official page states it word for word']);
  // Reported again: the catalog already says it.
  assert.match((await track(c, report(id))).agent_note, /^same:/);
});

test('kept for the operator: a curated file row, a quote not on the page, a day with no time; the digest names them', async () => {
  const c = await ctx();
  const curated = await program('file');
  assert.match((await track(c, report(curated))).agent_note, /^kept: A curated program/);
  const api = await program('api');
  assert.match((await track(c, report(api, { quote: 'Applications close December 21, 2026.' }))).agent_note, /does not hold the quote word for word/);
  assert.match((await track(c, report(api, { date: '2026-12-20' }))).agent_note, /the operator sets its time and zone/);
  const named = `gbi-f2-named-${Math.random().toString(36).slice(2, 8)}`;
  await upsertProgram(programFixture({ id: named, title: 'Named Day Grant', ends_at: '2026-12-15T23:59:00Z', summary: 'Up to $5,000 · closes Dec 15', verified_at: '2026-11-29', official_url: 'https://example.com/grants' }), 'api', NOW);
  assert.match((await track(c, report(named))).agent_note, /the summary names the old day/);
  assert.equal((await getProgram(curated))!.file.ends_at, '2026-12-15T23:59:00Z');
  assert.equal((await getProgram(api))!.file.ends_at, '2026-12-15T23:59:00Z');
  const fix = (await ownerDigest(NOW)).health.toFix ?? [];
  assert.ok(fix.some((f) => f.id === curated && f.fix.startsWith('a builder reports ends_at 2026-12-20T23:59:00.000Z (https://example.com/grants)')), JSON.stringify(fix));
  assert.equal(fix.filter((f) => f.id === api).length, 2);
});

test('refused: no such catalog program, an unread date; off, report_date is an unknown key', async () => {
  const c = await ctx();
  assert.match((await track(c, report('no-such-program-gbi'))).agent_note, /no catalog program by that id/);
  const id = await program('api');
  assert.match((await track(c, report(id, { date: 'Dec 20' }))).agent_note, /date: an ISO date/);
  assert.equal((await stored(id)).length, 0);
  assert.deepEqual(readReported('2026-02-30'), null);
  delete process.env.EARNKIT_FLAGS;
  if (!flagOn('track_v2')) assert.equal((await track(c, report(id))).refused, true);
});

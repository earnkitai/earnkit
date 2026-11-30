/**
 * v3.8 G-B C (`track_v2`): which project a track row is filed under. G-B filed EarnKit's build brief for Circle under
 * Pip & Crew (the last find's project), two skips under github.com/coinbase/onchainkit (a repo only looked up), and
 * refused the record's own ids ("project_id earnkit is not known").
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from './db';
import { mcpCall } from './fixtures/mcp-call';
import { programFixture } from './fixtures/program';
import { connectInstallation, rememberProject, saveInstallation } from './installations';
import { upsertProgram } from './programs';
import { linkInstallation, saveRecord, upsertBuilder } from '../v6/builders';
import { EMPTY_RECORD, mergeRecord } from '../v6/record';
import { recordProjectOf, slugOf } from './track-project';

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

const NOW = new Date('2026-11-30T01:00:00Z');
const SIX = [
  { id: 'earnkit', name: 'EarnKit', live_url: 'https://earnkit.com' },
  { id: 'tokens-fun', name: 'tokens.fun', live_url: 'https://tokens.fun' },
  { id: 'pip-and-crew', name: 'Pip & Crew' },
  { id: 'formfit', name: 'Formfit' },
  { id: 'allowance', name: 'Allowance' },
  { id: 'ff', name: 'Founder File' },
];

let gh = 5_050_000;
async function builderWith(projects: object[]) {
  const token = 'pick-' + Math.random();
  await saveInstallation(token, 'Jenil AI');
  const id = (await connectInstallation(token))!.id;
  const b = await upsertBuilder({ github_id: ++gh, login: 'pick' + gh, name: 'Jenil', avatar_url: null }, NOW);
  await linkInstallation(id, b.id, NOW);
  await saveRecord(b.id, mergeRecord(EMPTY_RECORD, { projects }, 'builder', NOW).record, NOW);
  return { ctx: { installationId: id, builderId: b.id, now: NOW }, owner: `b:${b.id}` };
}
const rowsOf = async (owner: string, program: string) =>
  (await sql()`SELECT project_id, status, stage FROM applications WHERE owner = ${owner} AND program_id = ${program} ORDER BY project_id`).map((r) => ({ ...r }));

beforeEach(async () => {
  for (const id of ['gbc-circle', 'gbc-ship', 'gbc-fe'])
    await upsertProgram(programFixture({ id, title: `${id} Grant`, ends_at: '2026-12-20T00:00:00Z' }), 'file', NOW);
});

test('G-B repro: a build brief with no project after a Pip & Crew find is refused, naming the six projects', async () => {
  const { ctx, owner } = await builderWith(SIX);
  await rememberProject(ctx.installationId, 'name:pip & crew');
  const r = await mcpCall(ctx, 'track', { program_id: 'gbc-circle', status: 'needs_build', note: 'Deploy on Arc' });
  assert.equal(r.isError, true, r.text);
  assert.match(r.reply!.agent_note as string, /6 projects and this call names none: pass project_id, one of earnkit \(EarnKit\), tokens-fun \(tokens\.fun\), pip-and-crew \(Pip & Crew\)/);
  assert.deepEqual(await rowsOf(owner, 'gbc-circle'), []);
});

test("the record's own ids are accepted, in any case or as the name's slug, and file the row under that project", async () => {
  const { ctx, owner } = await builderWith(SIX);
  await rememberProject(ctx.installationId, 'name:pip & crew');
  for (const [program, id] of [['gbc-circle', 'earnkit'], ['gbc-ship', 'Pip-And-Crew'], ['gbc-fe', 'founder-file']] as const) {
    const r = await mcpCall(ctx, 'track', { program_id: program, status: 'needs_build', project_id: id });
    assert.equal(r.isError, false, r.text);
    assert.doesNotMatch(r.text, /is not known/);
  }
  assert.deepEqual((await rowsOf(owner, 'gbc-circle')).map((x) => x.project_id), ['name:earnkit']);
  assert.deepEqual((await rowsOf(owner, 'gbc-ship')).map((x) => x.project_id), ['name:pip & crew']);
  assert.deepEqual((await rowsOf(owner, 'gbc-fe')).map((x) => x.project_id), ['name:founder file']);
});

test('an unknown project_id is refused naming the choices, not ignored', async () => {
  const { ctx, owner } = await builderWith(SIX);
  const r = await mcpCall(ctx, 'track', { program_id: 'gbc-circle', status: 'needs_build', project_id: 'onchainkit' });
  assert.equal(r.isError, true);
  assert.match(r.reply!.agent_note as string, /project_id onchainkit is not one of the builder's projects: pass one of earnkit \(EarnKit\)/);
  assert.deepEqual(await rowsOf(owner, 'gbc-circle'), []);
});

test("one record project: a call with none is that project's", async () => {
  const { ctx, owner } = await builderWith([{ id: 'earnkit', name: 'EarnKit', live_url: 'https://earnkit.com' }]);
  await rememberProject(ctx.installationId, 'https://github.com/coinbase/onchainkit');
  const s = await mcpCall(ctx, 'track', { program_id: 'gbc-fe', status: 'skipped' });
  assert.equal(s.isError, false, s.text);
  assert.deepEqual((await rowsOf(owner, 'gbc-fe')).map((x) => x.project_id), ['name:earnkit']);
});

test('no record project: a repo the builder only looked up in find is never attached', async () => {
  const { ctx, owner } = await builderWith([]);
  await rememberProject(ctx.installationId, 'https://github.com/coinbase/onchainkit');
  const r = await mcpCall(ctx, 'track', { program_id: 'gbc-fe', status: 'skipped' });
  assert.equal(r.isError, true, r.text);
  assert.match(r.reply!.agent_note as string, /last find was about github\.com\/coinbase\/onchainkit, which is not shown to be the builder's/);
  assert.deepEqual(await rowsOf(owner, 'gbc-fe'), []);
});

test('interview takes project_id and stages the row of that project', async () => {
  const { ctx, owner } = await builderWith(SIX);
  for (const id of ['earnkit', 'pip-and-crew'])
    await mcpCall(ctx, 'track', { program_id: 'gbc-ship', status: 'applied', submitted_by: 'builder', project_id: id, proof: { confirmation: 'Submitted Nov 12' } });
  const r = await mcpCall(ctx, 'track', { program_id: 'gbc-ship', status: 'interview', project_id: 'pip-and-crew' });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual((await rowsOf(owner, 'gbc-ship')).map((x) => [x.project_id, x.stage]), [['name:earnkit', null], ['name:pip & crew', 'interview']]);
});

test('slugs and record lookup', () => {
  assert.equal(slugOf('Pip & Crew'), 'pip-and-crew');
  const r = mergeRecord(EMPTY_RECORD, { projects: SIX }, 'builder', NOW).record;
  assert.equal(recordProjectOf(r, 'EARNKIT')?.id, 'earnkit');
  assert.equal(recordProjectOf(r, 'founder-file')?.id, 'ff');
  assert.equal(recordProjectOf(r, 'nope'), null);
});

test("several record projects: a result with no project takes the program's one row", async () => {
  const { ctx, owner } = await builderWith(SIX);
  await rememberProject(ctx.installationId, 'name:pip & crew');
  await mcpCall(ctx, 'track', { program_id: 'gbc-circle', status: 'applied', submitted_by: 'builder', project_id: 'earnkit', proof: { confirmation: 'Submitted Nov 5' } });
  const r = await mcpCall(ctx, 'track', { program_id: 'gbc-circle', status: 'rejected' });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual((await rowsOf(owner, 'gbc-circle')).map((x) => [x.project_id, x.status]), [['name:earnkit', 'rejected']]);
});

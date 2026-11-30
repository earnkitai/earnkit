/**
 * v3.8 G-B E (`draft_check`, `track_v2`): storing a checked draft never needs a `track started` first. G-B: soonami
 * Venturethon 11 was applied and in interview; its passing draft was "not stored until track started", and started
 * would have been the wrong state change, so the only copy was a local file.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { programFixture } from '../v5/fixtures/program';
import { upsertProgram } from '../v5/programs';
import { track } from '../v5/track';
import { draftHash } from './draft-check';
import { CHECK_FAILED, NOT_CHECKED_TEXT } from './drafts';

after(() => sql().end());
const NOW = new Date('2026-11-30T00:58:00Z');
let flags: string | undefined;
beforeEach(() => {
  flags = process.env.EARNKIT_FLAGS;
  process.env.EARNKIT_FLAGS = 'draft_check,track_v2';
});
afterEach(() => {
  if (flags === undefined) delete process.env.EARNKIT_FLAGS;
  else process.env.EARNKIT_FLAGS = flags;
});

async function ctx() {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'ds-' + Math.random()}) RETURNING id`;
  return { installationId: r.id as number, builderId: null, now: NOW };
}
const SOONAMI = (id: string) => programFixture({
  id, title: 'soonami Venturethon 11', short_title: 'soonami',
  submission_requirements: [{ key: 'pitch', label: 'Pitch', type: 'text', required: true, from: 'project', kind: 'one_liner', todo: 'a pitch' }],
});
const rows = async (owner: string, id: string) =>
  (await sql()`SELECT status, stage, draft_text, draft_check->>'hash' AS hash FROM applications WHERE owner = ${owner} AND program_id = ${id}`).map((r) => ({ ...r }));
const DRAFT = { pitch: 'EarnKit for soonami Venturethon 11: an agent that finds the programs a builder fits.' };

test('G-B repro: a passing draft for an application in interview is stored on it, and its state stays interview', async () => {
  const c = await ctx();
  const owner = `i:${c.installationId}`;
  const id = `ds-${Math.random().toString(36).slice(2, 8)}`;
  await upsertProgram(SOONAMI(id), 'file', NOW);
  await track(c, { program_id: id, status: 'applied', submitted_by: 'builder', proof: { confirmation: 'Accepted into the cohort Nov 16' } });
  await track(c, { program_id: id, status: 'interview' });
  const r = await track(c, { action: 'check', program_id: id, fields: DRAFT });
  assert.equal(r.check?.pass, true, r.agent_note);
  assert.match(r.agent_note, /Stored on the application\./);
  assert.deepEqual(await rows(owner, id), [{ status: 'applied', stage: 'interview', draft_text: DRAFT, hash: draftHash(DRAFT) }]);
});

test('with no row, the check starts the application itself; the agent send gate still holds', async () => {
  const c = await ctx();
  const owner = `i:${c.installationId}`;
  const id = `ds-${Math.random().toString(36).slice(2, 8)}`;
  await upsertProgram(SOONAMI(id), 'file', NOW);
  const failing = await track(c, { action: 'check', program_id: id, fields: { pitch: 'A pitch with no program name and 9,999 users.' } });
  assert.equal(failing.check?.pass, false);
  assert.match(failing.agent_note, /Stored on the application\./);
  assert.equal((await rows(owner, id))[0].status, 'started');
  // E11: an agent's applied needs a passing check of the text it sends.
  const PROOF = { url: 'https://example.com/thanks' };
  assert.equal((await track(c, { program_id: id, status: 'applied', proof: PROOF, final: DRAFT })).agent_note, CHECK_FAILED);
  await track(c, { action: 'check', program_id: id, fields: DRAFT });
  assert.equal((await track(c, { program_id: id, status: 'applied', proof: PROOF, final: { pitch: `${DRAFT.pitch} Edited.` } })).agent_note, NOT_CHECKED_TEXT);
  const sent = await track(c, { program_id: id, status: 'applied', proof: PROOF, final: DRAFT });
  assert.equal(sent.refused, undefined, sent.agent_note);
  assert.equal((await rows(owner, id))[0].status, 'applied');
});

test('a skipped program keeps its state; the check stores the draft on its row', async () => {
  const c = await ctx();
  const owner = `i:${c.installationId}`;
  const id = `ds-${Math.random().toString(36).slice(2, 8)}`;
  await upsertProgram(SOONAMI(id), 'file', NOW);
  await track(c, { program_id: id, status: 'skipped' });
  const r = await track(c, { action: 'check', program_id: id, fields: DRAFT });
  assert.match(r.agent_note, /Stored on the application\./);
  assert.equal((await rows(owner, id))[0].status, 'skipped');
});

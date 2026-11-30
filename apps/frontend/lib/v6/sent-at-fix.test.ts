/**
 * v3.8 G-B I F: a builder's sent_at correction on an application already tracked as sent. G-B rerun (Nov 30): Filecoin
 * and Arbitrum Mentorship (applied) answered "Already sent on Nov 30", Solana Foundation Grants (rejected) "Already
 * tracked", and every sent_at stayed the first run's import time. Seeded as production has them: rows written by the
 * first run's track calls, sent_at the import time.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { track } from '../v5/track';
import { programFixture } from '../v5/fixtures/program';
import { upsertProgram } from '../v5/programs';

after(() => sql().end());
let flags: string | undefined;
beforeEach(() => {
  flags = process.env.EARNKIT_FLAGS;
  process.env.EARNKIT_FLAGS = 'track_v2,private_rows';
});
afterEach(() => {
  if (flags === undefined) delete process.env.EARNKIT_FLAGS;
  else process.env.EARNKIT_FLAGS = flags;
});

const IMPORT = new Date('2026-11-30T00:56:00Z');
const NOW = new Date('2026-11-30T05:30:00Z');
const PROOF = { url: 'https://github.com/filecoin-project/devgrants/issues/2245' };
async function ctx(now = NOW) {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'saf-' + Math.random()}) RETURNING id`;
  return { installationId: r.id as number, builderId: null, now };
}
async function program(title: string) {
  const id = `gbi-f-${Math.random().toString(36).slice(2, 9)}`;
  await upsertProgram(programFixture({ id, title, starts_at: '2026-10-01T00:00:00Z' }), 'file', NOW);
  return id;
}
const rowOf = async (owner: string, id: string) =>
  (await sql()<{ status: string; sent_at: Date | null; n: number }[]>`
    SELECT status, sent_at, (SELECT count(*)::int FROM applications b WHERE b.owner = a.owner AND b.program_id = a.program_id) AS n
    FROM applications a WHERE owner = ${owner} AND program_id = ${id}`)[0];
const historyOf = async (owner: string, id: string) =>
  (await sql()<{ status: string; note: string | null }[]>`SELECT status, note FROM application_history WHERE owner = ${owner} AND program_id = ${id} ORDER BY id`);

test('Filecoin, as the first run left it (applied at the import time): applied with sent_at corrects the date, no new row', async () => {
  const first = await ctx(IMPORT);
  const id = await program('Filecoin Open Grants');
  assert.equal((await track(first, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF })).refused, undefined);
  const owner = `i:${first.installationId}`;
  assert.equal((await rowOf(owner, id)).sent_at?.toISOString(), IMPORT.toISOString());
  const c = { ...first, now: NOW };
  const r = await track(c, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF, sent_at: '2026-11-04' });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.equal(r.show_to_builder, 'Corrected: you sent Filecoin Open Grants on Nov 4.');
  const row = await rowOf(owner, id);
  assert.deepEqual([row.status, row.sent_at?.toISOString(), row.n], ['applied', '2026-11-04T12:00:00.000Z', 1]);
  const h = await historyOf(owner, id);
  assert.deepEqual(h.map((x) => x.status), ['applied', 'sent_at']);
  assert.equal(h[1].note, `Send date corrected from ${IMPORT.toISOString()} to 2026-11-04T12:00:00.000Z.`);
  // The same date again: nothing written, said plainly.
  const again = await track(c, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF, sent_at: '2026-11-04' });
  assert.equal(again.show_to_builder, 'Already recorded: you sent Filecoin Open Grants on Nov 4.');
  assert.equal((await historyOf(owner, id)).length, 2);
});

test('Solana, rejected at the import time: rejected with sent_at corrects the send date instead of "Already tracked"', async () => {
  const first = await ctx(IMPORT);
  const id = await program('Solana Foundation Grants');
  await track(first, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF });
  assert.equal((await track(first, { program_id: id, status: 'rejected', submitted_by: 'builder' })).refused, undefined);
  const c = { ...first, now: NOW };
  const r = await track(c, { program_id: id, status: 'rejected', submitted_by: 'builder', sent_at: '2026-11-05' });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.equal(r.show_to_builder, 'Corrected: you sent Solana Foundation Grants on Nov 5.');
  const row = await rowOf(`i:${first.installationId}`, id);
  assert.deepEqual([row.status, row.sent_at?.toISOString(), row.n], ['rejected', '2026-11-05T12:00:00.000Z', 1]);
});

test('a result recorded with sent_at on a waiting send writes the result and corrects the date', async () => {
  const first = await ctx(IMPORT);
  const id = await program('Arbitrum Mentorship Cohort 2');
  await track(first, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF });
  const r = await track({ ...first, now: NOW }, { program_id: id, status: 'rejected', submitted_by: 'builder', sent_at: '2026-11-03' });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.match(r.agent_note, /sent_at on .* moved from/);
  const row = await rowOf(`i:${first.installationId}`, id);
  assert.deepEqual([row.status, row.sent_at?.toISOString()], ['rejected', '2026-11-03T12:00:00.000Z']);
});

test('bounds and who: a date before the program opened, or an agent\'s call, changes nothing', async () => {
  const first = await ctx(IMPORT);
  const id = await program('Bounds Grant');
  await track(first, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF });
  const c = { ...first, now: NOW };
  assert.match((await track(c, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF, sent_at: '2026-01-02' })).agent_note, /more than 60 days before the program opened/);
  assert.match((await track(c, { program_id: id, status: 'applied', proof: PROOF, sent_at: '2026-11-04' })).agent_note, /submitted_by builder only/);
  assert.equal((await rowOf(`i:${first.installationId}`, id)).sent_at?.toISOString(), IMPORT.toISOString());
});

test('a private row already rejected takes the corrected date too (AssemblyAI)', async () => {
  const c = await ctx();
  const name = `AssemblyAI ${Math.random().toString(36).slice(2, 7)}`;
  const sent = await track(c, { program_id: name, program_url: 'https://www.assemblyai.com/startups', status: 'rejected', submitted_by: 'builder', proof: { confirmation: 'Application received' }, sent_at: '2026-11-15' });
  assert.equal(sent.refused, undefined, sent.agent_note);
  const r = await track(c, { program_id: sent.program_id!, status: 'rejected', submitted_by: 'builder', sent_at: '2026-11-16' });
  assert.equal(r.show_to_builder, `Corrected: you sent ${name} on Nov 16.`);
  assert.equal((await rowOf(`i:${c.installationId}`, sent.program_id!)).sent_at?.toISOString(), '2026-11-16T12:00:00.000Z');
});

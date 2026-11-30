/**
 * v3.8 G-B F: ledger rows the catalog lacks become private rows in one track call, and a builder's rejection of a send
 * never tracked here is one call. G-B: Algolia, Daytona, Exa, MongoDB, Arc Microgrants, Tameion and the rest were
 * "I do not know a program called ..." (each needed add_private then track), and Solana's rejected with proof was
 * refused twice ("proof goes with applied only", then "You haven't applied to that one here.").
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { sql } from '../v5/db';
import { programFixture } from '../v5/fixtures/program';
import { upsertProgram } from '../v5/programs';
import { track } from '../v5/track';
import { upsertBuilder } from './builders';
import { main } from './track-import';

after(() => sql().end());
const NOW = new Date('2026-11-30T01:00:00Z');
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = { EARNKIT_FLAGS: process.env.EARNKIT_FLAGS, EARNKIT_OWNER_LOGINS: process.env.EARNKIT_OWNER_LOGINS };
  process.env.EARNKIT_FLAGS = 'track_v2,private_rows';
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
  else process.env[k] = v;
});

async function ctx() {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'ip-' + Math.random()}) RETURNING id`;
  return { installationId: r.id as number, builderId: null, now: NOW };
}
const rowsOf = async (owner: string, id: string) =>
  (await sql()`SELECT status, sent_at, proof, submitted_by FROM applications WHERE owner = ${owner} AND program_id = ${id}`).map((r) => ({ ...r }));

test('G-B repro: a program the catalog lacks, with its https page, is saved as a private row and tracked in one call', async () => {
  const c = await ctx();
  const r = await track(c, {
    program_id: 'MongoDB for Startups', status: 'applied', submitted_by: 'builder', program_url: 'https://www.mongodb.com/solutions/startups',
    proof: { confirmation: 'Jenil AI ledger mongodb-for-startups, submitted 2026-11-03' }, sent_at: '2026-11-03',
  });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.equal(r.program_id, 'private-mongodb-for-startups');
  assert.match(r.agent_note, /^Saved private-mongodb-for-startups as a private program\./);
  const [row] = await rowsOf(`i:${c.installationId}`, 'private-mongodb-for-startups');
  assert.equal(row.status, 'applied');
  assert.equal((row.sent_at as Date).toISOString(), '2026-11-03T12:00:00.000Z');
  // The same name again finds the row, never a second one.
  const again = await track(c, { program_id: 'MongoDB for Startups', status: 'skipped', program_url: 'https://www.mongodb.com/solutions/startups' });
  assert.equal(again.refused, undefined, again.agent_note);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM private_programs WHERE owner = ${`i:${c.installationId}`}`)[0].n, 1);
});

test('with no link, nothing is saved and the agent hears what a private row needs', async () => {
  const c = await ctx();
  const r = await track(c, { program_id: 'Algolia Startup Program', status: 'applied', submitted_by: 'builder', proof: { confirmation: 'ledger' } });
  assert.equal(r.refused, true);
  assert.match(r.agent_note, /pass program_url \(its https page\)/);
  assert.equal((await sql()`SELECT count(*)::int AS n FROM private_programs WHERE owner = ${`i:${c.installationId}`}`)[0].n, 0);
  const bad = await track(c, { program_id: 'Algolia Startup Program', status: 'applied', submitted_by: 'builder', proof: { confirmation: 'ledger' }, program_url: 'http://algolia.com' });
  assert.match(bad.agent_note, /program_url: url: an https link/);
});

test('G-B repro: a builder-recorded rejection of a send never tracked here is one call: applied with its date, then rejected', async () => {
  const c = await ctx();
  await upsertProgram(programFixture({ id: 'gbf-solana', title: 'Solana Foundation Grants', starts_at: '2026-09-01T00:00:00Z' }), 'file', NOW);
  const r = await track(c, { program_id: 'gbf-solana', status: 'rejected', submitted_by: 'builder', proof: { confirmation: 'Submitted Nov 5' }, sent_at: '2026-11-05', note: 'Rejected Nov 14' });
  assert.equal(r.refused, undefined, r.agent_note);
  const [row] = await rowsOf(`i:${c.installationId}`, 'gbf-solana');
  assert.deepEqual({ status: row.status, sent_at: (row.sent_at as Date).toISOString(), proof: row.proof }, { status: 'rejected', sent_at: '2026-11-05T12:00:00.000Z', proof: { confirmation: 'Submitted Nov 5' } });
  const hist = await sql()`SELECT status FROM application_history WHERE owner = ${`i:${c.installationId}`} AND program_id = 'gbf-solana' ORDER BY at, status`;
  assert.deepEqual(hist.map((h) => h.status).sort(), ['applied', 'rejected']);
  // An agent's rejection with proof is still refused: only the builder's own record carries a send.
  const agent = await track(c, { program_id: 'gbf-solana', status: 'rejected', proof: { confirmation: 'x' } });
  assert.match(agent.agent_note, /proof goes with applied only/);
});

test('the same for a private row: rejected with proof by the builder records the send first', async () => {
  const c = await ctx();
  const r = await track(c, { program_id: 'Tameion Agents Hackathon', status: 'rejected', submitted_by: 'builder', program_url: 'https://tameion.thecanteenapp.com/', proof: { confirmation: 'Google Form receipt Oct 17' }, sent_at: '2026-10-17' });
  assert.equal(r.refused, undefined, r.agent_note);
  const [row] = await rowsOf(`i:${c.installationId}`, 'private-tameion-agents-hackathon');
  assert.equal(row.status, 'rejected');
  assert.equal((row.sent_at as Date).toISOString(), '2026-10-17T12:00:00.000Z');
});

test("the import script runs in its owner's flag context: an owner account gets private rows with EARNKIT_FLAGS unset", async () => {
  process.env.EARNKIT_FLAGS = '';
  process.env.EARNKIT_OWNER_LOGINS = 'gbf-owner';
  const b = await upsertBuilder({ github_id: 6_060_606, login: 'gbf-owner', name: null, avatar_url: null }, NOW);
  await sql()`INSERT INTO installations (token_hash, builder_id) VALUES (${'ipb-' + Math.random()}, ${b.id})`;
  const r = await main(['--file', join(__dirname, 'fixtures', 'jenil-ai-export.json'), '--owner', `b:${b.id}`], () => {}, NOW);
  assert.ok((r.summary.private_rows ?? 0) > 0, JSON.stringify(r.summary));
  // A grant with no https page stays unresolved, naming what a private row needs.
  const noLink = r.lines.find((l) => l.action === 'unresolved');
  if (noLink) assert.match(noLink.why ?? '', /needs its https page|--map names no catalog program/);
});

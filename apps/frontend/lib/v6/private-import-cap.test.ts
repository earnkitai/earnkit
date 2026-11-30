/**
 * v3.8 G-B I C: the daily cap on new private programs (`LIMITS.privateRows`, 20) stopped a builder's import of their own
 * history midway (G-B rerun: "That's today's limit for private programs" after Bright Data; BytePlus, Civo, Composio
 * and 30 more not imported). A builder-recorded past send (submitted_by builder with proof or sent_at) takes its own
 * bucket (`LIMITS.privateImport`, 200 a day), so an import never spends the 20, and is still capped.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { track } from '../v5/track';
import { LIMITS, hit } from '../v5/rate-limit';
import { PRIVATE_LIMIT, privatePrograms } from './private-programs';

after(() => sql().end());
beforeEach(() => {
  process.env.EARNKIT_FLAGS = 'private_rows,track_v2';
});
afterEach(() => {
  delete process.env.EARNKIT_FLAGS;
});

const NOW = new Date('2026-11-30T05:35:00Z');
async function ctx() {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'pic-' + Math.random()}) RETURNING id`;
  return { installationId: r.id as number, builderId: null, now: NOW };
}
let n = 0;
const name = (what: string) => `${what} for Startups ${++n} ${Math.random().toString(36).slice(2, 7)}`;
const url = 'https://example.org/startups';
/** A found row of a program the catalog lacks: no send, so it counts against the 20. */
const found = (t: string) => ({ program_id: t, program_url: url, status: 'found' });
/** The builder's own past send, as the ledger import records it. */
const sent = (t: string) => ({ program_id: t, program_url: url, status: 'applied', submitted_by: 'builder', sent_at: '2026-11-17', proof: { confirmation: 'Application received Nov 17' } });

test('G-B repro: with the 20 spent on found rows, the builder\'s past sends (applied, rejected) still import', async () => {
  const c = await ctx();
  for (let i = 0; i < LIMITS.privateRows.limit; i++) assert.equal((await track(c, found(name('Found')))).refused, undefined);
  const over = await track(c, found(name('Found')));
  assert.equal(over.show_to_builder, PRIVATE_LIMIT);
  const byte = await track(c, sent(name('BytePlus')));
  assert.equal(byte.refused, undefined, byte.agent_note);
  const fly = await track(c, { ...sent(name('Fly.io')), status: 'rejected' });
  assert.equal(fly.refused, undefined, fly.agent_note);
  assert.equal((await privatePrograms(`i:${c.installationId}`)).length, LIMITS.privateRows.limit + 2);
});

test('an agent\'s or a proofless call is no import: it counts against the 20', async () => {
  const c = await ctx();
  for (let i = 0; i < LIMITS.privateRows.limit; i++) await track(c, found(name('Found')));
  const { sent_at, proof, ...bare } = sent(name('Bare'));
  void sent_at;
  void proof;
  assert.equal((await track(c, { ...bare, status: 'skipped' })).show_to_builder, PRIVATE_LIMIT);
  // An agent's call with sent_at is refused before any row is made (sent_at goes with submitted_by builder only).
  assert.equal((await track(c, { ...sent(name('Agent')), submitted_by: 'agent' })).refused, true);
  assert.equal((await privatePrograms(`i:${c.installationId}`)).length, LIMITS.privateRows.limit);
});

test('the import bucket has its own ceiling (200 a day)', async () => {
  const c = await ctx();
  const owner = `i:${c.installationId}`;
  for (let i = 0; i < LIMITS.privateImport.limit; i++) await hit(`privateImport:${owner}`, LIMITS.privateImport.limit, LIMITS.privateImport.windowSeconds, NOW);
  assert.equal((await track(c, sent(name('Past ceiling')))).show_to_builder, PRIVATE_LIMIT);
  // The 20 are untouched by the import.
  assert.equal((await track(c, found(name('Found')))).refused, undefined);
});

/**
 * v3.8 G-B D (`track_v2`): a builder's past send keeps its real date (`sent_at`), and a hold on a deadline with no time
 * zone gets its own reason from EarnKit. G-B: every imported send read 30 Nov 2026 (the import time), and Stellar SCF
 * #46 (a date-only deadline) had to be held as needs_yes.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { programFixture } from '../v5/fixtures/program';
import { upsertProgram } from '../v5/programs';
import { applicationsLine, applicationsOf } from '../v5/ledger';
import { HELD_NO_ZONE, track } from '../v5/track';
import { deadlineZoneUnknown, listTracked, sentAtOf, sentAtProblem } from './track-states';

after(() => sql().end());
const NOW = new Date('2026-11-30T01:00:00Z');
let flags: string | undefined;
beforeEach(() => {
  flags = process.env.EARNKIT_FLAGS;
  process.env.EARNKIT_FLAGS = 'track_v2,private_rows';
});
afterEach(() => {
  if (flags === undefined) delete process.env.EARNKIT_FLAGS;
  else process.env.EARNKIT_FLAGS = flags;
});

async function ctx() {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'sa-' + Math.random()}) RETURNING id`;
  return { installationId: r.id as number, builderId: null, now: NOW };
}
let k = 0;
async function program(over: Record<string, unknown> = {}) {
  const id = `sa-${++k}-${Math.random().toString(36).slice(2, 7)}`;
  await upsertProgram(programFixture({ id, title: `Past Grant ${k}`, starts_at: '2026-10-01T00:00:00Z', ends_at: '2026-12-20T18:29:00Z', tz: 'Asia/Kolkata', ...over }), 'file', NOW);
  return id;
}
const rowOf = async (owner: string, id: string) => (await sql()`SELECT sent_at, held_reason, status FROM applications WHERE owner = ${owner} AND program_id = ${id}`)[0];
const PROOF = { confirmation: 'Project submitted! Submitted Nov 12.' };

test('G-B repro: a builder-recorded past send keeps the date it went out, stored and shown', async () => {
  const c = await ctx();
  const id = await program();
  const r = await track(c, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF, sent_at: '2026-11-12' });
  assert.equal(r.refused, undefined, r.agent_note);
  const row = await rowOf(`i:${c.installationId}`, id);
  assert.equal((row.sent_at as Date).toISOString(), '2026-11-12T12:00:00.000Z');
  const page = await listTracked(`i:${c.installationId}`, null, {}, NOW);
  assert.ok(!('error' in page));
  assert.equal(page.items.find((x) => x.program_id === id)?.sent_at, '2026-11-12T12:00:00.000Z');
  // The applications line find shows the builder says when it went out.
  assert.match(applicationsLine(await applicationsOf(`i:${c.installationId}`), NOW) ?? '', /sent Nov 12/);
  // A date and time with its offset is kept as given.
  const id2 = await program();
  await track(c, { program_id: id2, status: 'applied', submitted_by: 'builder', proof: PROOF, sent_at: '2026-11-04T22:15:00+05:30' });
  assert.equal(((await rowOf(`i:${c.installationId}`, id2)).sent_at as Date).toISOString(), '2026-11-04T16:45:00.000Z');
});

test('sent_at: never in the future, never long before the program opened, never on an agent send or another status', async () => {
  const c = await ctx();
  const id = await program();
  const future = await track(c, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF, sent_at: '2026-12-02' });
  assert.match(future.agent_note, /sent_at is in the future/);
  const early = await track(c, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF, sent_at: '2026-01-02' });
  assert.match(early.agent_note, /more than 60 days before the program opened \(2026-10-01\)/);
  const agent = await track(c, { program_id: id, status: 'applied', proof: PROOF, sent_at: '2026-11-12' });
  assert.match(agent.agent_note, /sent_at goes with submitted_by builder only/);
  const skip = await track(c, { program_id: id, status: 'skipped', sent_at: '2026-11-12' });
  assert.match(skip.agent_note, /sent_at goes with applied, rejected or won only/);
  const bad = await track(c, { program_id: id, status: 'applied', submitted_by: 'builder', proof: PROOF, sent_at: 'Nov 12' });
  assert.match(bad.agent_note, /sent_at: an ISO date/);
  assert.equal(await rowOf(`i:${c.installationId}`, id), undefined);
  // An agent's send keeps now.
  await track(c, { program_id: id, status: 'applied', submitted_by: 'agent', proof: PROOF });
  assert.equal(((await rowOf(`i:${c.installationId}`, id)).sent_at as Date).toISOString(), NOW.toISOString());
});

test('G-B repro: a private row with a date-only deadline is held as deadline_timezone_unknown by EarnKit itself', async () => {
  const c = await ctx();
  const saved = await track(c, { action: 'add_private', private: { title: 'Stellar SCF #46 Build Award', url: 'https://communityfund.stellar.org/', ends_on: '2026-12-05' } } as never);
  const pid = (saved as { program_id?: string }).program_id!;
  const r = await track(c, { program_id: pid, status: 'held' });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.equal(r.show_to_builder, HELD_NO_ZONE('Stellar SCF #46 Build Award'));
  assert.equal((await rowOf(`i:${c.installationId}`, pid)).held_reason, 'deadline_timezone_unknown');
  // The code can be sent too.
  const id = await program();
  assert.equal((await track(c, { program_id: id, status: 'held', held_reason: 'deadline_timezone_unknown' })).refused, undefined);
});

test('a catalog deadline with no zone takes the reason; one with its zone still needs one', async () => {
  const c = await ctx();
  const none = await program({ tz: undefined, summary: 'Up to $5,000 · closes Dec 20' });
  assert.equal((await track(c, { program_id: none, status: 'held' })).refused, undefined);
  assert.equal((await rowOf(`i:${c.installationId}`, none)).held_reason, 'deadline_timezone_unknown');
  const zoned = await program();
  assert.equal((await track(c, { program_id: zoned, status: 'held' })).refused, true);
  const suffixed = await program({ tz: undefined, summary: 'Up to $5,000 · closes Dec 20, 11:59 PM PT' });
  assert.equal((await track(c, { program_id: suffixed, status: 'held' })).refused, true);
});

test('pure parts', () => {
  assert.equal(sentAtOf('2026-02-30'), null);
  assert.equal(sentAtOf('2026-11-12T10:00:00'), null);
  assert.equal(sentAtProblem(new Date('2023-01-01'), NOW, null), 'sent_at is more than 3 years ago');
  assert.equal(sentAtProblem(new Date('2026-09-01'), NOW, '2026-10-01T00:00:00Z'), null);
  assert.equal(deadlineZoneUnknown(null), false);
  assert.equal(deadlineZoneUnknown({ ends_at: null, summary: 'rolling' }), false);
  assert.equal(deadlineZoneUnknown({ ends_at: '2026-12-01T00:00:00Z' }), false);
});

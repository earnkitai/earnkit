/**
 * v3.8 G-B I E: a hold with no reason on a private row with no time zone takes deadline_timezone_unknown itself. G-B
 * rerun (Nov 30): Stellar SCF #46's private row (deadline "2026-11-09", date only, kept as the builder's words) was
 * refused "held needs held_reason: one of wallet, ...", so the agent had picked needs_yes itself in the first run.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { track } from '../v5/track';
import { deadlineZoneUnknown, reasonNeeded, zoneUnstated } from './track-states';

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

const NOW = new Date('2026-11-30T05:30:00Z');
async function ctx() {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'hz-' + Math.random()}) RETURNING id`;
  return { installationId: r.id as number, builderId: null, now: NOW };
}
const held = async (owner: string, id: string) =>
  (await sql()<{ held_reason: string | null }[]>`SELECT held_reason FROM applications WHERE owner = ${owner} AND program_id = ${id} AND held_at IS NOT NULL`)[0]?.held_reason;
const addPrivate = async (c: Awaited<ReturnType<typeof ctx>>, extra: Record<string, unknown>) =>
  (await track(c, { action: 'add_private', private: { title: `Stellar SCF 46 Build Award ${Math.random().toString(36).slice(2, 7)}`, url: 'https://communityfund.stellar.org/dashboard', ...extra } })).program_id!;

test('Stellar, as the first run saved it (no deadline field, the date in the note): held with no reason sets deadline_timezone_unknown', async () => {
  const c = await ctx();
  const id = await addPrivate(c, { note: 'Deadline 2026-11-09, no time zone given.' });
  const r = await track(c, { program_id: id, status: 'held' });
  assert.equal(r.refused, undefined, r.agent_note);
  assert.match(r.show_to_builder, /its deadline has no time zone/);
  assert.equal(await held(`i:${c.installationId}`, id), 'deadline_timezone_unknown');
});

test('a date-only private deadline (ends_on) does the same; an explicit deadline_timezone_unknown is accepted', async () => {
  const c = await ctx();
  const dateOnly = await addPrivate(c, { ends_on: '2026-12-09' });
  assert.equal((await track(c, { program_id: dateOnly, status: 'held' })).refused, undefined);
  assert.equal(await held(`i:${c.installationId}`, dateOnly), 'deadline_timezone_unknown');
  const zoned = await addPrivate(c, { ends_at: '2026-12-09T23:59:00+05:30' });
  const explicit = await track(c, { program_id: zoned, status: 'held', held_reason: 'deadline_timezone_unknown' });
  assert.equal(explicit.refused, undefined, explicit.agent_note);
  assert.equal(await held(`i:${c.installationId}`, zoned), 'deadline_timezone_unknown');
});

test('a private deadline with its offset or tz still needs a reason; a refusal names deadline_timezone_unknown first only when no zone is known', async () => {
  const c = await ctx();
  const zoned = await addPrivate(c, { ends_at: '2026-12-09T23:59:00+05:30' });
  const r = await track(c, { program_id: zoned, status: 'held' });
  assert.equal(r.refused, true);
  assert.match(r.agent_note, /one of wallet, kyc/);
  // A program not known here (a result on an id that left the catalog) has no zone: the refusal leads with the zone reason.
  assert.equal(reasonNeeded(true).startsWith('Nothing was recorded. held needs held_reason: one of deadline_timezone_unknown (its deadline has no time zone), wallet'), true);
  assert.equal(zoneUnstated(null), true);
  assert.equal(zoneUnstated({ tz: 'Asia/Kolkata' }), false);
  assert.equal(zoneUnstated({ ends_at: '2026-12-09T18:29:00Z' }, { private: true }), false);
  assert.equal(zoneUnstated({ ends_at: '2026-12-09T18:29:00Z', summary: 'Up to $5,000 · closes Dec 9, 11:59 PM PT' }), false);
  assert.equal(deadlineZoneUnknown({}, { private: true }), true);
  assert.equal(deadlineZoneUnknown({ ends_on: '2026-12-09' }, { private: true }), true);
  assert.equal(deadlineZoneUnknown({ ends_at: '2026-12-09T23:59:00+05:30' }, { private: true }), false);
});

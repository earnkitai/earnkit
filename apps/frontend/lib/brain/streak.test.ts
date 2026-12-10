/**
 * Brain v2.0 task 10: the carry-over, the build hold and the streak. Each reads only rows the brain wrote: the day
 * rows and the drafts. Every call is the real `day` against the test database.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { HOLD_LINE, day, type DayReply } from './day';
import { SAMPLE_NOW, SAMPLE_OFFER, seedDay, seedEvent, seedMoney, seedProject, seedResult, seedSend, type Seeded, seedApproved } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

const DAY_MS = 86_400_000;
const at = (days: number): Date => new Date(SAMPLE_NOW.getTime() + days * DAY_MS);
const call = async (p: Seeded, now: Date = SAMPLE_NOW): Promise<DayReply> => (await day({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, usage_pct: 10 })) as DayReply;
const order = (r: DayReply, id: string) => (r.orders ?? []).find((o) => o.id === id);
const SELL = [{ id: 'sell-first', lane: 'sell', role: 'growth', max: 15 }];
/** A build-stage project that is ready to sell, with its build plan done. */
async function ready(): Promise<Seeded> {
  const p = await seedProject('build', SAMPLE_OFFER);
  await seedEvent(p, 'legal_review_logged', {}, { at: at(-13) });
  await seedMoney(p, 'verified_test', 4900, { at: at(-14) });
  await seedResult(p, 'build-cto-plan', { at: at(-10) });
  return p;
}
const drafts = (p: Seeded) => sql()<{ key: string; state: string; payload: Record<string, unknown> }[]>`SELECT idempotency_key AS key, state, payload FROM brain_events WHERE project_id = ${p.id} AND type = 'send' ORDER BY id`;

test('an unsent batch is carried once, opens the brief, lowers max and holds the build; the day after it is dropped and its keys stay', { skip }, async () => {
  const p = await ready();
  // Brain v2.1: 20 approved people wait; the first-message order lists as many as the batch has room for.
  await seedApproved(p, 20);
  const listed = (d: DayReply) => (order(d, 'sell-first')!.facts!.people as { x_dm: string[] }).x_dm.length;
  await seedDay(p, '2026-12-15', { drafts: 3, orders: SELL });
  await seedSend(p, 'ann', 1, { state: 'intended', day: '2026-12-15' });
  await seedSend(p, 'bo', 1, { state: 'intended', day: '2026-12-15' });
  await seedSend(p, 'cy', 1, { state: 'intended', day: '2026-12-15', kind: 'reply' });
  const r = await call(p);
  assert.deepEqual(Object.keys(r.brief!).slice(0, 3), ['money', 'yesterday', 'carried']);
  assert.deepEqual([r.brief!.carried, r.brief!.dropped, r.brief!.streak, r.brief!.yesterday], [{ messages: 3, from: '2026-12-15' }, undefined, 0, { batch: 'unsent', sent: 0, skipped: 0 }]);
  assert.deepEqual([listed(r), order(r, 'sell-replies')!.facts!.max], [13, 9]);
  assert.deepEqual([(r.orders ?? []).filter((o) => o.lane === 'build'), r.held], [[], [{ lane: 'build', why: HOLD_LINE }]]);
  assert.ok(r.brief!.needs_yes!.includes('batch'));
  const [row] = await sql()`SELECT drafts, carried_from::text AS carried_from FROM brain_days WHERE project_id = ${p.id} AND day = '2026-12-16'`;
  assert.deepEqual([row.drafts, row.carried_from], [3, '2026-12-15']);
  // The same day again says the same.
  assert.deepEqual((await call(p)).brief!.carried, { messages: 3, from: '2026-12-15' });

  // The day after, still no tap: the carried batch is dropped. Its keys stay recorded as failed.
  const before = await drafts(p);
  const next = await call(p, at(1));
  assert.deepEqual([next.brief!.carried, next.brief!.dropped], [undefined, { messages: 3, from: '2026-12-15' }]);
  const after_ = await drafts(p);
  assert.deepEqual(after_.map((d) => [d.key, d.state, d.payload.dropped_on]), before.map((d) => [d.key, 'failed', '2026-12-17']));
  assert.equal(listed(next), 15);
  // Nothing is owed for a batch that no longer exists: the hold ends the day its drafts are dropped.
  assert.deepEqual([next.held, (next.orders ?? []).some((o) => o.lane === 'build')], [undefined, true]);
  assert.deepEqual((await call(p, at(1))).brief!.dropped, { messages: 3, from: '2026-12-15' });
});

test('the hold ends the day after a tap: Build orders come back', { skip }, async () => {
  const p = await ready();
  await seedDay(p, '2026-12-14', { drafts: 2, orders: SELL });
  await seedDay(p, '2026-12-15', { drafts: 2, sent: true, orders: SELL });
  const r = await call(p);
  assert.equal(r.held, undefined);
  assert.ok(order(r, 'build-ship'));
  assert.equal(r.brief!.streak, 1);
});

test('the streak over sent, unsent, empty and unserved days; a late send counts for the day it was sent on', { skip }, async () => {
  const a = await ready();
  await seedDay(a, '2026-12-10', { drafts: 5, sent: true });
  await seedDay(a, '2026-12-11');
  // 2026-12-12 has no call.
  await seedDay(a, '2026-12-13', { drafts: 5, sent: true });
  await seedDay(a, '2026-12-15', { drafts: 5, sent: true });
  assert.equal((await call(a)).brief!.streak, 3);

  const b = await ready();
  await seedDay(b, '2026-12-13', { drafts: 5, sent: true });
  await seedDay(b, '2026-12-14', { drafts: 5 });
  // The batch of the 14th was carried into the 15th and sent then: it counts for the 15th only.
  await seedDay(b, '2026-12-15', { drafts: 5, sent: true });
  assert.equal((await call(b)).brief!.streak, 1);

  // No batch was ever prepared: no streak line. An unsent batch as the last one: 0.
  const c = await ready();
  assert.equal((await call(c)).brief!.streak, undefined);
  const d = await ready();
  await seedDay(d, '2026-12-14', { drafts: 5, sent: true });
  await seedDay(d, '2026-12-15', { drafts: 5 });
  assert.equal((await call(d)).brief!.streak, 0);
});

/**
 * Brain v2.0 task 16: a project as Brain v1.1 left it is served correctly by v2 with no hand edit. The carry-over is
 * two statements that are safe to run twice, and a dry run that only reads.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { day, type DayReply } from './day';
import { CARRY_DRY_RUN, CARRY_STATEMENTS, V1_STAGES, seedV1, type V1Stage, PEOPLE_COPY } from './fixtures/v1-project';
import { report, type ReportReply } from './report';
import { SAMPLE_NOW, confirmed, kitLinks, type Seeded, coreOrders } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

const serve = async (p: Seeded, now: Date = SAMPLE_NOW): Promise<DayReply> => (await day({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, usage_pct: 10 })) as DayReply;
const ids = (r: DayReply): string[] => coreOrders(r.orders).map((o) => o.id);
const open = async (p: Seeded): Promise<number> => (await sql()`SELECT count(*)::int AS c FROM brain_runs WHERE project_id = ${p.id} AND status IN ('due', 'running', 'overdue')`)[0].c as number;
/** What the dry run says, for the seeded projects only. */
const dryRun = async (mine: readonly Seeded[]) => {
  const rows = await sql().unsafe<{ what: string; rows: number; which: string }[]>(CARRY_DRY_RUN);
  return rows.map((r) => r.which.split(', ').filter((w) => mine.some((p) => w.startsWith(p.slug))).length);
};

test('the carry-over: the dry run only reads, the statements change the v1 rows once, and a second run changes nothing', { skip }, async () => {
  const seeded = Object.fromEntries(await Promise.all(V1_STAGES.map(async (s) => [s, await seedV1(s, SAMPLE_NOW)]))) as Record<V1Stage, Seeded>;
  const all = Object.values(seeded);
  const snapshot = async () => JSON.stringify(await sql()`
    SELECT (SELECT json_agg(p ORDER BY p.id) FROM brain_projects p WHERE p.id IN ${sql()(all.map((p) => p.id))}) AS projects,
           (SELECT json_agg(r ORDER BY r.id) FROM brain_runs r WHERE r.project_id IN ${sql()(all.map((p) => p.id))}) AS runs,
           (SELECT json_agg(e ORDER BY e.id) FROM brain_events e WHERE e.project_id IN ${sql()(all.map((p) => p.id))}) AS events`);
  const before = await snapshot();
  // The dry run names one discover project and 13 open runs (1 in discover, 2 in each of the 6 other stages), and writes nothing.
  assert.deepEqual(await dryRun(all), [1, 13]);
  assert.match(CARRY_DRY_RUN, /^\s*SELECT/);
  assert.equal(/\b(UPDATE|INSERT|DELETE|ALTER|DROP|TRUNCATE|CREATE)\b/i.test(CARRY_DRY_RUN), false);
  assert.equal(await snapshot(), before);
  assert.equal(await open(seeded.build), 2);

  for (const statement of CARRY_STATEMENTS) await sql().unsafe(statement);
  const after1 = await snapshot();
  assert.notEqual(after1, before);
  assert.deepEqual(await dryRun(all), [0, 0]);
  // A second run changes nothing.
  for (const statement of CARRY_STATEMENTS) assert.equal((await sql().unsafe(`${statement} RETURNING id`)).filter((r) => all.some((p) => String(p.id) === String(r.project_id ?? r.id))).length, 0);
  assert.equal(await snapshot(), after1);
  // Only the stage of the discover project and the open runs changed: done runs, events and money are as they were.
  const done = async () => JSON.stringify(await sql()`SELECT id, status, outcome FROM brain_runs WHERE project_id IN ${sql()(all.map((p) => p.id))} AND status = 'done' ORDER BY id`);
  assert.equal(JSON.parse(before)[0].events.length, JSON.parse(after1)[0].events.length);
  assert.ok((await done()).length > 2);
  for (const p of all) assert.equal(await open(p), 0, p.slug);
  assert.equal((await sql()`SELECT stage FROM brain_projects WHERE id = ${seeded.discover.id}`)[0].stage, 'intake');

  // Brain v2.1: the sent first messages of v1 become people of the list, once. The go marks are not copied.
  assert.match(PEOPLE_COPY, /^INSERT INTO brain_people[\s\S]*ON CONFLICT \(project_id, person\) DO NOTHING;\s*$/);
  const listed = async () => JSON.stringify(await sql()`SELECT project_id, person, status, skipped_at FROM brain_people WHERE project_id IN ${sql()(all.map((p) => p.id))} ORDER BY project_id, person`);
  await sql().unsafe(PEOPLE_COPY);
  const copied = await listed();
  assert.deepEqual((await sql()`SELECT person, status FROM brain_people WHERE project_id = ${seeded.build.id} ORDER BY person`).map((r) => [r.person, r.status]), [['ana', 'sent'], ['ben', 'sent'], ['cal', 'sent']]);
  await sql().unsafe(PEOPLE_COPY);
  assert.equal(await listed(), copied);

  // The first v2 day of each: the orders of its stage, from the facts v1 left.
  const first = Object.fromEntries(await Promise.all(V1_STAGES.map(async (s) => [s, await serve(seeded[s])]))) as Record<V1Stage, DayReply>;
  assert.deepEqual(ids(first.discover), ['intake-ideas']);
  // Brain v2.3: a project carried over has no record. Past discover its one order is the record, whatever its stage.
  for (const s of V1_STAGES.filter((x) => x !== 'discover' && x !== 'killed')) assert.deepEqual(ids(first[s]), ['record'], s);
  // With the record confirmed, the next date has the orders of each stage, from the facts v1 left.
  for (const s of V1_STAGES) await sql()`UPDATE brain_projects SET record = ${sql().json(confirmed() as never)}, materials = ${sql().json(kitLinks() as never)} WHERE id = ${seeded[s].id}`;
  const NEXT = new Date(SAMPLE_NOW.getTime() + 86_400_000);
  for (const s of V1_STAGES) first[s] = await serve(seeded[s], NEXT);
  // The two done intake checks are not issued again; the third and the offer card are.
  assert.deepEqual(ids(first.intake), ['intake-growth-count', 'intake-chief-card']);
  // Past intake the project is ready to sell from v1's facts: the offer, the test payment, the terms page, the legal review.
  // Nobody is approved yet, so there is no first-message order. The people order asks for the first suggestions.
  assert.deepEqual(ids(first.validate), ['sell-replies', 'sell-follow', 'sell-people']);
  assert.deepEqual(ids(first.build), ['sell-replies', 'sell-follow', 'sell-people', 'build-cto-plan', 'build-ship']);
  assert.deepEqual(ids(first.sell), ['sell-replies', 'sell-follow', 'sell-people', 'build-ship']);
  assert.deepEqual(ids(first.deliver), ['sell-replies', 'sell-follow', 'build-ship']);
  assert.deepEqual([first.killed.orders, first.killed.then], [undefined, 'This project is stopped. Nothing is due.']);
  // v1's three sends are 7 to 9 days old: each person is due the one follow-up.
  assert.deepEqual(first.build.orders!.find((o) => o.id === 'sell-follow')!.facts, { people: ['ana', 'ben', 'cal'] });
  assert.equal(first.build.brief!.people!.sent, 3);
  for (const s of ['intake', 'validate', 'build', 'sell', 'deliver'] as const) {
    const b = first[s].brief!;
    // Nothing is carried, no batch was ever prepared, nothing is held, and the settings are the defaults.
    assert.deepEqual([b.carried, b.dropped, b.streak, b.yesterday, first[s].held], [undefined, undefined, undefined, undefined, undefined], s);
    assert.deepEqual(b.usage, { used_pct: 10, share_pct: 75, resets: '2026-12-21' }, s);
  }
  assert.deepEqual(first.build.brief!.money, { payments: 0, new: 0, test: 1 });
  const [settings] = await sql()`SELECT time_zone, brief_time, usage_share_pct, usage_reset_dow FROM brain_projects WHERE id = ${seeded.build.id}`;
  assert.deepEqual(Object.values(settings), ['Asia/Kolkata', '09:30', 75, 1]);
  // v1's unsent draft has no day: it is not carried, not dropped, and no v2 tap can send it.
  const tap = (await report({ builderId: seeded.build.builderId, installationId: 1, now: SAMPLE_NOW }, { project: seeded.build.slug, taps: [{ gate: 'batch', quote: 'send', sent: [`v1-send-${seeded.build.slug.split('-').at(-1)}-dee`] }] })) as ReportReply;
  assert.equal(tap.rejected![0].reason, 'no draft with this key in the batch');
  assert.equal((await sql()`SELECT state FROM brain_events WHERE project_id = ${seeded.build.id} AND type = 'send' AND state = 'intended'`).length, 1);
});

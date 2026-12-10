/**
 * Brain v2.2: the three new lanes share the day with Sell. When usage is tight they are cut first, in a written
 * order; when the reply has no room, a new lane waits for the next date. Sell is never left out for either.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { BUDGETS } from './budget';
import { NO_ROOM_LINE, ROOM_ORDER, day, type DayReply } from './day';
import { CONTENT_ORDER, GRANTS_ORDER } from './orders';
import { NO_SELL_ORDER, report, type ReportReply } from './report';
import { SAMPLE_NOW, SAMPLE_OFFER, coreOrders, seedEvent, seedLanes, seedMoney, seedPeopleDay, seedProject, seedSteady, type Seeded } from './samples';
import { LANE_COST_PCT, LANE_CUT_ORDER, TIGHT } from './usage';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
const at = (days: number, hours = 0): Date => new Date(SAMPLE_NOW.getTime() + days * 86_400_000 + hours * 3_600_000);
const serve = async (p: Seeded, usage: number | null, now: Date = SAMPLE_NOW): Promise<DayReply> => (await day({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, ...(usage === null ? {} : { usage_pct: usage }) })) as DayReply;
const lanes = (d: DayReply): string[] => [...new Set((d.orders ?? []).map((o) => o.lane))];

test('one day carries a material order, a grants order of 3 programs and the content order together, inside the day budget', { skip }, async () => {
  const p = await seedProject('sell', { ...SAMPLE_OFFER });
  await seedEvent(p, 'legal_review_logged', {});
  await seedMoney(p, 'verified_test', 4900);
  const { programs } = await seedLanes(p);
  const d = await serve(p, 20);
  assert.ok(JSON.stringify(d).length <= BUDGETS.day.chars, String(JSON.stringify(d).length));
  assert.deepEqual(d.held, undefined);
  assert.deepEqual(d.orders!.filter((o) => o.lane !== 'sell' && o.lane !== 'build').map((o) => o.id), [CONTENT_ORDER, GRANTS_ORDER, 'material-deck']);
  assert.equal(d.orders!.some((o) => o.lane === 'sell'), true);
  assert.deepEqual((d.orders!.find((o) => o.id === GRANTS_ORDER)!.facts!.programs as { id: string }[]).map((g) => g.id), programs);
  // The links ride in the orders that use them, not on the reply.
  assert.equal('materials' in d, false);
  assert.deepEqual(Object.keys((d.orders!.find((o) => o.id === GRANTS_ORDER)!.facts!.links ?? {}) as object), ['one_pager', 'website']);
  assert.deepEqual(Object.keys((d.orders!.find((o) => o.id === CONTENT_ORDER)!.facts!.links ?? {}) as object), ['website']);
});

test('a full steady day: four Sell orders, Build, Content and Grants together; the material order waits for the next date', { skip }, async () => {
  const p = await seedSteady();
  await seedLanes(p);
  const d = await serve(p, 30);
  assert.ok(JSON.stringify(d).length <= BUDGETS.day.chars, String(JSON.stringify(d).length));
  assert.deepEqual(d.held, [{ lane: 'materials', why: NO_ROOM_LINE }]);
  assert.deepEqual(d.orders!.map((o) => o.id), ['sell-replies', 'sell-first', 'sell-follow', 'sell-people', CONTENT_ORDER, GRANTS_ORDER, 'build-ship']);
  // The grants order is done today, so the material order has room on the next date.
  await report({ builderId: p.builderId, installationId: 1, now: at(0, 1) }, { project: p.slug, results: d.orders!.map((o) => ({ order: o.id, outcome: 'done' })) });
  const next = await serve(p, 32, at(1));
  assert.deepEqual([next.held, next.orders!.filter((o) => o.lane === 'materials').map((o) => o.id)], [undefined, ['material-deck']]);
});

test('no room: with ten people waiting and every text at its longest, new lanes wait for the next date and Sell is whole', { skip }, async () => {
  const p = await seedPeopleDay();
  await seedLanes(p, true);
  const plain = await seedPeopleDay();
  const d = await serve(p, 41);
  const base = await serve(plain, 41);
  assert.ok(JSON.stringify(d).length <= BUDGETS.day.chars, String(JSON.stringify(d).length));
  assert.deepEqual(ROOM_ORDER, ['materials', 'content', 'grants']);
  assert.equal(NO_ROOM_LINE, 'No room in the reply today.');
  // The lanes left are the first of the order, in the order, each named with its reason.
  const left = d.held!.filter((h) => h.why === NO_ROOM_LINE).map((h) => h.lane);
  assert.ok(left.length >= 1 && d.held!.every((h) => h.why === NO_ROOM_LINE || h.why === TIGHT));
  const gone = d.held!.map((h) => h.lane);
  assert.deepEqual([...gone].sort(), ROOM_ORDER.slice(0, gone.length).slice().sort());
  for (const lane of gone) assert.equal(lanes(d).includes(lane), false, lane);
  // Sell and Build are as on a day without the new lanes, and people are still shown.
  assert.deepEqual(d.orders!.filter((o) => o.lane === 'sell' || o.lane === 'build').map((o) => o.id), coreOrders(base.orders).map((o) => o.id));
  const shown = Object.values(d.brief!.people!.suggested ?? {}).flat().length;
  assert.ok(shown >= 3, String(shown));
  // A lane left out takes no result and no draft today, and the same day read again says the same.
  const again = await serve(p, 41, at(0, 1));
  assert.deepEqual([again.held, lanes(again)], [d.held, lanes(d)]);
  if (gone.includes('content')) {
    const r = (await report({ builderId: p.builderId, installationId: 1, now: at(0, 2) }, { project: p.slug, drafts: [{ key: 'p-1', kind: 'post', channel: 'x' }] })) as ReportReply;
    assert.deepEqual(r.rejected, [{ in: 'drafts', at: [0], reason: NO_SELL_ORDER }]);
  }
});

test('tight usage: Materials, Content and Grants go before Build and Sell; a grant closing this week outlasts Build', { skip }, async () => {
  assert.deepEqual(LANE_CUT_ORDER, ['materials', 'content', 'grants', 'build', 'start', 'grants_due', 'sell']);
  assert.deepEqual(LANE_COST_PCT, { materials: 1, content: 0.5, grants: 1, build: 3, start: 2, grants_due: 1, sell: 2 });
  // 2026-12-16 is a Wednesday; the week resets on Monday, so 5 days are left. Share 75.
  const run = async (usage: number, closing: boolean) => {
    const p = await seedSteady();
    await seedLanes(p);
    if (!closing) await sql()`UPDATE brain_projects SET grants = jsonb_set(grants, '{programs,0}', (grants->'programs'->0) - 'closes') WHERE id = ${p.id}`;
    const d = await serve(p, usage);
    return { kept: lanes(d).sort(), held: (d.held ?? []).map((h) => `${h.lane}:${h.why === TIGHT ? 'tight' : h.why}`) };
  };
  // Allowance 7.5: everything.
  assert.deepEqual(await run(37.5, false), { kept: ['build', 'content', 'grants', 'sell'], held: [`materials:${NO_ROOM_LINE}`] });
  // Allowance 6.4: sell 2 + build 3 + grants 1 fit; content and materials are cut.
  assert.deepEqual(await run(43, false), { kept: ['build', 'grants', 'sell'], held: ['content:tight', 'materials:tight'] });
  // Allowance 5: sell and build.
  assert.deepEqual(await run(50, false), { kept: ['build', 'sell'], held: ['grants:tight', 'content:tight', 'materials:tight'] });
  // Allowance 3 with a program closing in 4 days: Sell and the grant; Build waits.
  assert.deepEqual(await run(60, true), { kept: ['grants', 'sell'], held: ['build:tight', 'content:tight', 'materials:tight'] });
  // Allowance 2: Sell alone, always.
  assert.deepEqual(await run(65, true), { kept: ['sell'], held: ['grants:tight', 'build:tight', 'content:tight', 'materials:tight'] });
  assert.deepEqual(await run(74.9, false), { kept: ['sell'], held: ['build:tight', 'grants:tight', 'content:tight', 'materials:tight'] });
  // Spent: nothing.
  const spent = await seedSteady();
  await seedLanes(spent);
  assert.deepEqual((await serve(spent, 75)).orders, undefined);
});

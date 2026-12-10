/**
 * Brain v2.2: the three new lanes share the day with Sell. When usage is tight they are cut first, in a written
 * order; when the reply has no room, a new lane waits for the next date. Brain v2.3: the record and the links take
 * room on every reply, so on a full day one of Content and Grants waits, and at the very worst the order for more
 * people and then Build wait too. The orders that draft messages are never left out.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { BUDGETS } from './budget';
import { NO_ROOM_LINE, NO_ROOM_PEOPLE, ROOM_ORDER, day, type DayReply } from './day';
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
  assert.deepEqual(d.orders!.filter((o) => o.lane !== 'sell' && o.lane !== 'build').map((o) => o.id), ['material-demo_video', CONTENT_ORDER, GRANTS_ORDER]);
  assert.equal(d.orders!.some((o) => o.lane === 'sell'), true);
  assert.deepEqual((d.orders!.find((o) => o.id === GRANTS_ORDER)!.facts!.programs as { id: string }[]).map((g) => g.id), programs);
  // The links travel once, on the reply. No order repeats one.
  assert.deepEqual(Object.keys(d.links!), ['one_pager', 'website', 'deck', 'contract']);
  assert.equal(d.orders!.some((o) => 'links' in (o.facts ?? {})), false);
});

test('a full steady day: the record, the links, four Sell orders, Build and Grants; the video and the post wait for the next date', { skip }, async () => {
  const p = await seedSteady();
  await seedLanes(p);
  const d = await serve(p, 30);
  assert.ok(JSON.stringify(d).length <= BUDGETS.day.chars, String(JSON.stringify(d).length));
  assert.deepEqual(d.held, [{ lane: 'materials', why: NO_ROOM_LINE }, { lane: 'content', why: NO_ROOM_LINE }]);
  assert.deepEqual(d.orders!.map((o) => o.id), ['sell-replies', 'sell-first', 'sell-follow', 'sell-people', GRANTS_ORDER, 'build-ship']);
  assert.equal(d.record !== undefined && d.links !== undefined, true);
  // The grants order is done today, so the post has room on the next date.
  await report({ builderId: p.builderId, installationId: 1, now: at(0, 1) }, { project: p.slug, results: d.orders!.map((o) => ({ order: o.id, outcome: 'done' })) });
  const next = await serve(p, 32, at(1));
  assert.deepEqual([next.held, next.orders!.some((o) => o.id === CONTENT_ORDER)], [undefined, true]);
});

test('no room: with ten people waiting and every text at its longest, new lanes wait, then the order for more people, then Build; the message orders are whole', { skip }, async () => {
  const p = await seedPeopleDay();
  await seedLanes(p, true);
  const plain = await seedPeopleDay();
  const d = await serve(p, 41);
  const base = await serve(plain, 41);
  assert.ok(JSON.stringify(d).length <= BUDGETS.day.chars, String(JSON.stringify(d).length));
  assert.deepEqual(ROOM_ORDER, ['materials', 'content', 'grants']);
  assert.deepEqual([NO_ROOM_LINE, NO_ROOM_PEOPLE], ['No room today.', 'No room to ask for more people today.']);
  // The lanes left are the first of the order, in the order, each named with its reason.
  const left = d.held!.filter((h) => h.why === NO_ROOM_LINE).map((h) => h.lane);
  assert.ok(left.length >= 1);
  // With the longest record and the longest links, everything that may wait does, in the written order.
  assert.deepEqual(d.held!.map((h) => [h.lane, h.why]), [['materials', TIGHT], ['content', NO_ROOM_LINE], ['grants', NO_ROOM_LINE], ['sell', NO_ROOM_PEOPLE], ['build', NO_ROOM_LINE]]);
  const gone = ['materials', 'content', 'grants', 'build'];
  for (const lane of gone) assert.equal(lanes(d).includes(lane), false, lane);
  // The orders that draft messages are as on a day without the new lanes, and a person is still shown.
  assert.deepEqual(d.orders!.map((o) => o.id), coreOrders(base.orders).filter((o) => o.lane === 'sell' && o.id !== 'sell-people').map((o) => o.id));
  const shown = Object.values(d.brief!.people!.suggested ?? {}).flat().length;
  assert.ok(shown >= 1, String(shown));
  // A lane left out takes no result and no draft today, and the same day read again says the same.
  const again = await serve(p, 41, at(0, 1));
  assert.deepEqual([again.held, lanes(again)], [d.held, lanes(d)]);
  if (gone.includes('content')) {
    const r = (await report({ builderId: p.builderId, installationId: 1, now: at(0, 2) }, { project: p.slug, drafts: [{ key: 'p-1', kind: 'post', channel: 'x' }] })) as ReportReply;
    assert.deepEqual(r.rejected, [{ in: 'drafts', at: [0], reason: NO_SELL_ORDER }]);
  }
});

test('tight usage: Materials, Content and Grants go before Build and Sell; a grant closing this week outlasts Build', { skip }, async () => {
  assert.deepEqual(LANE_CUT_ORDER, ['materials', 'content', 'grants', 'build', 'start', 'grants_due', 'sell_new', 'kit', 'sell']);
  assert.deepEqual(LANE_COST_PCT, { materials: 1, content: 0.5, grants: 1, build: 3, start: 2, grants_due: 1, sell_new: 1, kit: 1, sell: 2 });
  // 2026-12-16 is a Wednesday; the week resets on Monday, so 5 days are left. Share 75.
  const run = async (usage: number, closing: boolean) => {
    const p = await seedSteady();
    await seedLanes(p);
    if (!closing) await sql()`UPDATE brain_projects SET grants = jsonb_set(grants, '{programs,0}', (grants->'programs'->0) - 'closes') WHERE id = ${p.id}`;
    const d = await serve(p, usage);
    return { kept: lanes(d).sort(), held: (d.held ?? []).map((h) => `${h.lane}:${h.why === TIGHT ? 'tight' : h.why}`) };
  };
  // Allowance 7.5: every lane fits the usage. The reply has room for Grants, not for the video or the post.
  assert.deepEqual(await run(37.5, false), { kept: ['build', 'grants', 'sell'], held: [`materials:${NO_ROOM_LINE}`, `content:${NO_ROOM_LINE}`] });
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

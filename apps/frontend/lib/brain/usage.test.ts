/** Brain v2.0 task 6: usage sizing. Pure. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASK_USAGE, LANE_COST_PCT, LANE_CUT_ORDER, TIGHT, laneOf, readUsage, sizeDay, spentLine } from './usage';

const day = (usedPct: number | null, daysLeft: number, lanes: readonly (typeof LANE_CUT_ORDER)[number][] = ['sell', 'build'], sharePct = 75) => sizeDay({ usedPct, sharePct, daysLeft, lanes });

test('the lanes, the cut order and the costs are data', () => {
  // First cut first: only the lanes that have orders.
  assert.deepEqual([...LANE_CUT_ORDER], ['materials', 'content', 'grants', 'build', 'start', 'grants_due', 'sell_new', 'kit', 'sell']);
  assert.deepEqual(LANE_COST_PCT, { materials: 1, content: 0.5, grants: 1, build: 3, start: 2, grants_due: 1, sell_new: 1, kit: 1, sell: 2 });
});

test('the full day at 41 of 75 with 5 days left', () => {
  const sized = day(41, 5);
  assert.deepEqual(sized, { kept: ['sell', 'build'], held: [], spent: false, allowance: 6.8 });
});

test('Build is cut when the allowance left is under its cost', () => {
  // 61 of 75 with 3 days left: 4.67 a day. Sell takes 2, Build needs 3.
  const sized = day(61, 3);
  assert.deepEqual([sized.kept, sized.held], [['sell'], [{ lane: 'build', why: TIGHT }]]);
  assert.equal(TIGHT, 'The usage budget is tight today.');
  // Exactly enough for both.
  assert.deepEqual(day(70, 1).kept, ['sell', 'build']);
  assert.deepEqual(day(70.1, 1).kept, ['sell']);
});

test('Sell is kept until used reaches the share; then the week is spent', () => {
  assert.deepEqual(day(74.9, 7), { kept: ['sell'], held: [{ lane: 'build', why: TIGHT }], spent: false, allowance: (75 - 74.9) / 7 });
  for (const used of [75, 80, 100]) assert.deepEqual(day(used, 5), { kept: [], held: [], spent: true, allowance: 0 });
  assert.equal(day(49, 5, ['sell', 'build'], 50).spent, false);
  assert.equal(day(50, 5, ['sell', 'build'], 50).spent, true);
  assert.equal(spentLine('2026-12-21'), 'The usage budget for this week is spent. No new work until 2026-12-21.');
});

test('a setup day: the last lane to cut that has orders is the one always kept', () => {
  assert.deepEqual(day(74, 7, ['start']).kept, ['start']);
  assert.deepEqual(day(74, 7, ['build']).kept, ['build']);
  // Start is cut after Build and before Sell.
  const sized = day(69, 1, ['build', 'start', 'sell']);
  assert.deepEqual([sized.kept, sized.held], [['sell', 'start'], [{ lane: 'build', why: TIGHT }]]);
});

test('a lane with no orders today is ignored', () => {
  assert.deepEqual(day(41, 5, ['sell']), { kept: ['sell'], held: [], spent: false, allowance: 6.8 });
  assert.deepEqual(day(41, 5, []), { kept: [], held: [], spent: false, allowance: 6.8 });
  // Build is cut first, then Start.
  const tight = day(70, 1, ['sell', 'build', 'start']);
  assert.deepEqual([tight.kept, tight.held.map((h) => h.lane)], [['sell', 'start'], ['build']]);
});

test('with no usage figure the full day is served', () => {
  assert.deepEqual(day(null, 5), { kept: ['sell', 'build'], held: [], spent: false, allowance: null });
  assert.equal(ASK_USAGE, 'Send usage_pct.');
  assert.deepEqual([readUsage(0), readUsage(41.5), readUsage(100)], [0, 41.5, 100]);
  for (const v of [-1, 100.1, '41', null, undefined, NaN, Infinity]) assert.equal(readUsage(v), null, String(v));
});

test('Brain v2.2: Materials, then Content, then Grants are dropped before Build, and all of them before Sell', () => {
  const all = ['sell', 'build', 'grants', 'content', 'materials'] as const;
  const lanes = (used: number, days: number, ls: readonly (typeof LANE_CUT_ORDER)[number][] = all) => {
    const s = sizeDay({ usedPct: used, sharePct: 75, daysLeft: days, lanes: ls });
    return [s.kept, s.held.map((h) => h.lane)];
  };
  // 7.5 a day: everything. Sell 2, Build 3, Grants 1, Content 0.5, Materials 1.
  assert.deepEqual(lanes(0, 10), [['sell', 'build', 'grants', 'content', 'materials'], []]);
  assert.deepEqual(lanes(1, 10), [['sell', 'build', 'grants', 'content'], ['materials']]);
  assert.deepEqual(lanes(10, 10), [['sell', 'build', 'grants', 'content'], ['materials']]);
  assert.deepEqual(lanes(11, 10), [['sell', 'build', 'grants'], ['content', 'materials']]);
  assert.deepEqual(lanes(16, 10), [['sell', 'build'], ['grants', 'content', 'materials']]);
  assert.deepEqual(lanes(30, 10), [['sell'], ['build', 'grants', 'content', 'materials']]);
  // Strict: with Build dropped, a cheaper lane behind it is dropped too, though its cost would fit.
  assert.deepEqual(lanes(30, 10, ['sell', 'build', 'content']), [['sell'], ['build', 'content']]);
  // A grant that closes this week is kept longer than Build and Start, and is still dropped before Sell.
  assert.deepEqual(lanes(40, 10, ['sell', 'build', 'grants_due', 'content']), [['sell', 'grants_due'], ['build', 'content']]);
  assert.deepEqual(lanes(74, 10, ['sell', 'grants_due', 'content']), [['sell'], ['grants_due', 'content']]);
  // With the share spent nothing is served, whatever the lane.
  assert.deepEqual(sizeDay({ usedPct: 75, sharePct: 75, daysLeft: 3, lanes: all }).spent, true);
});

// Brain v2.3: while the sales kit is incomplete. The kit's orders are sized as `kit`, the order for more people as
// `sell_new`. The orders that answer people already written to stay `sell` and are cut last of all.
test('an open kit: the kit is kept before work on new people, and replies are never cut for it', () => {
  const lanes = ['materials', 'content', 'build', 'sell_new', 'kit', 'sell'] as const;
  const at = (used: number) => sizeDay({ usedPct: used, sharePct: 75, daysLeft: 5, lanes }).kept;
  assert.deepEqual(at(10), ['sell', 'kit', 'sell_new', 'build', 'content', 'materials']);
  // Allowance 3: replies 2, the kit 1. Allowance 2.2 and 0.2: replies alone.
  assert.deepEqual([at(60), at(64), at(74)], [['sell', 'kit'], ['sell'], ['sell']]);
  // With no reply order in the day the kit is the last lane cut.
  assert.deepEqual(sizeDay({ usedPct: 74, sharePct: 75, daysLeft: 5, lanes: ['start', 'sell_new', 'kit'] }).kept, ['kit']);
  assert.deepEqual([laneOf('kit'), laneOf('sell_new'), laneOf('grants_due'), laneOf('sell')], ['materials', 'sell', 'grants', 'sell']);
});

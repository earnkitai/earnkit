/**
 * Brain v2.0: which lanes fit today's share of the week's usage. Pure. The brain cannot read usage: `usedPct` is the
 * number Chief reported. Lanes, their cut order and their cost are data, so a later lane is one more entry.
 */
/** The lanes that have orders in v2.0. */
export const LANES = ['start', 'sell', 'build'] as const;
export type Lane = (typeof LANES)[number];
/** Every lane, first cut first. v2.1 and v2.2 add the lanes v2.0 has no orders for. */
export const LANE_CUT_ORDER = ['materials', 'content', 'grants', 'build', 'grants_deadline', 'start', 'sell'] as const;
export type AnyLane = (typeof LANE_CUT_ORDER)[number];
/** What a lane is guessed to cost: percent of the week's usage, per day. The day rows store real usage to correct these. */
export const LANE_COST_PCT: Record<AnyLane, number> = { materials: 2, content: 2, grants: 2, build: 3, grants_deadline: 2, start: 2, sell: 2 };
export const SHARE_DEFAULT = 75;
export const SHARE_MIN = 10;
export const SHARE_MAX = 90;
export const RESET_DOW_DEFAULT = 1;
export const TIGHT = 'The usage budget is tight today.';
export const ASK_USAGE = 'Send usage_pct.';
export const spentLine = (resets: string): string => `The usage budget for this week is spent. No new work until ${resets}.`;

/** A usage figure as reported: a number from 0 to 100, or null for anything else. */
export const readUsage = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null);

export type Sized = { kept: AnyLane[]; held: { lane: AnyLane; why: string }[]; spent: boolean; allowance: number | null };

/**
 * The lanes served today out of `lanes` (those with an order today; any other is ignored).
 * `allowance = (share - used) / days left, today included`. Lanes are kept from the end of the cut order while their
 * cost fits what is left of the allowance. The last lane to cut is always kept while `used < share`. At
 * `used >= share` the week is spent and nothing is kept. With no usage figure (`usedPct` null) every lane is kept.
 */
export function sizeDay(input: { usedPct: number | null; sharePct: number; daysLeft: number; lanes: readonly AnyLane[] }): Sized {
  const keepOrder = [...LANE_CUT_ORDER].reverse().filter((l) => input.lanes.includes(l));
  if (input.usedPct === null) return { kept: keepOrder, held: [], spent: false, allowance: null };
  if (input.usedPct >= input.sharePct) return { kept: [], held: [], spent: true, allowance: 0 };
  const allowance = (input.sharePct - input.usedPct) / Math.max(1, input.daysLeft);
  let left = allowance;
  const kept: AnyLane[] = [];
  const held: Sized['held'] = [];
  for (const [i, lane] of keepOrder.entries()) {
    if (i === 0 || LANE_COST_PCT[lane] <= left) {
      kept.push(lane);
      left -= LANE_COST_PCT[lane];
    } else held.push({ lane, why: TIGHT });
  }
  return { kept, held, spent: false, allowance };
}

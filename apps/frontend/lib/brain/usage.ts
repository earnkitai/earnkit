/**
 * Brain v2.0: which lanes fit today's share of the week's usage. Pure. The brain cannot read usage: `usedPct` is the
 * number Chief reported. Lanes, their cut order and their cost are data. Brain v2.2 adds Materials, Content and Grants.
 */
/**
 * The lanes, first cut first: Materials, Content, Grants with no deadline this week, Build, Start, Grants with a
 * deadline this week (`grants_due`), and Sell last. Three are sizing names only, and their orders carry another lane.
 * `grants_due` is `grants`. Brain v2.3, while the sales kit is incomplete: `kit` is the material orders of the kit
 * and `sell_new` is the order for more people. The kit is kept before work on new people and cut before the
 * orders that answer people already written to, which stay `sell` and are cut last of all.
 */
export const LANE_CUT_ORDER = ['materials', 'content', 'grants', 'build', 'start', 'grants_due', 'sell_new', 'kit', 'sell'] as const;
export type AnyLane = (typeof LANE_CUT_ORDER)[number];
/** The lanes an order names. */
export type Lane = Exclude<AnyLane, 'grants_due' | 'sell_new' | 'kit'>;
/** The lane a sizing name is held under. */
export const laneOf = (l: AnyLane): Lane => (l === 'grants_due' ? 'grants' : l === 'kit' ? 'materials' : l === 'sell_new' ? 'sell' : l);
/** What a lane is guessed to cost: percent of the week's usage, per day. The day rows store real usage to correct these. */
export const LANE_COST_PCT: Record<AnyLane, number> = { materials: 1, content: 0.5, grants: 1, build: 3, start: 2, grants_due: 1, sell_new: 1, kit: 1, sell: 2 };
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
 * cost fits what is left of the allowance. The order is strict: once a lane is cut, every lane cut before it is cut
 * too. The last lane to cut is always kept while `used < share`. At `used >= share` the week is spent and nothing is
 * kept. With no usage figure (`usedPct` null) every lane is kept.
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
    if (held.length === 0 && (i === 0 || LANE_COST_PCT[lane] <= left)) {
      kept.push(lane);
      left -= LANE_COST_PCT[lane];
    } else held.push({ lane, why: TIGHT });
  }
  return { kept, held, spent: false, allowance };
}

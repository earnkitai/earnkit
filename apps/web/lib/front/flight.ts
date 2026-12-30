/**
 * The flight over the city behind the calls home page: where the picture sits, where a tower is in it, and who stands on
 * which tower for which stretch. Pure and safe in the browser. The numbers come from public/hero/hero.json, which
 * web.sh writes with the video. The size and place of the picture are also written in front.css, so it is right
 * before any script runs: change both.
 */

export type Point = [number, number]
/** One file's towers: each a list of places in even steps of the flight, 0 to 1 across the picture. Null: out of sight. */
export type Side = { video: string; avif: string; jpg: string; w: number; h: number; towers: Record<string, (Point | null)[]> }
export type Hero = { frames: number; fps: number; desktop: Side; phone: Side }

/** Up to this width the page has the phone's picture and layout, as in the CSS. */
export const PHONE_MAX = 760
/** A little larger than the screen, which leaves room to lean with the pointer. */
export const ZOOM = 1.035
/** The flight goes this far by itself. Scrolling flies the rest. */
export const REST = 0.24

export const clamp = (v: number, a = 0, b = 1): number => Math.min(b, Math.max(a, v))
export const ease = (t: number): number => 1 - (1 - t) ** 3

/** The picture's box on a W by H screen: it always covers it. */
export function scene(W: number, H: number, side: Pick<Side, 'w' | 'h'>, phone: boolean): { x: number; y: number; w: number; h: number } {
  const ar = side.w / side.h
  const w = Math.max(W, H * ar) * ZOOM
  const h = w / ar
  return { x: (W - w) / 2, y: (H - h) * (phone ? 0.5 : 0.62), w, h }
}

/** Where a tower is at `p` of the flight (0 to 1), between the two nearest steps. Null: unknown or out of sight. */
export function towerAt(side: Pick<Side, 'towers'>, tower: string, p: number): Point | null {
  const path = side.towers[tower]
  if (!path?.length) return null
  const f = clamp(p) * (path.length - 1)
  const i = Math.min(Math.floor(f), Math.max(0, path.length - 2))
  const a = path[i]
  const b = path[Math.min(i + 1, path.length - 1)]
  if (!a || !b) return null
  const t = f - i
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/** A tower, and the stretch of the flight someone stands on it. */
export type Spot = { tower: string; from: number; to: number }

/**
 * Where `n` people stand, first person first. Never more spots than people, so a tower without someone
 * has no card. calls: the calls home page, whose words have gone before anyone stands near them. square: the window cuts off the towers at the sides, so the ones in the middle come first. still: the picture stays on its first frame, where only these towers have room around them.
 */
export function spots(n: number, still = false, square = false, calls = false): { desktop: Spot[]; phone: Spot[] } {
  const plaza = { tower: 'plaza', from: 0, to: 0.27 }
  const wfc = { tower: 'wfc', from: 0.08, to: 0.58 }
  // These two are near the words: where there is room they are there from the start, elsewhere once the words have gone.
  const chase = { tower: 'chase', from: 0, to: 0.74 }
  const woolworth = { tower: 'woolworth', from: 0, to: 0.8 }
  if (still) return { desktop: [wfc, plaza].slice(0, Math.max(0, n)), phone: n > 0 ? [woolworth] : [] }
  if (calls) {
    const late = [{ ...chase, from: 0.27 }, { ...woolworth, from: 0.42 }]
    const phone = [{ ...woolworth, from: 0.26, to: n === 1 ? 1 : 0.36 }, { tower: 'esb', from: 0.36, to: 1 }]
    return { desktop: (n <= 2 ? [wfc, plaza] : [plaza, wfc, ...late]).slice(0, Math.max(0, n)), phone: phone.slice(0, Math.max(0, n)) }
  }
  // With one or two people, both are on the first screen, and the first one stays in sight the longest.
  const desktop = square ? [chase, woolworth, wfc, plaza] : n <= 2 ? [wfc, plaza] : [plaza, wfc, chase, woolworth]
  // A phone has room for one card at a time, under the words.
  const phone = n === 1 ? [{ tower: 'woolworth', from: 0, to: 1 }] : [{ tower: 'woolworth', from: 0, to: 0.36 }, { tower: 'esb', from: 0.36, to: 1 }]
  return { desktop: desktop.slice(0, Math.max(0, n)), phone: phone.slice(0, Math.max(0, n)) }
}

/** How much of a card shows at `p`, 0 to 1. One that starts at the very beginning waits for `intro` (0 to 1). */
export function shows(s: Spot, p: number, intro: number): number {
  const comes = s.from === 0 ? intro : clamp((p - s.from) / 0.07)
  return ease(clamp(comes) * (1 - clamp((p - s.to + 0.05) / 0.05)))
}

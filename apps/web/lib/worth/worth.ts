import { FORMATS_ON_SALE, type Format } from "../formats";
import { FORMAT_FLOOR, type PriceSet } from "../prices";
import { WORTH } from "./config";
import { TOPICS, TOPIC_KEYWORDS } from "./topics";

export type PostMetrics = {
  impressions: number;
  likes: number;
  reposts: number;
  replies: number;
  quotes: number;
  createdAt: Date;
};

const DAY_MS = 86_400_000;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function selectRecent(posts: PostMetrics[], now: Date): PostMetrics[] {
  const cutoff = now.getTime() - WORTH.windowDays * DAY_MS;
  return posts
    .filter((p) => Number.isFinite(p.impressions))
    .filter((p) => p.createdAt.getTime() >= cutoff)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, WORTH.postsConsidered);
}

export function typicalReach(posts: PostMetrics[], now: Date): number | null {
  const used = selectRecent(posts, now);
  if (used.length < WORTH.minPosts) return null;
  return Math.round(median(used.map((p) => p.impressions)));
}

/**
 * Median of interactions / impressions as a fraction (0.0312 = 3.12%).
 * Callers should pre-filter to the same posts typicalReach used (window and latest 20).
 */
export function engagement(posts: PostMetrics[]): number | null {
  const rates = posts
    .filter((p) => Number.isFinite(p.impressions) && p.impressions > 0)
    .map((p) => (p.likes + p.reposts + p.replies + p.quotes) / p.impressions);
  if (rates.length === 0) return null;
  return median(rates);
}

/** 90th percentile of impressions (linear interpolation), rounded; null when there are none. */
export function p90(impressions: number[]): number | null {
  const s = impressions.filter((n) => Number.isFinite(n)).sort((a, b) => a - b)
  if (s.length === 0) return null
  const pos = (s.length - 1) * 0.9
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return Math.round(s[lo] + (s[hi] - s[lo]) * (pos - lo))
}

export function niceRound(n: number): number {
  const step = n < 100 ? 5 : n < 1000 ? 10 : 50;
  return Math.round(n / step) * step;
}

const MULTIPLIER: Record<Format, number> = {
  post: 1,
  video: WORTH.videoMultiplier,
  podcast: WORTH.podcastMultiplier,
  quote: WORTH.quoteMultiplier,
  reply: WORTH.replyMultiplier,
};

/** One format's price from reach: a multiple of the post's raw value, rounded, never under the format's floor. */
export function priceFor(format: Format, reach: number): number {
  const safe = Number.isFinite(reach) && reach > 0 ? reach : 0;
  const raw = Math.max((safe / 1000) * WORTH.cpm, WORTH.minPostPrice);
  return Math.max(niceRound(raw * MULTIPLIER[format]), FORMAT_FLOOR[format]);
}

/** The price of every format on sale, from reach. */
export function prices(reach: number): PriceSet {
  return Object.fromEntries(FORMATS_ON_SALE.map((f) => [f, priceFor(f, reach)])) as PriceSet;
}

export function priceRange(post: number): { low: number; high: number } {
  return {
    low: Math.max(niceRound(post * (1 - WORTH.range)), WORTH.minPostPrice),
    high: niceRound(post * (1 + WORTH.range)),
  };
}

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

/** The rough price shown for a non-member: "$280–340", or "About $20" when both ends round to the same number. */
export function rangeLabel(r: { low: number; high: number }): string {
  return r.low >= r.high ? `About ${usd(r.low)}` : `${usd(r.low)}–${r.high.toLocaleString("en-US")}`;
}

/** The same price inside a sentence: "about $20" or "about $280 to $340". */
export function rangeWords(r: { low: number; high: number }): string {
  return r.low >= r.high ? `about ${usd(r.low)}` : `about ${usd(r.low)} to ${usd(r.high)}`;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Whole word or phrase, case-insensitive; an optional plural "s" is allowed.
const matchers = TOPICS.map((topic) => ({
  topic,
  res: TOPIC_KEYWORDS[topic].map(
    (k) =>
      new RegExp(`(?<![a-z0-9])${escapeRe(k).replace(/ /g, "\\s+")}s?(?![a-z0-9])`, "gi"),
  ),
}));

export function inferTopics(bio: string, texts: string[]): string[] {
  const all = [bio, ...texts];
  return matchers
    .map(({ topic, res }, order) => ({
      topic,
      order,
      hits: res.reduce(
        (sum, re) => sum + all.reduce((s2, t) => s2 + (t.match(re)?.length ?? 0), 0),
        0,
      ),
    }))
    .filter((t) => t.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.order - b.order)
    .slice(0, 3)
    .map((t) => t.topic);
}

export function formatReach(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 999_950) return `${Math.round(n / 100_000) / 10}M`;
  if (n >= 1000) return `${Math.round(n / 100) / 10}k`;
  return String(Math.round(n));
}

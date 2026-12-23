import { test } from "node:test";
import assert from "node:assert/strict";
import {
  engagement, formatReach, inferTopics, priceFor, priceRange, prices, typicalReach,
  type PostMetrics,
} from "./worth";
import { niceRound } from "../prices";

const now = new Date("2026-12-20T00:00:00Z");
const post = (impressions: number, daysAgo = 1, likes = 0): PostMetrics => ({
  impressions, likes, reposts: 0, replies: 0, quotes: 0,
  createdAt: new Date(now.getTime() - daysAgo * 86_400_000),
});

test("prices", () => {
  assert.deepEqual(prices(38200), { post: 180, video: 540, podcast: 300, quote: 90 });
  assert.deepEqual(prices(1000), { post: 20, video: 60, podcast: 35, quote: 10 });
});

test("priceFor prices a reply too, though it is not on sale", () => {
  assert.equal(priceFor("reply", 38200), 45);
  assert.equal(priceFor("reply", 1000), 5);
  assert.equal("reply" in prices(38200), false);
});

test("niceRound", () => {
  assert.equal(niceRound(97.4), 95);
  assert.equal(niceRound(538.6), 540);
  assert.equal(niceRound(1234), 1250);
});

test("priceRange", () => {
  assert.deepEqual(priceRange(180), { low: 160, high: 200 });
});

test("typicalReach needs 5 posts", () => {
  assert.equal(typicalReach([1, 2, 3, 4].map((n) => post(n)), now), null);
  assert.equal(typicalReach([1, 2, 3, 4, 5].map((n) => post(n * 100)), now), 300);
});

test("typicalReach ignores old posts and uses latest 20", () => {
  const old = [1, 2, 3, 4, 5].map(() => post(999, 100));
  assert.equal(typicalReach([...old, post(1), post(2), post(3), post(4)], now), null);
  // newest 20 have 100, 25 older have 1,000,000
  const newest = Array.from({ length: 20 }, (_, i) => post(100, i));
  const older = Array.from({ length: 25 }, (_, i) => post(1_000_000, 30 + i));
  assert.equal(typicalReach([...older, ...newest], now), 100);
});

test("median of even count is rounded mean of middle two", () => {
  assert.equal(typicalReach([1, 2, 3, 4, 10, 20].map((n) => post(n)), now), 4); // (3+4)/2=3.5 -> 4
});

test("engagement is a fraction, skips zero impressions", () => {
  assert.equal(engagement([post(1000, 1, 10), post(0, 1, 5), post(1000, 1, 30), post(1000, 1, 100)]), 0.03);
  assert.equal(engagement([post(0)]), null);
});

test("inferTopics", () => {
  assert.deepEqual(inferTopics("building AI agents", ["shipping on base onchain"]), ["AI", "Crypto"]);
  assert.deepEqual(inferTopics("", ["he said the database is fine"]), []);
  assert.deepEqual(inferTopics("I love Open Source", []), ["Dev tools"]);
  assert.deepEqual(inferTopics("founder, design, figma, ui", []), ["Design", "Startups"]);
});

test("non-finite and negative reach give minimum prices", () => {
  const min = { post: 20, video: 60, podcast: 35, quote: 10 };
  for (const r of [NaN, Infinity, -Infinity, -5, 0]) assert.deepEqual(prices(r), min);
});

test("non-finite impressions are dropped", () => {
  const bad = [NaN, Infinity].map((n) => post(n));
  assert.equal(typicalReach([...bad, ...[1, 2, 3, 4].map((n) => post(n))], now), null);
  assert.equal(typicalReach([...bad, ...[100, 200, 300, 400, 500].map((n) => post(n))], now), 300);
  assert.equal(engagement([...bad, post(1000, 1, 30)]), 0.03);
});

test("inferTopics caps at 3 topics and does not span texts", () => {
  assert.deepEqual(inferTopics("ai crypto design startup dev", []), ["AI", "Crypto", "Dev tools"]);
  assert.deepEqual(inferTopics("open", ["source"]), []);
});

test("formatReach edges", () => {
  assert.equal(formatReach(999_950), "1M");
  assert.equal(formatReach(999_999), "1M");
  assert.equal(formatReach(NaN), "0");
  assert.equal(formatReach(Infinity), "0");
});

test("formatReach", () => {
  assert.equal(formatReach(38200), "38.2k");
  assert.equal(formatReach(1250000), "1.3M");
  assert.equal(formatReach(950), "950");
});

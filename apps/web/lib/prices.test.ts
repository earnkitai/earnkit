import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clampPrice, clampPrices, FORMAT_FLOOR, pricesFromRow, stepDown, stepUp } from './prices'

test('clampPrice: nonsense becomes a whole-dollar price between $20 and $100,000', () => {
  assert.equal(clampPrice('post', 0), 20)
  assert.equal(clampPrice('post', -50), 20)
  assert.equal(clampPrice('post', 19.4), 20)
  assert.equal(clampPrice('post', 20), 20)
  assert.equal(clampPrice('post', 180), 180)
  assert.equal(clampPrice('post', 180.4), 180)
  assert.equal(clampPrice('post', 180.6), 181)
  assert.equal(clampPrice('post', 100_000), 100_000)
  assert.equal(clampPrice('post', 100_001), 100_000)
  assert.equal(clampPrice('post', 1e12), 100_000)
  assert.equal(clampPrice('post', Number.NaN), 20)
  assert.equal(clampPrice('post', Number.POSITIVE_INFINITY), 20)
  assert.equal(clampPrice('post', Number.NEGATIVE_INFINITY), 20)
})

test('each format has its own floor: post, video, podcast $20, quote $10, reply $5, call $50', () => {
  assert.deepEqual(FORMAT_FLOOR, { post: 20, video: 20, podcast: 20, quote: 10, reply: 5, call: 50 })
  assert.equal(clampPrice('reply', 3), 5)
  assert.equal(clampPrice('quote', 3), 10)
  assert.equal(clampPrice('post', 3), 20)
  assert.equal(clampPrice('video', 3), 20)
  assert.equal(clampPrice('podcast', 3), 20)
  assert.equal(clampPrice('reply', 7.4), 7)
  assert.equal(clampPrice('quote', 1e9), 100_000)
  assert.equal(clampPrice('reply', Number.NaN), 5)
  assert.equal(clampPrice('quote', Number.NaN), 10)
})

test('clampPrices leaves an absent price out (never the floor); so is anything not a number; reply is dropped', () => {
  assert.deepEqual(clampPrices({ post: 180 }), { post: 180 })
  assert.deepEqual(clampPrices({ post: undefined, quote: null, video: NaN, podcast: '50' as never }), {})
  assert.deepEqual(clampPrices({ reply: 45 }), {})
})

test('clampPrices clamps each format to its own floor', () => {
  assert.deepEqual(clampPrices({ post: 3, video: 3, podcast: 3, quote: 3, reply: 3 }), { post: 20, video: 20, podcast: 20, quote: 10 })
  assert.deepEqual(clampPrices({ post: 180.6, video: 540, podcast: 1e9, quote: 90.4 }), { post: 181, video: 540, podcast: 100_000, quote: 90 })
})

test('stepUp moves by the niceRound step of the current value', () => {
  assert.equal(stepUp('post', 180), 190)
  assert.equal(stepUp('post', 20), 25)
  assert.equal(stepUp('post', 95), 100)
  assert.equal(stepUp('post', 100), 110)
  assert.equal(stepUp('post', 990), 1000)
  assert.equal(stepUp('post', 1000), 1050)
  assert.equal(stepUp('post', 183), 190) // a typed value snaps to the next step
  assert.equal(stepUp('post', 100_000), 100_000)
  assert.equal(stepUp('reply', 5), 10)
  assert.equal(stepUp('quote', 10), 15)
})

test('stepDown mirrors stepUp and never goes under the format floor', () => {
  assert.equal(stepDown('post', 190), 180)
  assert.equal(stepDown('post', 100), 95)
  assert.equal(stepDown('post', 1000), 990)
  assert.equal(stepDown('post', 1050), 1000)
  assert.equal(stepDown('post', 187), 180)
  assert.equal(stepDown('post', 25), 20)
  assert.equal(stepDown('post', 20), 20)
  assert.equal(stepDown('reply', 10), 5)
  assert.equal(stepDown('reply', 5), 5)
  assert.equal(stepDown('reply', 7), 5)
  assert.equal(stepDown('quote', 15), 10)
  assert.equal(stepDown('quote', 10), 10)
})

test('pricesFromRow: only what the creator set; a quote post that is on with no price is half their post price, at least $10', () => {
  const on = { formats_on: ['post', 'video', 'quote'] }
  const quote = (row: Record<string, unknown>) => pricesFromRow({ ...on, ...row }).quote
  assert.equal(quote({ price_post: 100, price_quote: null }), 50)
  assert.equal(quote({ price_post: 195 }), 100)
  assert.equal(quote({ price_post: 20 }), 10)
  assert.equal(quote({ price_post: 100, price_quote: 12 }), 12)
  assert.deepEqual(pricesFromRow({ ...on, price_post: 100 }), { post: 100, quote: 50 })
  assert.deepEqual(pricesFromRow({ price_post: 100, formats_on: ['post'] }), { post: 100 })
  assert.deepEqual(pricesFromRow({ ...on, typical_reach: 38200 }), {})
})

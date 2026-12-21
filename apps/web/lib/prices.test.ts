import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clampPrice, stepDown, stepUp } from './prices'

test('clampPrice: nonsense becomes a whole-dollar price between $20 and $100,000', () => {
  assert.equal(clampPrice(0), 20)
  assert.equal(clampPrice(-50), 20)
  assert.equal(clampPrice(19.4), 20)
  assert.equal(clampPrice(20), 20)
  assert.equal(clampPrice(180), 180)
  assert.equal(clampPrice(180.4), 180)
  assert.equal(clampPrice(180.6), 181)
  assert.equal(clampPrice(100_000), 100_000)
  assert.equal(clampPrice(100_001), 100_000)
  assert.equal(clampPrice(1e12), 100_000)
  assert.equal(clampPrice(Number.NaN), 20)
  assert.equal(clampPrice(Number.POSITIVE_INFINITY), 20)
  assert.equal(clampPrice(Number.NEGATIVE_INFINITY), 20)
})

test('stepUp moves by the niceRound step of the current value', () => {
  assert.equal(stepUp(180), 190)
  assert.equal(stepUp(20), 25)
  assert.equal(stepUp(95), 100)
  assert.equal(stepUp(100), 110)
  assert.equal(stepUp(990), 1000)
  assert.equal(stepUp(1000), 1050)
  assert.equal(stepUp(183), 190) // a typed value snaps to the next step
  assert.equal(stepUp(100_000), 100_000)
})

test('stepDown mirrors stepUp and never goes under $20', () => {
  assert.equal(stepDown(190), 180)
  assert.equal(stepDown(100), 95)
  assert.equal(stepDown(1000), 990)
  assert.equal(stepDown(1050), 1000)
  assert.equal(stepDown(187), 180)
  assert.equal(stepDown(25), 20)
  assert.equal(stepDown(20), 20)
})

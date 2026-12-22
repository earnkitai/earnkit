import { test } from 'node:test'
import assert from 'node:assert/strict'
import { noAnswerLine, statusOf } from './status'
import type { BookingState } from './machine'

const ALL: BookingState[] = ['requested', 'countered', 'accepted', 'funded', 'live', 'flagged', 'released', 'declined', 'expired', 'lapsed', 'cancelled', 'missed', 'refunded']
const LABELS = ['Requested', 'Accepted', 'Locked', 'Live', 'Paid', 'Refunded', 'Flagged', 'Closed']

test('every state maps to exactly one label', () => {
  for (const s of ALL) {
    const st = statusOf(s)
    assert.equal(LABELS.filter((l) => l === st.label).length, 1, s)
    assert.ok([0, 1, 2, 3, 4].includes(st.step), s)
    assert.ok(['none', 'held', 'paid', 'refunded'].includes(st.money), s)
  }
})

test('the mapping follows the brief', () => {
  assert.equal(statusOf('requested').label, 'Requested')
  assert.equal(statusOf('countered').label, 'Requested')
  assert.equal(statusOf('accepted').label, 'Accepted')
  assert.equal(statusOf('accepted').money, 'none')
  assert.deepEqual(statusOf('funded'), { label: 'Locked', step: 2, money: 'held' })
  assert.equal(statusOf('live').label, 'Live')
  assert.equal(statusOf('flagged').label, 'Flagged')
  assert.deepEqual(statusOf('released'), { label: 'Paid', step: 4, money: 'paid' })
  for (const s of ['declined', 'expired', 'lapsed', 'cancelled'] as const) assert.deepEqual([statusOf(s).label, statusOf(s).money], ['Closed', 'none'], s)
  for (const s of ['missed', 'refunded'] as const) assert.deepEqual([statusOf(s).label, statusOf(s).money], ['Refunded', 'refunded'], s)
})

test('no label contains an em dash', () => {
  for (const s of ALL) assert.ok(!statusOf(s).label.includes('\u2014'), s)
})

test('an expired request names its own reply window: 7 days for an offer to someone not on EarnKit, else 72 hours', () => {
  assert.equal(noAnswerLine(false, null), 'There was no answer in 72 hours. Nothing was charged.')
  assert.equal(noAnswerLine(true, null), 'There was no answer in 7 days. Nothing was charged.')
  assert.equal(noAnswerLine(false, 'Maya'), "Maya didn't answer in 72 hours. Nothing was charged.")
  assert.equal(noAnswerLine(true, 'Maya'), "Maya didn't answer in 7 days. Nothing was charged.")
})

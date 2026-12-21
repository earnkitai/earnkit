import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOTIFY_KINDS, noticeLine, type NoticeBooking } from './templates'

const D = 24 * 3600_000
const T = new Date('2026-12-21T12:00:00Z')

const booking = (over: Partial<NoticeBooking> = {}): NoticeBooking => ({
  format: 'video',
  state: 'funded',
  priceCents: 54000,
  totalCents: 59400,
  replyBy: new Date(T.getTime() + 2 * D),
  dueAt: new Date(T.getTime() + 10 * D),
  flagBy: null,
  change: null,
  ...over,
})
const ctx = (over: Partial<NoticeBooking> = {}) => ({ booking: booking(over), founder: 'Draftbase', creator: 'Maya' })

// Em dash, en dash, and anything in the emoji and pictograph ranges.
const BANNED = /[\u2013\u2014\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u

test('booked: the brief example, word for word', () => {
  assert.deepEqual(noticeLine('booked', ctx()), { to: 'creator', line: 'Draftbase booked you for a video. $540, funded.' })
})

test('every kind has one short line with money in it, no em dash or emoji', () => {
  const states: Record<string, Partial<NoticeBooking>> = {
    accepted: { state: 'accepted' },
    change: { state: 'change_requested', change: { dueAt: new Date(T.getTime() + 12 * D).toISOString(), priceCents: null, totalCents: null, answer: null } },
    change_answered: { state: 'funded', change: { dueAt: new Date(T.getTime() + 12 * D).toISOString(), priceCents: null, totalCents: null, answer: 'approved' } },
    declined: { state: 'declined' },
    live: { state: 'live', flagBy: new Date(T.getTime() + 2 * D) },
    released: { state: 'released' },
    refunded: { state: 'refunded' },
    flagged_owner: { state: 'flagged' },
  }
  for (const kind of NOTIFY_KINDS) {
    const n = noticeLine(kind, ctx(states[kind] ?? {}))
    assert.ok(n.line.length > 0 && n.line.length <= 80, `${kind}: ${n.line}`)
    assert.match(n.line, /\$\d/, kind)
    assert.doesNotMatch(n.line, BANNED, kind)
    assert.ok(['creator', 'founder', 'owner'].includes(n.to), kind)
  }
})

test('money first where the line is about money moving', () => {
  assert.equal(noticeLine('released', ctx({ state: 'released' })).line, '$540 is yours. Paid in USDC on Base.')
  assert.equal(noticeLine('accepted', ctx({ state: 'accepted' })).line, '$594 held. Maya accepted your video, live by Dec 31.')
  assert.equal(noticeLine('declined', ctx({ state: 'declined' })).line, '$594 back to you. Maya declined the video.')
  assert.equal(noticeLine('live', ctx({ state: 'live', flagBy: new Date(T.getTime() + 2 * D) })).line, '$540 to Maya on Dec 23. The video is live.')
  assert.deepEqual(noticeLine('flagged_owner', ctx({ state: 'flagged' })), { to: 'owner', line: '$594 on hold. Draftbase flagged the video by Maya.' })
})

test('refunded says why, by the state the money came back from', () => {
  assert.equal(noticeLine('refunded', ctx({ state: 'refunded' })).line, '$594 back to you, after a review.')
  assert.equal(noticeLine('refunded', ctx({ state: 'expired' })).line, "$594 back to you. Maya didn't answer in time.")
  assert.equal(noticeLine('refunded', ctx({ state: 'missed' })).line, '$594 back to you. The due date passed.')
  assert.equal(noticeLine('refunded', ctx({ state: 'cancelled' })).line, '$594 back to you. The change was not approved.')
})

test('a change and its answer', () => {
  const asked = { dueAt: new Date(T.getTime() + 12 * D).toISOString(), priceCents: 60000, totalCents: 66000, answer: null }
  assert.deepEqual(noticeLine('change', ctx({ state: 'change_requested', change: asked })), { to: 'founder', line: '$660 instead of $594. Maya wants a change. Answer by Dec 23.' })
  const plain = { ...asked, priceCents: null, totalCents: null }
  assert.equal(noticeLine('change', ctx({ state: 'change_requested', change: plain })).line, '$594 held. Maya wants a new date. Answer by Dec 23.')
  assert.deepEqual(noticeLine('change_answered', ctx({ state: 'funded', change: { ...plain, answer: 'approved' } })), { to: 'creator', line: '$540 video: Draftbase approved your change.' })
  assert.equal(noticeLine('change_answered', ctx({ state: 'cancelled', change: { ...plain, answer: 'cancelled' } })).line, '$594 back to Draftbase. They did not take the change.')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOTICE_KINDS, bellLine, displayName, noticeCopy, type NoticeBooking, type NoticeKind } from './copy'

const D = 24 * 3600_000
const T = new Date('2026-12-21T12:00:00Z')

const booking = (over: Partial<NoticeBooking> = {}): NoticeBooking => ({
  code: 'abcd2345ef',
  format: 'video',
  state: 'funded',
  brief: 'Show how Draftbase turns a messy idea into a launch post in one minute.',
  priceCents: 54000,
  totalCents: 59400,
  replyBy: new Date(T.getTime() + D),
  dueAt: new Date(T.getTime() + 10 * D),
  flagBy: null,
  change: null,
  ...over,
})
const people = { founder: { name: 'Draftbase', handle: 'draftbase' }, creator: { name: 'Maya', handle: 'maya_builds' } }
const ctx = (over: Partial<NoticeBooking> = {}) => ({ booking: booking(over), ...people })

// Em dash, en dash, and anything in the emoji and pictograph ranges.
const BANNED = /[\u2013\u2014\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u

/** One booking state per kind that makes sense for it. */
const STATE: Record<NoticeKind, Partial<NoticeBooking>> = {
  booked: { state: 'funded' },
  accepted: { state: 'accepted' },
  change: { state: 'change_requested', change: { dueAt: new Date(T.getTime() + 12 * D).toISOString(), priceCents: 60000, totalCents: 66000, answer: null } },
  change_answered: { state: 'funded', change: { dueAt: new Date(T.getTime() + 12 * D).toISOString(), priceCents: null, totalCents: null, answer: 'approved' } },
  declined: { state: 'declined' },
  live: { state: 'live', flagBy: new Date(T.getTime() + 2 * D) },
  released: { state: 'released' },
  refunded: { state: 'refunded' },
  expired: { state: 'expired' },
  flagged_owner: { state: 'flagged' },
  reminder: { state: 'funded' },
  owner_alert: { state: 'live' },
}

test('every kind has a subject, a headline, a money line and the one CTA, with no em dash or emoji', () => {
  for (const kind of NOTICE_KINDS) {
    const n = noticeCopy(kind, ctx(STATE[kind]))
    assert.equal(n.kind, kind)
    for (const s of [n.subject, n.headline, n.money, n.amount, n.note ?? '', n.cta, ...n.details.flat()]) assert.doesNotMatch(s, BANNED, `${kind}: ${s}`)
    assert.ok(n.subject.length > 0 && n.subject.length <= 70, `${kind} subject: ${n.subject}`)
    assert.ok(n.headline.length > 0 && n.headline.length <= 60, `${kind} headline: ${n.headline}`)
    assert.match(n.money, /\$\d/, kind)
    assert.match(n.amount, /^\$[\d,.]+$/, kind)
    assert.equal(n.cta, n.to === 'owner' ? 'Open admin' : 'Open booking', kind)
    assert.match(n.path, n.to === 'owner' ? /^\/admin$/ : /^\/b\/abcd2345ef$/, kind)
    assert.ok(['creator', 'founder', 'owner'].includes(n.to), kind)
  }
})

test('subjects are money first: the first thing after the label is the dollar amount', () => {
  for (const kind of NOTICE_KINDS) {
    const s = noticeCopy(kind, ctx(STATE[kind])).subject
    assert.match(s, /^(\$\d|[A-Z][a-z ]+: \$\d)/, `${kind}: ${s}`)
  }
})

test('booked: the brief example, word for word', () => {
  const n = noticeCopy('booked', ctx())
  assert.equal(n.to, 'creator')
  assert.equal(n.subject, 'Booked: $540 video from Draftbase')
  assert.equal(n.money, '$540 for a video')
  assert.equal(n.headline, 'Draftbase booked you')
  assert.equal(n.note, 'Reply by Dec 22 or it returns to Draftbase.')
  assert.equal(bellLine(n), 'Draftbase booked you · $540')
  assert.deepEqual(n.details, [
    ['Founder', 'Draftbase'],
    ['Format', 'Video'],
    ['Due', 'Dec 31'],
    ['Brief', 'Show how Draftbase turns a messy idea into a launch post in one minute.'],
  ])
})

test('the brief is cut to 200 characters in the details card', () => {
  const n = noticeCopy('booked', ctx({ brief: 'x'.repeat(260) }))
  const brief = n.details.find(([k]) => k === 'Brief')![1]
  assert.equal(brief.length, 200)
  assert.ok(brief.endsWith('...'))
})

test('who each kind is for, and the founder side shows the creator', () => {
  const to = Object.fromEntries(NOTICE_KINDS.map((k) => [k, noticeCopy(k, ctx(STATE[k])).to]))
  assert.deepEqual(to, {
    booked: 'creator',
    accepted: 'founder',
    change: 'founder',
    change_answered: 'creator',
    declined: 'founder',
    live: 'founder',
    released: 'creator',
    refunded: 'founder',
    expired: 'founder',
    flagged_owner: 'owner',
    reminder: 'creator',
    owner_alert: 'owner',
  })
  assert.deepEqual(noticeCopy('accepted', ctx(STATE.accepted)).details[0], ['Creator', 'Maya'])
})

test('money first lines for the money moves', () => {
  assert.equal(noticeCopy('accepted', ctx(STATE.accepted)).subject, 'Accepted: $594 video with Maya')
  assert.equal(noticeCopy('declined', ctx(STATE.declined)).subject, 'Declined: $594 back to you')
  assert.equal(noticeCopy('declined', ctx(STATE.declined)).headline, 'Maya declined your video')
  const paid = noticeCopy('released', ctx(STATE.released))
  assert.equal(paid.subject, 'Paid: $540 from Draftbase')
  assert.equal(paid.money, '$540 is yours')
  assert.equal(paid.paid, true)
  assert.equal(noticeCopy('booked', ctx()).paid, false)
  assert.equal(noticeCopy('live', ctx(STATE.live)).note, '$540 goes to Maya on Dec 23. Flag a problem before then.')
  assert.equal(noticeCopy('change', ctx(STATE.change)).money, '$660 instead of $594')
})

test('expired (M-6): the ruling copy, money back, and why', () => {
  const n = noticeCopy('expired', ctx({ state: 'expired' }))
  assert.equal(n.headline, 'Booking abcd2345ef expired. Your money is back.')
  assert.equal(n.subject, 'Expired: $594 back to you')
  assert.equal(n.money, '$594 back to you')
  assert.equal(n.note, "Maya didn't answer in time.")
  assert.equal(noticeCopy('expired', ctx({ state: 'missed' })).note, 'The video was not posted by the due date.')
  assert.equal(noticeCopy('expired', ctx({ state: 'cancelled' })).note, 'The change was not answered in time.')
})

test('reminders: reply, answer a change, post', () => {
  const reply = noticeCopy('reminder', ctx({ state: 'requested' }))
  assert.equal(reply.to, 'creator')
  assert.equal(reply.subject, '$540 video from Draftbase: reply by Dec 22')
  assert.equal(reply.note, 'Reply by Dec 22 or it returns to Draftbase.')
  const answer = noticeCopy('reminder', ctx({ state: 'change_requested', replyBy: new Date(T.getTime() + D) }))
  assert.equal(answer.to, 'founder')
  assert.equal(answer.subject, "$594 held: answer Maya's change by Dec 22")
  const post = noticeCopy('reminder', ctx({ state: 'funded', dueAt: new Date(T.getTime() + D) }))
  assert.equal(post.to, 'creator')
  assert.equal(post.subject, '$540 video for Draftbase: post by Dec 22')
  assert.equal(post.note, 'Post by Dec 22 or it returns to Draftbase.')
})

test('r1: display names lose emoji and em or en dashes; nothing left falls back to @handle', () => {
  assert.equal(displayName('Draftbase \u{1F680}', 'draftbase'), 'Draftbase')
  assert.equal(displayName('Maya \u2014 builds \u2013 AI', 'maya'), 'Maya builds AI')
  assert.equal(displayName('\u{1F468}\u200D\u{1F4BB} Sam\uFE0F \u2764\uFE0F', 'sam'), 'Sam')
  assert.equal(displayName('\u{1F680}\u{1F680} \u2014', 'rocket_guy'), '@rocket_guy')
  assert.equal(displayName('', 'x_y'), '@x_y')
  assert.equal(displayName('Ana-Lima', 'ana'), 'Ana-Lima')
  const n = noticeCopy('booked', { booking: booking(), founder: { name: displayName('\u{1F525}', 'draftbase'), handle: 'draftbase' }, creator: { name: 'Maya', handle: 'maya' } })
  assert.equal(n.subject, 'Booked: $540 video from @draftbase')
  assert.equal(n.headline, '@draftbase booked you')
})

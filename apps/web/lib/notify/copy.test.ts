import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOTICE_KINDS, NOTIFY_KINDS, bellLine, displayName, noticeCopy, type NoticeBooking, type NoticeKind } from './copy'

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
  acceptedAt: null,
  preferredAt: new Date(T.getTime() + 9 * D),
  counter: null,
  ...over,
})
const people = { founder: { name: 'Draftbase', handle: 'draftbase' }, creator: { name: 'Maya', handle: 'maya' } }
const ctx = (over: Partial<NoticeBooking> = {}) => ({ booking: booking(over), ...people })

// Em dash, en dash, and anything in the emoji and pictograph ranges.
const BANNED = /[\u2013\u2014\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u

const COUNTER = { priceCents: 45000, dueAt: new Date(T.getTime() + 9 * D).toISOString(), note: null, at: T.toISOString(), answer: null } as const
/** One booking state per kind that makes sense for it. */
const STATE: Record<NoticeKind, Partial<NoticeBooking>> = {
  requested: { state: 'requested' },
  countered: { state: 'countered', counter: COUNTER },
  accepted: { state: 'accepted', acceptedAt: T },
  declined: { state: 'declined' },
  expired: { state: 'expired' },
  lapsed: { state: 'lapsed', acceptedAt: T },
  cancelled: { state: 'cancelled' },
  locked: { state: 'funded' },
  live: { state: 'live', flagBy: new Date(T.getTime() + 2 * D) },
  paid: { state: 'released' },
  refunded: { state: 'refunded' },
  flagged_owner: { state: 'flagged' },
  locked_on_yes: { state: 'funded' },
  reminder: { state: 'requested' },
  owner_alert: { state: 'live' },
}

test('the kinds: the v7.2 list, with the v7.1 words gone', () => {
  assert.deepEqual([...NOTIFY_KINDS], ['requested', 'countered', 'accepted', 'declined', 'expired', 'lapsed', 'cancelled', 'locked', 'live', 'paid', 'refunded', 'flagged_owner', 'locked_on_yes'])
  assert.deepEqual([...NOTICE_KINDS], [...NOTIFY_KINDS, 'reminder', 'owner_alert'])
  for (const gone of ['booked', 'change', 'change_answered', 'released']) assert.ok(!(NOTICE_KINDS as readonly string[]).includes(gone), gone)
})

test('every kind and audience has a subject, a headline, a money line and the one CTA, with no em dash or emoji', () => {
  for (const kind of NOTICE_KINDS) {
    for (const to of kind === 'lapsed' || kind === 'paid' || kind === 'refunded' ? (['creator', 'founder'] as const) : [undefined]) {
      const n = noticeCopy(kind, ctx(STATE[kind]), to)
      assert.equal(n.kind, kind)
      for (const s of [n.subject, n.headline, n.money, n.amount, n.note ?? '', n.cta, ...n.details.flat()]) assert.doesNotMatch(s, BANNED, `${kind}: ${s}`)
      assert.ok(n.subject.length > 0 && n.subject.length <= 70, `${kind} subject: ${n.subject}`)
      assert.ok(n.headline.length > 0 && n.headline.length <= 60, `${kind} headline: ${n.headline}`)
      assert.match(n.money, /\$\d/, kind)
      assert.match(n.amount, /^\$[\d,.]+$/, kind)
      assert.equal(n.cta, n.to === 'owner' ? 'Open admin' : 'Open booking', kind)
      assert.match(n.path, n.to === 'owner' ? /^\/admin$/ : /^\/b\/abcd2345ef$/, kind)
      if (to) assert.equal(n.to, to)
    }
  }
})

test('subjects carry the dollar amount, except the three the brief fixes word for word', () => {
  for (const kind of NOTICE_KINDS) {
    const s = noticeCopy(kind, ctx(STATE[kind])).subject
    assert.match(s, /\$\d/, `${kind}: ${s}`)
    if (kind !== 'accepted' && kind !== 'locked_on_yes') assert.match(s, /^(\$\d|[A-Z][a-z ]+: \$\d)/, `${kind}: ${s}`)
  }
})

test('requested: the brief example, word for word', () => {
  const n = noticeCopy('requested', ctx({ state: 'requested', replyBy: new Date('2026-12-24T12:00:00Z') }))
  assert.equal(n.to, 'creator')
  assert.equal(n.subject, 'Request: $540 video from Draftbase')
  assert.equal(n.headline, 'Draftbase wants a video')
  assert.equal(n.note, 'Answer by Dec 24.')
  assert.equal(bellLine(n), 'Draftbase wants a video · $540')
  assert.deepEqual(n.details.map(([k]) => k), ['Founder', 'Format', 'Due', 'Brief'])
})

test('countered: the counter price and date, to the founder', () => {
  const n = noticeCopy('countered', ctx(STATE.countered))
  assert.equal(n.to, 'founder')
  assert.equal(n.subject, 'Counter: $450 from @maya')
  assert.equal(n.headline, '@maya suggests $450 by Dec 30')
  assert.equal(n.amount, '$450')
  assert.equal(n.note, 'Answer by Dec 22.')
  // A date-only counter keeps the price.
  const d = noticeCopy('countered', ctx({ state: 'countered', counter: { ...COUNTER, priceCents: null } }))
  assert.equal(d.subject, 'Counter: $540 from @maya')
})

test('accepted: the brief words, and never money held or locked (M3: the founder has not paid yet)', () => {
  const n = noticeCopy('accepted', ctx({ ...STATE.accepted, replyBy: new Date('2026-12-26T12:00:00Z') }))
  assert.equal(n.to, 'founder')
  assert.equal(n.subject, '@maya said yes. Pay $594 to lock it.')
  assert.equal(n.note, 'Pay by Dec 26 or the request closes.')
  assert.equal(bellLine(n), '@maya said yes. Pay $594 to lock it. · $594')
  const unpaid: [NoticeKind, Partial<NoticeBooking>][] = [
    ['accepted', STATE.accepted],
    ['countered', STATE.countered],
    ['requested', STATE.requested],
    ['reminder', { state: 'accepted', acceptedAt: T }],
    ['reminder', STATE.countered],
    ['reminder', STATE.requested],
  ]
  for (const [kind, over] of unpaid) {
    const m = noticeCopy(kind, ctx(over))
    for (const s of [m.subject, m.headline, m.money, m.note ?? '']) assert.doesNotMatch(s, /\b(held|hold|locked|escrow)\b/i, `${kind}/${over.state}: ${s}`)
  }
})

test('lapsed: both sides, no payment in 48h', () => {
  const f = noticeCopy('lapsed', ctx(STATE.lapsed), 'founder')
  assert.equal(f.headline, 'Request closed. No payment in 48h.')
  const c = noticeCopy('lapsed', ctx(STATE.lapsed), 'creator')
  assert.equal(c.headline, "Draftbase didn't pay. Nothing to do.")
  // A counter nobody answered is a different reason.
  const none = noticeCopy('lapsed', ctx({ state: 'lapsed', counter: COUNTER }), 'founder')
  assert.equal(none.headline, 'Request closed. No answer in 48h.')
  // The money shown is what the countered price would have cost, not the original total.
  assert.equal(none.money, "$495 not charged")
})

test('locked, paid and refunded: the brief words', () => {
  const l = noticeCopy('locked', ctx({ ...STATE.locked, dueAt: new Date('2026-12-30T12:00:00Z') }))
  assert.equal(l.to, 'creator')
  assert.equal(l.subject, '$540 locked. Post by Dec 30.')
  const pc = noticeCopy('paid', ctx(STATE.paid), 'creator')
  assert.equal(pc.money, '$540 is yours')
  assert.equal(pc.paid, true)
  const pf = noticeCopy('paid', ctx(STATE.paid), 'founder')
  assert.equal(pf.headline, "Paid. @maya's post stayed up.")
  assert.equal(noticeCopy('paid', ctx(STATE.paid)).to, 'creator')
  const rf = noticeCopy('refunded', ctx(STATE.refunded), 'founder')
  assert.equal(rf.money, '$594 is back with you')
  const rc = noticeCopy('refunded', ctx(STATE.refunded), 'creator')
  assert.equal(rc.headline, 'Refunded to Draftbase.')
  assert.equal(noticeCopy('live', ctx(STATE.live)).note, '$540 goes to Maya on Dec 23. Flag a problem before then.')
})

test('locked_on_yes: the founder hears the yes and the locked total at once (v7.3 lock it on yes)', () => {
  const n = noticeCopy('locked_on_yes', ctx({ state: 'funded', dueAt: new Date('2026-12-30T12:00:00Z') }))
  assert.equal(n.to, 'founder')
  assert.equal(n.subject, '@maya said yes. $594 is locked.')
  assert.equal(n.note, '@maya posts by Dec 30.')
  assert.equal(n.amount, '$594')
  assert.equal(n.path, '/b/abcd2345ef')
})

test('declined, expired and cancelled: no money moved, and the words say so', () => {
  const d = noticeCopy('declined', ctx(STATE.declined))
  assert.equal(d.to, 'founder')
  assert.equal(d.headline, '@maya declined your video')
  assert.equal(d.note, 'Nothing was charged.')
  const e = noticeCopy('expired', ctx(STATE.expired))
  assert.equal(e.to, 'founder')
  assert.equal(e.headline, "@maya didn't answer in time")
  assert.equal(e.note, 'Nothing was charged.')
  const w = noticeCopy('cancelled', ctx(STATE.cancelled))
  assert.equal(w.to, 'creator')
  assert.equal(w.headline, 'Draftbase withdrew the request')
  const r = noticeCopy('cancelled', ctx({ state: 'cancelled', counter: { ...COUNTER, answer: 'refused' } }))
  assert.equal(r.headline, 'Draftbase passed on your counter')
})

test('reminders: reply, answer a counter, pay, post', () => {
  const reply = noticeCopy('reminder', ctx({ state: 'requested' }))
  assert.equal(reply.to, 'creator')
  assert.equal(reply.subject, '$540 video from Draftbase: reply by Dec 22')
  assert.equal(reply.note, 'Reply by Dec 22 or it closes.')
  const answer = noticeCopy('reminder', ctx({ state: 'countered', counter: COUNTER }))
  assert.equal(answer.to, 'founder')
  assert.equal(answer.subject, '$450 counter from @maya: answer by Dec 22')
  const pay = noticeCopy('reminder', ctx({ state: 'accepted', acceptedAt: T }))
  assert.equal(pay.to, 'founder')
  assert.equal(pay.subject, '$594 to lock your video: pay by Dec 22')
  assert.equal(pay.note, 'Pay by Dec 22 or the request closes.')
  const post = noticeCopy('reminder', ctx({ state: 'funded', dueAt: new Date(T.getTime() + D) }))
  assert.equal(post.to, 'creator')
  assert.equal(post.subject, '$540 video for Draftbase: post by Dec 22')
  assert.equal(post.note, 'Post by Dec 22 or it returns to Draftbase.')
})

test('the brief is cut to 200 characters in the details card', () => {
  const n = noticeCopy('requested', ctx({ brief: 'x'.repeat(260) }))
  const brief = n.details.find(([k]) => k === 'Brief')![1]
  assert.equal(brief.length, 200)
  assert.ok(brief.endsWith('...'))
})

test('r1: display names lose emoji and em or en dashes; nothing left falls back to @handle', () => {
  assert.equal(displayName('Draftbase \u{1F680}', 'draftbase'), 'Draftbase')
  assert.equal(displayName('Maya \u2014 builds \u2013 AI', 'maya'), 'Maya builds AI')
  assert.equal(displayName('\u{1F468}\u200D\u{1F4BB} Sam\uFE0F \u2764\uFE0F', 'sam'), 'Sam')
  assert.equal(displayName('\u{1F680}\u{1F680} \u2014', 'rocket_guy'), '@rocket_guy')
  assert.equal(displayName('', 'x_y'), '@x_y')
  assert.equal(displayName('Ana-Lima', 'ana'), 'Ana-Lima')
  const n = noticeCopy('requested', { booking: booking(), founder: { name: displayName('\u{1F525}', 'draftbase'), handle: 'draftbase' }, creator: { name: 'Maya', handle: 'maya' } })
  assert.equal(n.subject, 'Request: $540 video from @draftbase')
  assert.equal(n.headline, '@draftbase wants a video')
})

test('M-1: an automatic refund (post gone at payout, no flag) never says "review"; a flagged one does', () => {
  const gone = { state: 'refunded', flagReason: null, postGoneAt: T }
  for (const to of ['founder', 'creator'] as const) {
    const n = noticeCopy('refunded', ctx(gone), to)
    assert.match(n.note!, /^The post was gone at payout\./)
    assert.doesNotMatch(n.note!, /review/i)
  }
  assert.match(noticeCopy('refunded', ctx({ state: 'refunded', flagReason: 'deleted', postGoneAt: T }), 'founder').note!, /^After a review\./)
  assert.match(noticeCopy('refunded', ctx({ state: 'refunded' }), 'founder').note!, /^After a review\./)
})

test('I-2: accepted and its reminder say the pay total when given (free first booking: $540, not $594)', () => {
  const free = { state: 'accepted', acceptedAt: T, payTotalCents: 54000 }
  assert.equal(noticeCopy('accepted', ctx(free)).subject, '@maya said yes. Pay $540 to lock it.')
  assert.equal(noticeCopy('accepted', ctx(free)).amount, '$540')
  assert.match(noticeCopy('reminder', ctx(free)).subject, /^\$540 to lock your video: pay by /)
  const paid = { state: 'accepted', acceptedAt: T, payTotalCents: 59400 }
  assert.equal(noticeCopy('accepted', ctx(paid)).subject, '@maya said yes. Pay $594 to lock it.')
})

test('v7.4: a quote post is named in full in every notice, never a bare quote', () => {
  for (const kind of NOTICE_KINDS) {
    for (const to of ['creator', 'founder'] as const) {
      const n = noticeCopy(kind, ctx({ ...STATE[kind], format: 'quote' }), to)
      const words = [n.subject, n.money, n.headline, n.note ?? '', ...n.details.flat()].join(' | ')
      assert.doesNotMatch(words, /\bquote\b(?! post)/i, `${kind}: ${words}`)
    }
  }
  assert.equal(noticeCopy('requested', ctx({ state: 'requested', format: 'quote', priceCents: 9000 })).subject, 'Request: $90 quote post from Draftbase')
})

test('owner alert: a payout the re-read refused says why, and says no chain write is stuck', () => {
  const n = noticeCopy('owner_alert', ctx({ state: 'live', payoutBlocked: "That isn't a quote of the post they asked for." }))
  assert.equal(n.headline, 'A payout is waiting on the post')
  assert.match(n.note!, /^That isn't a quote of the post they asked for\. It pays by itself if the post is right again\./)
  assert.doesNotMatch(n.note!, /stuck/)
  assert.match(noticeCopy('owner_alert', ctx({ state: 'live' })).note!, /A chain write is stuck/)
})

test("owner alert for a call's dispute: decide by when, what happens otherwise, and how many days are left", () => {
  const by = new Date('2027-01-09T14:05:00Z')
  const first = noticeCopy('owner_alert', ctx({ format: 'call', state: 'flagged', ownerTurn: { days: 0, by } }))
  assert.match(first.subject, /^\$\d+ call \S+ needs your decision$/)
  assert.match(first.note!, /by .*Jan.* 14:05 UTC\. After that .+ is refunded in full\.$/)
  assert.match(noticeCopy('owner_alert', ctx({ format: 'call', state: 'flagged', ownerTurn: { days: 3, by } })).subject, /^4 days left: /)
  assert.match(noticeCopy('owner_alert', ctx({ format: 'call', state: 'flagged', ownerTurn: { days: 6, by } })).subject, /^1 day left: /)
  for (const days of [0, 3, 5, 6]) {
    const n = noticeCopy('owner_alert', ctx({ format: 'call', state: 'flagged', ownerTurn: { days, by } }))
    assert.ok(n.subject.length <= 70)
    for (const x of [n.subject, n.headline, n.money, n.note!]) assert.doesNotMatch(x, BANNED)
  }
})

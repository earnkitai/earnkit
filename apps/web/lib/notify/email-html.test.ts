import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOTICE_KINDS, noticeCopy, type NoticeBooking, type NoticeKind } from './copy'
import { EMAIL_FROM, renderEmail } from './email-html'

const D = 24 * 3600_000
const T = new Date('2026-12-21T12:00:00Z')
const booking = (over: Partial<NoticeBooking> = {}): NoticeBooking => ({
  code: 'abcd2345ef',
  format: 'video',
  state: 'funded',
  brief: 'Show <b>how</b> Draftbase & friends ship "fast".',
  priceCents: 54000,
  totalCents: 59400,
  replyBy: new Date(T.getTime() + D),
  dueAt: new Date(T.getTime() + 10 * D),
  flagBy: new Date(T.getTime() + 2 * D),
  change: null,
  ...over,
})
const ctx = (over: Partial<NoticeBooking> = {}) => ({ booking: booking(over), founder: { name: 'Draftbase', handle: 'draftbase' }, creator: { name: 'Maya', handle: 'maya_builds' } })
const OFF = 'https://earnkit.com/email/off?u=fx-maya&t=tok123'
const BANNED = /[\u2013\u2014\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u
const STATE: Partial<Record<NoticeKind, Partial<NoticeBooking>>> = {
  change: { state: 'change_requested', change: { dueAt: new Date(T.getTime() + 12 * D).toISOString(), priceCents: null, totalCents: null, answer: null } },
  change_answered: { change: { dueAt: new Date(T.getTime() + 12 * D).toISOString(), priceCents: null, totalCents: null, answer: 'approved' } },
  expired: { state: 'expired' },
}

test('from EarnKit <bookings@earnkit.com>, with List-Unsubscribe headers for one-click', () => {
  assert.equal(EMAIL_FROM, 'EarnKit <bookings@earnkit.com>')
  const m = renderEmail(noticeCopy('booked', ctx()), { handle: 'maya_builds', offUrl: OFF })
  assert.equal(m.subject, 'Booked: $540 video from Draftbase')
  assert.equal(m.headers['List-Unsubscribe'], `<${OFF}>`)
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click')
})

test('every kind: only the logo image, every href on https://earnkit.com, no em dash or emoji', () => {
  for (const kind of NOTICE_KINDS) {
    const n = noticeCopy(kind, ctx(STATE[kind]))
    const m = renderEmail(n, n.to === 'owner' ? { handle: null, offUrl: null } : { handle: 'maya_builds', offUrl: OFF })
    const imgs = [...m.html.matchAll(/<img\b[^>]*>/g)].map((x) => x[0])
    assert.equal(imgs.length, 1, kind)
    assert.match(imgs[0], /src="https:\/\/earnkit\.com\/brand\/earnkit-wordmark-ink-512\.png"/)
    const hrefs = [...m.html.matchAll(/href="([^"]*)"/g)].map((x) => x[1])
    assert.ok(hrefs.length >= 2, kind)
    for (const h of hrefs) assert.ok(h.startsWith('https://earnkit.com'), `${kind}: ${h}`)
    assert.doesNotMatch(m.html, BANNED, kind)
    assert.doesNotMatch(m.text, BANNED, kind)
    assert.doesNotMatch(m.html, /<script|<link |@import|fonts\.googleapis/i, kind)
    assert.match(m.html, /width="600"/)
  }
})

test('the HTML: money line, headline, details card, one black pill, the muted line and the footer', () => {
  const m = renderEmail(noticeCopy('booked', ctx()), { handle: 'maya_builds', offUrl: OFF })
  for (const s of ['$540 for a video', 'Draftbase booked you', 'Founder', 'Format', 'Due', 'Brief', 'Reply by Dec 22 or it returns to Draftbase.', "You get this because you're on EarnKit as @maya_builds.", 'Turn off booking emails', 'EarnKit · earnkit.com'])
    assert.ok(m.html.includes(s.replace(/'/g, '&#39;').replace(/&(?!#)/g, '&amp;')) || m.html.includes(s), s)
  const ctas = [...m.html.matchAll(/>Open booking</g)]
  assert.equal(ctas.length, 1)
  assert.match(m.html, /href="https:\/\/earnkit\.com\/b\/abcd2345ef"[^>]*background:#0F1115|background:#0F1115[^>]*href="https:\/\/earnkit\.com\/b\/abcd2345ef"/)
  assert.ok(m.html.includes(`href="${OFF.replace(/&/g, '&amp;')}"`))
  // User text is escaped.
  assert.ok(m.html.includes('Show &lt;b&gt;how&lt;/b&gt; Draftbase &amp; friends ship &quot;fast&quot;.'))
  assert.ok(!m.html.includes('<b>how</b>'))
  // Fonts fall back to Helvetica, no web font needed.
  assert.match(m.html, /Unbounded,Helvetica,Arial,sans-serif/)
})

test('paid uses the green tick colour', () => {
  const m = renderEmail(noticeCopy('released', ctx({ state: 'released' })), { handle: 'maya_builds', offUrl: OFF })
  assert.match(m.html, /#1F9D55/)
  assert.doesNotMatch(renderEmail(noticeCopy('booked', ctx()), { handle: 'maya_builds', offUrl: OFF }).html, /#1F9D55/)
})

test('the text part has the same facts', () => {
  for (const kind of NOTICE_KINDS) {
    const n = noticeCopy(kind, ctx(STATE[kind]))
    const m = renderEmail(n, n.to === 'owner' ? { handle: null, offUrl: null } : { handle: 'maya_builds', offUrl: OFF })
    for (const s of [n.money, n.headline, n.note ?? '', `https://earnkit.com${n.path}`, ...n.details.map(([k, v]) => `${k}: ${v}`)]) assert.ok(m.text.includes(s), `${kind}: ${s}`)
    if (n.to !== 'owner') {
      assert.ok(m.text.includes(`Turn off booking emails: ${OFF}`), kind)
      assert.ok(m.text.includes("You get this because you're on EarnKit as @maya_builds."), kind)
    }
  }
})

test("the owner's email has no turn-off link and says why it came", () => {
  const m = renderEmail(noticeCopy('owner_alert', ctx({ state: 'live' })), { handle: null, offUrl: null })
  assert.equal(m.headers['List-Unsubscribe'], undefined)
  assert.ok(m.text.includes("You get this because you're the EarnKit owner."))
  assert.ok(!m.html.includes('Turn off booking emails'))
})

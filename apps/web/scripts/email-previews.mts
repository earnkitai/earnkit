/**
 * Writes a rendered preview of every notification email to shots/v72-email-<kind>.html (Tasks 9 and 7), with
 * sample data, and screenshots each at 600px and 375px wide (shots/v72-email-<kind>-600.png, -375.png).
 * Run: pnpm --filter web exec tsx scripts/email-previews.mts
 */
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { BOTH_KINDS, NOTICE_KINDS, noticeCopy, type NoticeBooking, type NoticeKind } from '../lib/notify/copy'
import { renderEmail } from '../lib/notify/email-html'

const SHOTS = join(dirname(fileURLToPath(import.meta.url)), '../../../shots')
const D = 24 * 3600_000
const T = new Date('2026-12-21T12:00:00Z')
const base: NoticeBooking = {
  code: 'k7mq2xw4ta',
  format: 'video',
  state: 'funded',
  brief: 'Show how Draftbase turns a messy idea into a launch post in one minute. Keep it honest: one real draft, start to finish, and say what you would change.',
  priceCents: 54000,
  totalCents: 59400,
  replyBy: new Date(T.getTime() + D),
  dueAt: new Date(T.getTime() + 10 * D),
  flagBy: new Date(T.getTime() + 2 * D),
  acceptedAt: new Date(T.getTime() - D),
  preferredAt: new Date(T.getTime() + 9 * D),
  counter: null,
}
const STATE: Partial<Record<NoticeKind, Partial<NoticeBooking>>> = {
  requested: { state: 'requested', acceptedAt: null },
  countered: { state: 'countered', acceptedAt: null, counter: { priceCents: 45000, dueAt: new Date(T.getTime() + 9 * D).toISOString(), answer: null } },
  accepted: { state: 'accepted' },
  declined: { state: 'declined', acceptedAt: null },
  expired: { state: 'expired', acceptedAt: null },
  lapsed: { state: 'lapsed' },
  cancelled: { state: 'cancelled', acceptedAt: null },
  locked: { state: 'funded' },
  live: { state: 'live' },
  paid: { state: 'released' },
  refunded: { state: 'refunded' },
  flagged_owner: { state: 'flagged' },
  reminder: { state: 'requested', acceptedAt: null },
  owner_alert: { state: 'live' },
}

const browser = await chromium.launch()
try {
  for (const kind of NOTICE_KINDS) {
    // A kind that goes to both people gets a preview for each: the plain file name is the default side.
    const sides = BOTH_KINDS.has(kind) ? (['creator', 'founder'] as const) : [undefined]
    for (const side of sides) {
      const n = noticeCopy(kind, { booking: { ...base, ...STATE[kind] }, founder: { name: 'Draftbase', handle: 'draftbase' }, creator: { name: 'Maya Chen', handle: 'maya_builds' } }, side)
      const handle = n.to === 'creator' ? 'maya_builds' : 'draftbase'
      const m = renderEmail(n, n.to === 'owner' ? { handle: null, offUrl: null } : { handle, offUrl: `https://earnkit.com/email/off?u=preview&t=preview` })
      const plain = side === undefined || side === n.to && side === noticeCopy(kind, { booking: { ...base, ...STATE[kind] }, founder: { name: 'Draftbase', handle: 'draftbase' }, creator: { name: 'Maya Chen', handle: 'maya_builds' } }).to
      const name = plain ? `v72-email-${kind}` : `v72-email-${kind}-${side}`
      const file = join(SHOTS, `${name}.html`)
      writeFileSync(file, m.html)
      for (const width of [600, 375]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } })
        // The logo is on earnkit.com: serve the local file so the preview shows it before deploy.
        await page.route('https://earnkit.com/brand/**', (r) => r.fulfill({ path: join(dirname(fileURLToPath(import.meta.url)), '../public/brand/earnkit-wordmark-ink-512.png') }))
        await page.goto(`file://${file}`)
        await page.screenshot({ path: join(SHOTS, `${name}-${width}.png`), fullPage: true })
        await page.close()
      }
    }
  }
} finally {
  await browser.close()
}
console.log(`wrote ${NOTICE_KINDS.length} previews to ${SHOTS}`)

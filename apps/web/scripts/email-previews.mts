/**
 * Writes a rendered preview of every notification email to shots/v71-email-<kind>.html (Task 9), with
 * sample data, and screenshots each at 600px and 375px wide (shots/v71-email-<kind>-600.png, -375.png).
 * Run: pnpm --filter web exec tsx scripts/email-previews.mts
 */
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { NOTICE_KINDS, noticeCopy, type NoticeBooking, type NoticeKind } from '../lib/notify/copy'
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
  change: null,
}
const STATE: Partial<Record<NoticeKind, Partial<NoticeBooking>>> = {
  accepted: { state: 'accepted' },
  change: { state: 'change_requested', change: { dueAt: new Date(T.getTime() + 14 * D).toISOString(), priceCents: 60000, totalCents: 66000, answer: null } },
  change_answered: { change: { dueAt: new Date(T.getTime() + 14 * D).toISOString(), priceCents: null, totalCents: null, answer: 'approved' } },
  declined: { state: 'declined' },
  live: { state: 'live' },
  released: { state: 'released' },
  refunded: { state: 'refunded' },
  expired: { state: 'expired' },
  flagged_owner: { state: 'flagged' },
  owner_alert: { state: 'live' },
}

const browser = await chromium.launch()
try {
  for (const kind of NOTICE_KINDS) {
    const n = noticeCopy(kind, { booking: { ...base, ...STATE[kind] }, founder: { name: 'Draftbase', handle: 'draftbase' }, creator: { name: 'Maya Chen', handle: 'maya_builds' } })
    const handle = n.to === 'creator' ? 'maya_builds' : 'draftbase'
    const m = renderEmail(n, n.to === 'owner' ? { handle: null, offUrl: null } : { handle, offUrl: `https://earnkit.com/email/off?u=preview&t=preview` })
    const file = join(SHOTS, `v71-email-${kind}.html`)
    writeFileSync(file, m.html)
    for (const width of [600, 375]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } })
      // The logo is on earnkit.com: serve the local file so the preview shows it before deploy.
      await page.route('https://earnkit.com/brand/**', (r) => r.fulfill({ path: join(dirname(fileURLToPath(import.meta.url)), '../public/brand/earnkit-wordmark-ink-512.png') }))
      await page.goto(`file://${file}`)
      await page.screenshot({ path: join(SHOTS, `v71-email-${kind}-${width}.png`), fullPage: true })
      await page.close()
    }
  }
} finally {
  await browser.close()
}
console.log(`wrote ${NOTICE_KINDS.length} previews to ${SHOTS}`)

/**
 * The words of every notification (Task 9). One notice is one action: a money-first subject, a money line,
 * a one-line headline, an optional muted line, one link. The bell and the email use these same words: the
 * bell item is `bellLine` ("Draftbase booked you · $540"), the email is `renderEmail` (email-html.ts).
 * No em dash, no emoji. Only what needs the person or moves money (owner ruling 2026-12-21).
 */

import { feeCents, LIVE_OVERDUE_MS, type Format } from '../booking/machine'
import type { CallNoticeKind } from './call-copy'

/** The kinds a booking transition sends (store.ts noticeKind). */
export const NOTIFY_KINDS = ['requested', 'countered', 'accepted', 'declined', 'expired', 'lapsed', 'cancelled', 'locked', 'live', 'paid', 'refunded', 'flagged_owner', 'locked_on_yes'] as const
export type NotifyKind = (typeof NOTIFY_KINDS)[number]
/** Plus the two the sweep sends: a deadline reminder, and the owner alert for a needs_owner booking. */
export const NOTICE_KINDS = [...NOTIFY_KINDS, 'reminder', 'owner_alert'] as const
export type NoticeKind = (typeof NOTICE_KINDS)[number]
export type Audience = 'creator' | 'founder' | 'owner'

/** What the copy reads from a booking (a Booking fits). */
export type NoticeBooking = {
  code: string
  format: Format
  state: string
  brief: string
  priceCents: number
  totalCents: number
  replyBy: Date | null
  dueAt: Date | null
  flagBy: Date | null
  acceptedAt: Date | null
  preferredAt: Date | null
  /** The creator's one counter (a price, a date, or both). */
  counter: { priceCents: number | null; dueAt: string | null; answer: 'taken' | 'refused' | null } | null
  /**
   * Accepted: the total the pay card will ask for (quote.ts payQuote, so the free first booking shows $180,
   * not $198). notify fills it; without it the stored total is used.
   */
  payTotalCents?: number | null
  /** Refunded: no flag and the post seen gone means the automatic refund at the payout re-read, not a review. */
  flagReason?: string | null
  postGoneAt?: Date | null
  /** Owner alert: the booking was paid twice and this payment could not be returned yet. */
  extraPayment?: { authorizeTx: string | null; keptTx: string | null } | null
  /** Owner alert: why the payout re-read won't pay (post-check.ts). Without it, the alert is a stuck chain write. */
  payoutBlocked?: string | null
  /** Owner alert (a call, v8.0): a dispute is theirs to decide. days: since their turn started; by: when it refunds by itself. */
  ownerTurn?: { days: number; by: Date } | null
}
export type Person = { name: string; handle: string }
export type NoticeContext = { booking: NoticeBooking; founder: Person; creator: Person }

export type Notice = {
  /** call_unsent: the owner hears that a call's email did not reach someone (index.ts unsentDue). */
  kind: NoticeKind | CallNoticeKind | 'call_unsent'
  to: Audience
  subject: string
  /** The amount alone, for the bell ("$540"). */
  amount: string
  /** The big line in the email ("$540 for a video"). */
  money: string
  headline: string
  /** The muted line under the button. */
  note: string | null
  /** Paid: the money line gets the green tick. */
  paid: boolean
  /** The one link, on earnkit.com: /b/<code> (or /admin for the owner). */
  path: string
  cta: 'Open booking' | 'Open admin'
  details: [string, string][]
}

export const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
export const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const LABEL: Record<Format, string> = { post: 'Post', video: 'Video', podcast: 'Podcast', quote: 'Quote post', reply: 'Reply', call: 'Call' }
const BRIEF_MAX = 200

/** The brief, cut to 200 characters with "..." when longer. */
export function shortBrief(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length <= BRIEF_MAX ? t : `${t.slice(0, BRIEF_MAX - 3).trimEnd()}...`
}

// Emoji and their joiners, variation selectors, keycaps and flags; em and en dashes.
const NAME_JUNK = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u200D\uFE0E\uFE0F\u20E3\u2013\u2014]/gu

/**
 * An X display name as subjects and headlines use it (fix round 1): emoji and em or en dashes removed, spaces
 * collapsed; nothing left gives "@handle".
 */
export function displayName(name: string | null | undefined, handle: string): string {
  const clean = (name ?? '').replace(NAME_JUNK, ' ').replace(/\s+/g, ' ').trim()
  return /[\p{L}\p{N}]/u.test(clean) ? clean : `@${handle}`
}

/** The bell's one line: the same headline and amount as the email. */
export const bellLine = (n: Pick<Notice, 'headline' | 'amount'>) => `${n.headline} · ${n.amount}`

/** A refund with no flag after the payout re-read saw the post gone: automatic, not reviewed (M-1). */
export const goneAtPayout = (b: { flagReason?: string | null; postGoneAt?: Date | null }) => !b.flagReason && !!b.postGoneAt

/** Kinds that go to both people: `to` picks the side (the default is the first). */
export const BOTH_KINDS: ReadonlySet<NoticeKind> = new Set<NoticeKind>(['lapsed', 'paid', 'refunded'])

/**
 * The words of one notice. Money first. Before the founder pays (requested, countered, accepted and their
 * reminders) nothing is held, so those never say money is held or locked (v7.2 M3): only `locked` and later do.
 * `to` picks a side for the kinds that go to both people (lapsed, paid, refunded).
 */
export function noticeCopy(kind: NoticeKind, c: NoticeContext, to?: 'creator' | 'founder'): Notice {
  const b = c.booking
  const F = c.founder.name
  const C = `@${c.creator.handle}`
  const CN = c.creator.name
  const f = LABEL[b.format].toLowerCase()
  const P = money(b.priceCents)
  const T = money(b.totalCents)
  const due = b.dueAt ? day(b.dueAt) : null
  const reply = b.replyBy ? day(b.replyBy) : null
  const brief: [string, string] = ['Brief', shortBrief(b.brief)]
  const row = (who: Audience, dueAt: string | null = due): [string, string][] => {
    const out: [string, string][] = who === 'creator' ? [['Founder', F]] : who === 'founder' ? [['Creator', C]] : [['Founder', F], ['Creator', C]]
    out.push(['Format', LABEL[b.format]])
    if (dueAt) out.push(['Due', dueAt])
    out.push(brief)
    return out
  }
  const base = { kind, paid: false, path: `/b/${b.code}`, cta: 'Open booking' as const }
  const owner = { ...base, to: 'owner' as const, path: '/admin', cta: 'Open admin' as const, details: row('owner') }

  const cn = b.counter
  const CP = money(cn?.priceCents ?? b.priceCents)
  const cdate = cn?.dueAt ? day(new Date(cn.dueAt)) : b.preferredAt ? day(b.preferredAt) : null
  const prefer = b.preferredAt ? day(b.preferredAt) : null
  const nothing = 'Nothing was charged.'
  // What the founder would have owed: an unanswered counter changed the price, so show that total (fee 0 when waived).
  const dueTotal = cn && cn.answer === null && cn.priceCents !== null ? cn.priceCents + feeCents(cn.priceCents, b.totalCents === b.priceCents, b.format) : b.totalCents
  const TD = money(dueTotal)
  // What Pay will ask for (the free first booking has no fee), for the "said yes" email and its reminder.
  const PT = money(b.payTotalCents ?? b.totalCents)

  switch (kind) {
    case 'requested':
      return { ...base, to: 'creator', subject: `Request: ${P} ${f} from ${F}`, amount: P, money: `${P} for a ${f}`, headline: `${F} wants a ${f}`, note: reply ? `Answer by ${reply}.` : null, details: row('creator', prefer) }
    case 'countered':
      return { ...base, to: 'founder', subject: `Counter: ${CP} from ${C}`, amount: CP, money: `${CP} for a ${f}`, headline: `${C} suggests ${CP}${cdate ? ` by ${cdate}` : ''}`, note: reply ? `Answer by ${reply}.` : null, details: row('founder', cdate) }
    case 'accepted':
      return { ...base, to: 'founder', subject: `${C} said yes. Pay ${PT} to lock it.`, amount: PT, money: `${PT} to pay`, headline: `${C} said yes. Pay ${PT} to lock it.`, note: reply ? `Pay by ${reply} or the request closes.` : null, details: row('founder') }
    case 'declined':
      return { ...base, to: 'founder', subject: `Declined: ${P} ${f} from ${C}`, amount: P, money: `${P} for a ${f}`, headline: `${C} declined your ${f}`, note: nothing, details: row('founder', null) }
    case 'expired':
      return { ...base, to: 'founder', subject: `Expired: ${P} ${f} to ${C}`, amount: P, money: `${P} for a ${f}`, headline: `${C} didn't answer in time`, note: nothing, details: row('founder', null) }
    case 'lapsed': {
      const unpaid = b.acceptedAt !== null
      if (to === 'founder')
        return { ...base, to: 'founder', subject: `Closed: ${TD} ${f} with ${C}`, amount: TD, money: `${TD} not charged`, headline: unpaid ? 'Request closed. No payment in 48h.' : 'Request closed. No answer in 48h.', note: nothing, details: row('founder', null) }
      return { ...base, to: 'creator', subject: `Closed: ${P} ${f} from ${F}`, amount: P, money: `${P} for a ${f}`, headline: unpaid ? `${F} didn't pay. Nothing to do.` : `${F} didn't answer. Nothing to do.`, note: null, details: row('creator', null) }
    }
    case 'cancelled':
      return { ...base, to: 'creator', subject: `Closed: ${P} ${f} from ${F}`, amount: P, money: `${P} for a ${f}`, headline: cn?.answer === 'refused' ? `${F} passed on your counter` : `${F} withdrew the request`, note: 'Nothing to do.', details: row('creator', null) }
    case 'locked':
      return { ...base, to: 'creator', subject: `${P} locked. Post by ${due}.`, amount: P, money: `${P} locked`, headline: `${F} locked ${P} for your ${f}`, note: due ? `Post by ${due} or it returns to ${F}.` : null, details: row('creator') }
    case 'locked_on_yes':
      // Lock it on yes (v7.3): the founder's pre-signed payment was authorized at the yes.
      return { ...base, to: 'founder', subject: `${C} said yes. ${T} is locked.`, amount: T, money: `${T} locked`, headline: `${C} said yes. ${T} is locked.`, note: due ? `${C} posts by ${due}.` : null, details: row('founder') }
    case 'live':
      return { ...base, to: 'founder', subject: `Live: ${P} ${f} by ${C}`, amount: P, money: `${P} for a ${f}`, headline: `${C}'s ${f} is live`, note: b.flagBy ? `${P} goes to ${CN} on ${day(b.flagBy)}. Flag a problem before then.` : null, details: row('founder', null) }
    case 'paid':
      if (to === 'founder')
        return { ...base, to: 'founder', subject: `Paid: ${P} to ${C}`, amount: P, money: `${P} paid`, headline: `Paid. ${C}'s post stayed up.`, note: null, details: row('founder', null) }
      return { ...base, to: 'creator', paid: true, subject: `Paid: ${P} from ${F}`, amount: P, money: `${P} is yours`, headline: `${F} paid you`, note: 'In USDC on Base, to your payout wallet.', details: row('creator', null) }
    case 'refunded': {
      const why = b.state === 'missed' ? `The ${f} was not posted by the due date.` : goneAtPayout(b) ? 'The post was gone at payout.' : 'After a review.'
      if (to === 'creator')
        return { ...base, to: 'creator', subject: `Refunded: ${P} ${f} to ${F}`, amount: P, money: `${P} refunded`, headline: `Refunded to ${F}.`, note: why, details: row('creator', null) }
      return { ...base, to: 'founder', subject: `Refunded: ${T} back to you`, amount: T, money: `${T} is back with you`, headline: `Your ${f} with ${C} was refunded`, note: `${why} It's back in your wallet as USDC.`, details: row('founder', null) }
    }
    case 'flagged_owner':
      return { ...owner, subject: `Flagged: ${T} ${f}, ${F} and ${C}`, amount: T, money: `${T} on hold`, headline: `${F} flagged a ${f}`, note: 'Release or refund it on the admin page.' }
    case 'owner_alert':
      if (b.ownerTurn) {
        const { days, by } = b.ownerTurn
        const left = 7 - days
        const at = `${day(by)}, ${by.toISOString().slice(11, 16)} UTC`
        return { ...owner, subject: `${days ? `${left} ${left === 1 ? 'day' : 'days'} left: ` : ''}${T} call ${b.code} needs your decision`, amount: T, money: `${T} on hold`, headline: 'A call needs your decision', note: `Release or refund it on the admin page by ${at}. After that ${F} is refunded in full.` }
      }
      if (b.payoutBlocked)
        return { ...owner, subject: `${T} booking ${b.code} needs you`, amount: T, money: `${T} on hold`, headline: 'A payout is waiting on the post', note: `${b.payoutBlocked} It pays by itself if the post is right again. If not, settle it on the admin page from ${LIVE_OVERDUE_MS / 3600_000}h after the payout time.` }
      if (b.extraPayment)
        return { ...owner, subject: `Booking ${b.code} was paid twice`, amount: T, money: `${T} on hold`, headline: 'A booking was paid twice', note: `The extra payment could not be returned yet. It keeps trying. Kept: ${b.extraPayment.keptTx ?? 'none'}. To return: ${b.extraPayment.authorizeTx ?? 'unknown'}.` }
      return { ...owner, subject: `${T} booking ${b.code} needs you`, amount: T, money: `${T} on hold`, headline: 'A payment needs you', note: 'A chain write is stuck. Settle it on the admin page.' }
    case 'reminder':
      if (b.state === 'countered')
        return { ...base, to: 'founder', subject: `${CP} counter from ${C}: answer by ${reply}`, amount: CP, money: `${CP} for a ${f}`, headline: `${C} is waiting for your answer`, note: `Answer by ${reply} or it closes.`, details: row('founder', cdate) }
      if (b.state === 'accepted')
        return { ...base, to: 'founder', subject: `${PT} to lock your ${f}: pay by ${reply}`, amount: PT, money: `${PT} to pay`, headline: `${C} said yes. Pay to lock it.`, note: `Pay by ${reply} or the request closes.`, details: row('founder') }
      if (b.state === 'funded')
        return { ...base, to: 'creator', subject: `${P} ${f} for ${F}: post by ${due}`, amount: P, money: `${P} for a ${f}`, headline: `Your ${f} for ${F} is due`, note: `Post by ${due} or it returns to ${F}.`, details: row('creator') }
      return { ...base, to: 'creator', subject: `${P} ${f} from ${F}: reply by ${reply}`, amount: P, money: `${P} for a ${f}`, headline: `${F} is waiting for your answer`, note: `Reply by ${reply} or it closes.`, details: row('creator', prefer) }
  }
}

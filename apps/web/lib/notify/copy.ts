/**
 * The words of every notification (Task 9). One notice is one action: a money-first subject, a money line,
 * a one-line headline, an optional muted line, one link. The bell and the email use these same words: the
 * bell item is `bellLine` ("Draftbase booked you · $540"), the email is `renderEmail` (email-html.ts).
 * No em dash, no emoji. Only what needs the person or moves money (owner ruling 2026-12-21).
 */

/** The kinds a booking transition sends (store.ts noticeKind). */
export const NOTIFY_KINDS = ['booked', 'accepted', 'change', 'change_answered', 'declined', 'live', 'released', 'refunded', 'expired', 'flagged_owner'] as const
export type NotifyKind = (typeof NOTIFY_KINDS)[number]
/** Plus the two the daily sweep sends: a deadline reminder, and the owner alert for a needs_owner booking. */
export const NOTICE_KINDS = [...NOTIFY_KINDS, 'reminder', 'owner_alert'] as const
export type NoticeKind = (typeof NOTICE_KINDS)[number]
export type Audience = 'creator' | 'founder' | 'owner'

/** What the copy reads from a booking (a Booking fits). */
export type NoticeBooking = {
  code: string
  format: 'post' | 'video' | 'podcast'
  state: string
  brief: string
  priceCents: number
  totalCents: number
  replyBy: Date | null
  dueAt: Date | null
  flagBy: Date | null
  /** v7.1 change (read from the row; Task 7 replaces it with the counter). */
  change?: { dueAt: string; priceCents: number | null; totalCents: number | null; answer: 'approved' | 'cancelled' | null } | null
}
export type Person = { name: string; handle: string }
export type NoticeContext = { booking: NoticeBooking; founder: Person; creator: Person }

export type Notice = {
  kind: NoticeKind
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
const LABEL = { post: 'Post', video: 'Video', podcast: 'Podcast' } as const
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

const EXPIRED_WHY: Record<string, (c: NoticeContext) => string> = {
  expired: (c) => `${c.creator.name} didn't answer in time.`,
  missed: (c) => `The ${c.booking.format} was not posted by the due date.`,
  cancelled: () => 'The change was not answered in time.',
}

export function noticeCopy(kind: NoticeKind, c: NoticeContext): Notice {
  const b = c.booking
  const F = c.founder.name
  const C = c.creator.name
  const f = b.format
  const P = money(b.priceCents)
  const T = money(b.totalCents)
  const due = b.dueAt ? day(b.dueAt) : null
  const reply = b.replyBy ? day(b.replyBy) : null
  const brief: [string, string] = ['Brief', shortBrief(b.brief)]
  const row = (who: Audience, dueAt: string | null = due): [string, string][] => {
    const out: [string, string][] = who === 'creator' ? [['Founder', F]] : who === 'founder' ? [['Creator', C]] : [['Founder', F], ['Creator', C]]
    out.push(['Format', LABEL[f]])
    if (dueAt) out.push(['Due', dueAt])
    out.push(brief)
    return out
  }
  const base = { kind, paid: false, path: `/b/${b.code}`, cta: 'Open booking' as const }
  const owner = { ...base, to: 'owner' as const, path: '/admin', cta: 'Open admin' as const, details: row('owner') }

  switch (kind) {
    case 'booked':
      return { ...base, to: 'creator', subject: `Booked: ${P} ${f} from ${F}`, amount: P, money: `${P} for a ${f}`, headline: `${F} booked you`, note: reply ? `Reply by ${reply} or it returns to ${F}.` : null, details: row('creator') }
    case 'accepted':
      return { ...base, to: 'founder', subject: `Accepted: ${T} ${f} with ${C}`, amount: T, money: `${T} held`, headline: `${C} accepted your ${f}`, note: due ? `Live by ${due}. If not, it comes back to you.` : null, details: row('founder') }
    case 'change': {
      const nt = b.change?.totalCents
      const other = nt !== null && nt !== undefined && nt !== b.totalCents
      const amount = other ? money(nt) : T
      const newDue = b.change ? day(new Date(b.change.dueAt)) : due
      return {
        ...base,
        to: 'founder',
        subject: `Change asked: ${amount} ${f} with ${C}`,
        amount,
        money: other ? `${amount} instead of ${T}` : `${T} held`,
        headline: `${C} suggested a change`,
        note: reply ? `Answer by ${reply}. If not, it comes back to you.` : null,
        details: row('founder', newDue),
      }
    }
    case 'change_answered':
      if (b.change?.answer === 'cancelled')
        return { ...base, to: 'creator', subject: `Closed: ${T} back to ${F}`, amount: P, money: `${T} back to ${F}`, headline: `${F} did not take your change`, note: 'This booking is closed.', details: row('creator') }
      return { ...base, to: 'creator', subject: `Change approved: ${P} ${f} from ${F}`, amount: P, money: `${P} for a ${f}`, headline: `${F} approved your change`, note: reply ? `Accept by ${reply} or it returns to ${F}.` : null, details: row('creator') }
    case 'declined':
      return { ...base, to: 'founder', subject: `Declined: ${T} back to you`, amount: T, money: `${T} back to you`, headline: `${C} declined your ${f}`, note: "It's back in your wallet right away.", details: row('founder') }
    case 'live':
      return { ...base, to: 'founder', subject: `Live: ${P} ${f} by ${C}`, amount: P, money: `${P} for a ${f}`, headline: `${C}'s ${f} is live`, note: b.flagBy ? `${P} goes to ${C} on ${day(b.flagBy)}. Flag a problem before then.` : null, details: row('founder', null) }
    case 'released':
      return { ...base, to: 'creator', paid: true, subject: `Paid: ${P} from ${F}`, amount: P, money: `${P} is yours`, headline: `${F} paid you`, note: 'In USDC on Base, to your payout wallet.', details: row('creator', null) }
    case 'refunded':
      return { ...base, to: 'founder', subject: `Refunded: ${T} back to you`, amount: T, money: `${T} back to you`, headline: `Your ${f} with ${C} was refunded`, note: "After a review. It's back in your wallet as USDC.", details: row('founder', null) }
    case 'expired':
      return { ...base, to: 'founder', subject: `Expired: ${T} back to you`, amount: T, money: `${T} back to you`, headline: `Booking ${b.code} expired. Your money is back.`, note: (EXPIRED_WHY[b.state] ?? (() => null))(c), details: row('founder', null) }
    case 'flagged_owner':
      return { ...owner, subject: `Flagged: ${T} ${f}, ${F} and ${C}`, amount: T, money: `${T} on hold`, headline: `${F} flagged a ${f}`, note: 'Release or refund it on the admin page.' }
    case 'owner_alert':
      return { ...owner, subject: `${T} booking ${b.code} needs you`, amount: T, money: `${T} on hold`, headline: 'A payment needs you', note: 'A chain write is stuck. Settle it on the admin page.' }
    case 'reminder':
      if (b.state === 'change_requested')
        return { ...base, to: 'founder', subject: `${T} held: answer ${C}'s change by ${reply}`, amount: T, money: `${T} held`, headline: `${C} is waiting for your answer`, note: `Answer by ${reply}. If not, it comes back to you.`, details: row('founder', b.change ? day(new Date(b.change.dueAt)) : due) }
      if (b.state === 'funded')
        return { ...base, to: 'creator', subject: `${P} ${f} for ${F}: post by ${due}`, amount: P, money: `${P} for a ${f}`, headline: `Your ${f} for ${F} is due`, note: `Post by ${due} or it returns to ${F}.`, details: row('creator') }
      return { ...base, to: 'creator', subject: `${P} ${f} from ${F}: reply by ${reply}`, amount: P, money: `${P} for a ${f}`, headline: `${F} is waiting for your answer`, note: `Reply by ${reply} or it returns to ${F}.`, details: row('creator') }
  }
}

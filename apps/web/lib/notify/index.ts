import { createHmac, timingSafeEqual } from 'node:crypto'
import { sql } from '../db'
import { currentChainId } from '../chain/config'
import { CALL_NOTICE_MS, CALL_OWNER_MS, CALL_TRIES_ALERT } from '../booking/call-rules'
import { LIVE_OVERDUE_MS } from '../booking/rules'
import { payQuote } from '../booking/quote'
import { now as clockNow } from '../clock'
import { plainEmail } from '../email-address'
import { authSecret } from '../auth/session'
import { makeLimiter } from '../rate-limit'
import { BOTH_KINDS, displayName, noticeCopy, type Notice, type NoticeBooking, type NoticeKind, type NotifyKind, type Person } from './copy'
import { CALL_MONEY_KINDS, CALL_NOTICE_KINDS, callNoticeCopy, callNotices, emailLimit, missedDeadline, TIME_KINDS, unlink, type CallBooking, type CallNoticeKind, type Due } from './call-copy'
import { EMAIL_FROM, EMAIL_ORIGIN, renderEmail, type RenderedEmail } from './email-html'
import { MailError, resendKey, resendSender, type EmailSender, type OutgoingEmail } from './send'

export { NOTIFY_KINDS, NOTICE_KINDS, noticeCopy, bellLine, type NotifyKind, type NoticeKind, type Audience } from './copy'
export { CALL_NOTICE_KINDS, type CallNoticeKind } from './call-copy'
export type { OutgoingEmail, EmailSender } from './send'

/**
 * Notifications (Task 9): the bell (kit.notifications) and the branded email, from the same words (copy.ts).
 *
 * The store calls notify(kind, booking) once per committed transition (store.ts begin); the daily sweep adds
 * deadline reminders (remindDue), the owner's alerts (alertsDue, also sent by alertOwner right after the transaction
 * that made one due), and one retry of a failed email (retryEmails).
 *
 * Each person gets one row per event (dedupe_key). The row is written first, so the bell never depends on
 * mail; then the email goes in the background (never blocking or undoing a money move). Without an address,
 * with booking emails turned off, or without RESEND_API_KEY the row says why (email_error) and nothing is sent.
 * A failed send is retried once by the sweep. notify never throws: failures are logged by class name only.
 *
 * A call (v8.0) has its own notices (call-copy.ts), written by notifyCall from the row itself: right after each commit, and
 * by the sweep for any that are missing or that only the time makes due. Their emails decide where money goes, so a failed
 * one is tried on every sweep for 24h (retryEmails), and the owner hears of one that isn't getting through (unsentDue).
 */

export const OWNER_ROW = '~owner'
/** Within this long before a reply, pay or post deadline, the first sweep sends the reminder. The sweep is hourly, so 11 to 12h ahead. */
export const REMIND_WITHIN_MS = 12 * 3600_000
const RETRY_FOR_MS = 7 * 24 * 3600_000
/** Resend keeps an idempotency key for 24h: a send that may have gone out is retried only inside it. */
const IDEMPOTENT_MS = 24 * 3600_000
/** A send tried this long ago with no outcome recorded crashed (the process died mid-send). */
const CRASHED_AFTER_MS = 10 * 60_000
/** Owner kinds link to /admin (where Release, Refund and Mark dropped are); the rest to the booking. */
const OWNER_KINDS = new Set(['flagged_owner', 'owner_alert', 'call_unsent'])
/** Rows whose email is tried for a day: a call's notices, and the owner's alerts. Everything else gets one retry. */
const persistent = () => sql`(kind like 'call\\_%' or kind = 'owner_alert')`
/** More hourly tries than fit in 24h: the time is the real limit. */
const MAX_TRIES = 30
/** After this many failed tries (about two hours) the owner is told, while the tries go on. */
const TELL_OWNER_TRIES = 3

/** One that goes out this long after it was written is late: the owner is told, when it had a deadline. */
const LATE_MS = 90 * 60_000
/**
 * Call emails in 24h (emailLimit); the bell has the rest. Free ones: to one address over every account that gave it, since nobody
 * has checked that an address is theirs, and for one account over every address it gave. Paid news: for one account. The time of
 * a call: for one booking and person. That one is only a safety net, more than all the moves the rules allow (CALL_MOVES): past it
 * the time in force still goes out, one that was replaced doesn't, and the owner hears once a day.
 */
const DAILY_FREE_EMAILS = 20
const DAILY_NEWS_EMAILS = 40
const DAILY_TIME_EMAILS = 15

/** A changed time is emailed after this long, if it is still the time by then. The first one goes out at once. */
const TIME_WAIT_MS = 5 * 60_000
/** Everyone hears of a change 24h ahead. A call closer than this never waits, so even a wait only the hourly sweep ends keeps that. */
const NO_WAIT_MS = CALL_NOTICE_MS + 2 * 3600_000

type Timer = (ms: number, run: () => void) => void
const realTimer: Timer = (ms, run) => void setTimeout(run, ms).unref()
let timer = realTimer
/** Tests only: catches the waits instead of running them. null restores the clock. */
export function setEmailTimer(t: Timer | null): void {
  timer = t ?? realTimer
}

type Hook = (kind: NotifyKind, booking: NoticeSource) => Promise<void>
let hook: Hook | null = null
/** Tests only: observe (or break) notifications; the bell and email still run. null removes it. */
export function setNotifyHook(h: Hook | null): void {
  hook = h
}

let senderOverride: EmailSender | null = null
/** Tests only: a fake sender. null restores the default (Resend when RESEND_API_KEY is usable, else none). */
export function setEmailSender(s: EmailSender | null): void {
  senderOverride = s
}
function sender(): EmailSender | null {
  if (senderOverride) return senderOverride
  const key = resendKey()
  return key ? resendSender(key) : null
}

const inflight = new Set<Promise<void>>()
function track(p: Promise<void>) {
  inflight.add(p)
  void p.finally(() => inflight.delete(p))
}
/** Resolves once every background email has finished (tests). */
export async function notificationsIdle(): Promise<void> {
  while (inflight.size) await Promise.allSettled([...inflight])
}

const logged = (what: string, e: unknown) => console.error(`notify: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)

function ownerIds(): string[] {
  return (process.env.KIT_OWNER_X_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * What a notice needs from a booking (a Booking fits). unclaimed: sent to a creator who wasn't live (v7.3).
 * Whether that creator hears of it is decided by their row (placeholder) when the notice is written, not here.
 */
export type NoticeSource = NoticeBooking & { creatorId: number; founderId: number; unclaimed?: boolean }

type Row = Record<string, any>
function sourceFromRow(r: Row): NoticeSource {
  return {
    code: r.code,
    format: r.format,
    state: r.state,
    brief: r.brief,
    priceCents: Number(r.price_cents),
    totalCents: Number(r.total_cents),
    replyBy: r.reply_by ?? null,
    dueAt: r.due_at ?? null,
    flagBy: r.flag_by ?? null,
    acceptedAt: r.accepted_at ?? null,
    preferredAt: r.preferred_at ?? null,
    counter: r.counter ?? null,
    flagReason: r.flag_reason ?? null,
    postGoneAt: r.post_gone_at ?? null,
    creatorId: Number(r.creator_id),
    founderId: Number(r.founder_id),
    unclaimed: r.unclaimed === true,
  }
}

// ---- the turn-off link ----

/** The signed token in "Turn off booking emails" (HMAC of the X id with KIT_AUTH_SECRET). */
export function emailOffToken(xUserId: string): string {
  return createHmac('sha256', authSecret()).update(`kit-email-off:${xUserId}`).digest('base64url').slice(0, 32)
}
export const emailOffUrl = (xUserId: string) => `${EMAIL_ORIGIN}/email/off?u=${encodeURIComponent(xUserId)}&t=${emailOffToken(xUserId)}`

/** Whether `token` is xUserId's turn-off token (constant time). */
export function offTokenValid(xUserId: string, token: string): boolean {
  if (typeof xUserId !== 'string' || !xUserId || typeof token !== 'string') return false
  const want = Buffer.from(emailOffToken(xUserId))
  const got = Buffer.from(token)
  return want.length === got.length && timingSafeEqual(want, got)
}

/** Turns booking emails off for xUserId when the token is theirs. False for a bad token or no such person. */
export async function turnOffEmails(xUserId: string, token: string): Promise<boolean> {
  if (!offTokenValid(xUserId, token)) return false
  const rows = await sql`update creators set email_bookings = false, updated_at = now() where x_user_id = ${xUserId} returning id`
  return rows.length > 0
}

// ---- writing and sending ----

type Target = { n: Notice; xUserId: string; error: string | null; email: RenderedEmail | null }

/**
 * The "said yes" email and the accepted reminder state what Pay will ask for: the same quote as the pay card
 * (quote.ts), so a free first booking says $180, not $198. Read from the row; on a failed read the stored total.
 */
async function withPayTotal(kind: NoticeKind, src: NoticeSource): Promise<NoticeSource> {
  if (!(kind === 'accepted' || (kind === 'reminder' && src.state === 'accepted'))) return src
  try {
    const [r] = await sql`
      select id, founder_id, format, price_cents, fee_cents, total_cents, fee_waived, payment_info from bookings
      where code = ${src.code} and chain_id = ${currentChainId()}`
    if (!r) return src
    const pi = r.payment_info as { preApprovalExpiry?: unknown } | null
    const q = await payQuote(
      sql,
      {
        id: Number(r.id),
        founderId: Number(r.founder_id),
        format: r.format,
        priceCents: Number(r.price_cents),
        feeCents: Number(r.fee_cents),
        totalCents: Number(r.total_cents),
        feeWaived: r.fee_waived === true,
        paymentInfo: pi && typeof pi.preApprovalExpiry === 'number' ? { preApprovalExpiry: pi.preApprovalExpiry } : null,
      },
      clockNow(),
    )
    return { ...src, payTotalCents: q.totalCents }
  } catch (e) {
    logged('quote', e)
    return src
  }
}

/**
 * What a call shares with a post: only the owner's alert. Every other kind here is worded for a post ("Post by Dec 29"), so for
 * a call nothing is written: its own notices are in call-copy.ts.
 */
const CALL_NOTICES: ReadonlySet<NoticeKind> = new Set<NoticeKind>(['owner_alert'])

/** Writes the bell rows for one event, then sends their emails in the background. Returns the new row ids. */
async function record(kind: NoticeKind, src: NoticeSource, key: string): Promise<number[]> {
  if (src.format === 'call' && !CALL_NOTICES.has(kind)) return []
  const { c, f } = await parties(src)
  if (!c || !f) return []
  // The request and its reply reminder go to the creator only. A placeholder (an offer to someone who never
  // signed in) has no bell or email yet, so it gets neither; once they sign in, placeholder is false and the
  // reminder reaches them. A signed-in person who isn't live is told like anyone else.
  if (c.placeholder === true && src.state === 'requested' && (kind === 'requested' || kind === 'reminder')) return []
  const ctx = { booking: await withPayTotal(kind, src), founder: person(f), creator: person(c) }
  if (src.format === 'call') {
    ctx.booking = { ...ctx.booking, brief: unlink(ctx.booking.brief) }
    for (const p of [ctx.founder, ctx.creator]) p.name = unlink(p.name)
  }

  const targets: Target[] = []
  // A kind that goes to both people is written once for each (the row's dedupe key is per person).
  for (const side of BOTH_KINDS.has(kind) ? (['creator', 'founder'] as const) : [undefined]) {
    const n = noticeCopy(kind, ctx, side)
    if (n.to === 'owner') targets.push(...ownerTargets(n))
    else targets.push(personTarget(n, n.to === 'creator' ? c : f))
  }
  return write(kind, src.code, key, targets)
}

async function parties(src: { creatorId: number; founderId: number }): Promise<{ c?: Row; f?: Row }> {
  const people = await sql`select id, x_user_id, handle, name, email, email_bookings, placeholder from creators where id in (${src.creatorId}, ${src.founderId})`
  return { c: people.find((p) => Number(p.id) === src.creatorId), f: people.find((p) => Number(p.id) === src.founderId) }
}
const person = (p: Row): Person => ({ name: displayName(p.name as string | null, p.handle as string), handle: p.handle as string })

/** The owner's bell, and their one email when KIT_OWNER_EMAIL is set. */
function ownerTargets(n: Notice): Target[] {
  const out: Target[] = ownerIds().map((id) => ({ n, xUserId: id, error: 'bell only', email: null }))
  const canSend = sender() !== null
  if (process.env.KIT_OWNER_EMAIL?.trim()) out.push({ n, xUserId: OWNER_ROW, error: canSend ? null : 'no key', email: canSend ? renderEmail(n, { handle: null, offUrl: null }) : null })
  return out
}

function personTarget(n: Notice, p: Row): Target {
  const xUserId = p.x_user_id as string
  const error = !p.email ? 'no email' : p.email_bookings === false ? 'off' : sender() ? null : 'no key'
  return { n, xUserId, error, email: error ? null : renderEmail(n, { handle: p.handle as string, offUrl: emailOffUrl(xUserId), typed: n.kind.startsWith('call_') }) }
}

/** One row a person and event (the unique dedupe key), then the emails in the background, or once `after` has come. Returns the new row ids. */
async function write(kind: Notice['kind'], code: string, key: string, targets: Target[], now?: Date, after: Date | null = null): Promise<number[]> {
  const fresh: number[] = []
  for (const t of targets) {
    const [r] = await sql`
      insert into notifications (user_x_id, kind, booking_code, title, body, email_error, dedupe_key, email, email_after)
      values (${t.xUserId}, ${kind}, ${code}, ${t.n.headline}, ${t.n.amount}, ${t.error}, ${key}, ${t.email ? sql.json(t.email as never) : null}, ${after})
      on conflict (user_x_id, dedupe_key) where dedupe_key is not null do nothing
      returning id`
    if (!r) continue
    fresh.push(Number(r.id))
    if (t.error !== null) continue
    const send = (at?: Date, retry = false) => track(deliver(Number(r.id), at, retry).catch((e) => logged('deliver', e)))
    // The wait is this process's; if it ends first, the sweep sends the row.
    if (after) timer(after.getTime() - (now ?? clockNow()).getTime() + 1000, () => send(new Date(Math.max(clockNow().getTime(), after.getTime())), true))
    else send(now)
  }
  return fresh
}

// ---- calls (v8.0) ----

function callFromRow(r: Row): CallBooking {
  return {
    id: Number(r.id),
    code: r.code,
    creatorId: Number(r.creator_id),
    founderId: Number(r.founder_id),
    format: r.format,
    state: r.state,
    brief: r.brief,
    priceCents: Number(r.price_cents),
    totalCents: Number(r.total_cents),
    counter: r.counter ?? null,
    replyBy: r.reply_by ?? null,
    dueAt: r.due_at ?? null,
    fundedAt: r.funded_at ?? null,
    acceptedAt: r.accepted_at ?? null,
    liveAt: r.live_at ?? null,
    flagBy: r.flag_by ?? null,
    declineReason: r.decline_reason ?? null,
    callTopic: r.call_topic ?? null,
    callAt: r.call_at ?? null,
    callOffBy: r.call_off_by ?? null,
    callAgreed: r.call_agreed === true,
    callReport: r.call_report ?? null,
    callDecision: r.call_decision ?? null,
    callOwnerSince: r.call_owner_since ?? null,
  }
}

const callKey = (code: string, x: Due) => `${code}:${x.kind}${x.stamp ? `:${x.stamp}` : ''}`

/** Writes the notices this call is due at `now` and doesn't have yet. Returns how many rows were new. */
async function recordCall(b: CallBooking, now: Date, tried = false): Promise<number> {
  const due = callNotices(b, now, tried).map((x) => ({ ...x, key: callKey(b.code, x) }))
  if (!due.length) return 0
  const { c, f } = await parties(b)
  if (!c || !f) return 0
  const xId = (side: 'creator' | 'founder') => (side === 'creator' ? c : f).x_user_id as string
  const have = await sql`select user_x_id, dedupe_key from notifications where user_x_id in (${xId('creator')}, ${xId('founder')}) and dedupe_key = any(${due.map((x) => x.key)}::text[])`
  const missing = due.filter((x) => !have.some((h) => h.dedupe_key === x.key && h.user_x_id === xId(x.to)))
  if (!missing.length) return 0
  const [{ times }] = await sql`select count(*)::int as times from booking_events where booking_id = ${b.id} and kind = 'set_time'`
  const ctx = { booking: b, founder: person(f), creator: person(c), moved: times > 1 }
  let n = 0
  for (const x of missing) {
    let after: Date | null = null
    if (TIME_KINDS.includes(x.kind) && b.callAt && b.callAt.getTime() - now.getTime() >= NO_WAIT_MS) {
      const [before] = await sql`select 1 from notifications where booking_code = ${b.code} and user_x_id = ${xId(x.to)} and kind = any(${TIME_KINDS as string[]}::text[]) limit 1`
      if (before) after = new Date(now.getTime() + TIME_WAIT_MS)
    }
    n += (await write(x.kind, b.code, x.key, [personTarget(callNoticeCopy(x.kind, ctx, x.to), x.to === 'creator' ? c : f)], now, after)).length
  }
  return n
}

/** The store calls it after every commit on a call, with the row as committed. Never throws: the sweep writes what this could not.
 *  tried: the money of a saved decision was just tried and is not there yet (callNotices). */
export async function notifyCall(b: CallBooking, now: Date, tried = false): Promise<void> {
  try {
    await recordCall(b, now, tried)
  } catch (e) {
    logged('call', e)
  }
}

/** How far back the sweep looks for a closed call whose last notice was never written. */
const CLOSED_BACK_MS = 2 * 24 * 3600_000

/**
 * The sweep's part for calls: every notice due and not written, whether the time made it due (reminders, "how was it") or the
 * store never got to it. Returns how many were written.
 */
export async function callNoticesDue(now: Date): Promise<number> {
  const rows = await sql`
    select * from bookings where chain_id = ${currentChainId()} and format = 'call'
      and (closed_at is null or closed_at > ${new Date(now.getTime() - CLOSED_BACK_MS)}) order by id`
  let n = 0
  for (const r of rows) {
    try {
      n += await recordCall(callFromRow(r), now)
    } catch (e) {
      logged('call', e)
    }
  }
  return n
}

export type UnsentNotice = {
  id: number
  code: string
  handle: string
  xUserId: string
  /** What they were not told, as their bell says it. */
  title: string
  why: 'no email' | 'off' | 'no key' | 'capped' | 'stale' | 'bad address' | 'failed'
  tries: number
  at: Date
}

/**
 * A call's emails that are not reaching someone: still failing after a few tries or given up after 24h (any notice, for 7 days),
 * one for an address we can't send to, one that was out of date by the time it could go and had a deadline, or, while money waits, one we have no way to send (no
 * address, booking emails off, no mail key, too many today). The bell has them all.
 */
async function unsent(now: Date): Promise<UnsentNotice[]> {
  const rows = await sql`
    select n.id, n.booking_code, n.user_x_id, n.title, n.email_error, n.email_tries, n.created_at, c.handle
    from notifications n join bookings b on b.code = n.booking_code and b.chain_id = ${currentChainId()} and b.format = 'call'
      join creators c on c.x_user_id = n.user_x_id
    where n.kind like 'call\\_%' and n.kind <> 'call_unsent' and n.emailed_at is null and n.created_at > ${new Date(now.getTime() - RETRY_FOR_MS)}
      and ((n.email is not null and coalesce(n.email_error, 'failed:') like 'failed:%' and (n.email_tries >= ${TELL_OWNER_TRIES} or n.created_at <= ${new Date(now.getTime() - IDEMPOTENT_MS)}))
        or n.email_error in ('stale', 'bad address')
        or (n.email_error in ('no email', 'off', 'no key', 'capped') and n.kind = any(${CALL_MONEY_KINDS as string[]}::text[]) and b.state in ('funded', 'live', 'flagged')))
    order by n.id desc`
  return rows.map((r) => {
    const why = (['no email', 'off', 'no key', 'capped', 'stale', 'bad address'] as const).find((w) => w === r.email_error) ?? 'failed'
    return { id: Number(r.id), code: r.booking_code, handle: r.handle, xUserId: r.user_x_id, title: r.title, why, tries: Number(r.email_tries), at: r.created_at }
  })
}

/** For /admin: whose emails about a call are not getting through, newest first. Null unless the owner asks. */
export async function unsentCallNotices(ownerXId: string | null | undefined, now: Date = clockNow()): Promise<UnsentNotice[] | null> {
  return ownerXId && ownerIds().includes(ownerXId) ? unsent(now) : null
}

/** Why an email isn't reaching someone, as the owner reads it (the alert and /admin). */
export const WHY_UNSENT = {
  'no email': 'We have no email address for them.',
  off: 'They turned booking emails off.',
  'no key': 'Email is not set up on the server.',
  capped: 'They already got as many emails as we send in a day.',
  stale: 'It was out of date by the time it could go out, so it was not sent.',
  'bad address': "The email address on their account isn't one we can send to.",
  failed: 'The mail service keeps refusing it.',
  late: 'It went out late.',
  many: 'They got a lot of emails about it today. The latest time still reaches them.',
} as const

/** Tells the owner once about one notice, by its row: a second one that didn't reach the same person is news again. many: once per call, person and day. */
async function tellUnsent(u: Pick<UnsentNotice, 'id' | 'code' | 'handle' | 'xUserId' | 'title'> & { why: keyof typeof WHY_UNSENT; call: boolean; day?: string }): Promise<number> {
  const late = u.why === 'late'
  const many = u.why === 'many'
  const what = `${u.call ? 'call' : 'booking'} ${u.code}`
  const What = `${u.call ? 'Call' : 'Booking'} ${u.code}`
  const notice: Notice = {
    kind: 'call_unsent', to: 'owner', path: '/admin', cta: 'Open admin', paid: false,
    subject: many ? `${What}: its time changed many times` : late ? `${What}: an email reached @${u.handle} late` : `${What}: an email didn't reach @${u.handle}`,
    headline: many ? `The time of ${what} changed many times` : late ? `@${u.handle} heard late about ${what}` : `@${u.handle} may not know about ${what}`,
    amount: u.call ? 'Call' : 'Booking',
    money: many ? 'Many emails about one call' : late ? 'An email went out late' : 'An email did not go out',
    note: `${WHY_UNSENT[u.why]} The bell on EarnKit has it. A message on X would reach them.`,
    details: [['Person', `@${u.handle}`], ['Notice', u.title]],
  }
  return (await write('call_unsent', u.code, `${u.code}:call_unsent:${many ? `many:${u.xUserId}:${u.day}` : u.id}`, ownerTargets(notice))).length
}

/** From the sweep: each of those the owner hasn't heard about. */
async function unsentDue(now: Date): Promise<number> {
  let n = 0
  for (const u of await unsent(now)) n += await tellUnsent({ ...u, call: true })
  return n
}

/** The call a person's notice is about, and whether that notice is still one they are due at `now`. Null for any other row. */
async function callOf(row: Row, now: Date): Promise<{ due: boolean; missed: boolean } | null> {
  if (!String(row.kind).startsWith('call_') || OWNER_KINDS.has(row.kind)) return null
  const [r] = await sql`select * from bookings where code = ${row.booking_code} and chain_id = ${currentChainId()}`
  if (!r) return null
  const b = callFromRow(r)
  const { c, f } = await parties(b)
  const due = callNotices(b, now, true).some((x) => callKey(b.code, x) === row.dedupe_key && (x.to === 'creator' ? c : f)?.x_user_id === row.user_x_id)
  return { due, missed: missedDeadline(row.kind as CallNoticeKind, b.state) }
}

/**
 * How an address (as plainEmail gives it) is counted: lowercase, "ana+x@" as "ana@", and Gmail's two domains and optional dots as one, since those reach
 * the same person. Only for counting, never for sending.
 */
function addressKey(to: string): string {
  const [name, domain] = to.toLowerCase().split('@')
  const user = name.replace(/^([^+]+)\+.*$/, '$1')
  return domain === 'gmail.com' || domain === 'googlemail.com' ? `${user.replaceAll('.', '')}@gmail.com` : `${user}@${domain}`
}

/**
 * Takes this row's place in its daily limits (emailLimit) and stores the address it goes to. full: no room, so nothing is sent,
 * unless inForce says this is still the time of the call, which always goes out. last: it took the last place. One at a time per limit, so sends at once can't share a place. A row holds its place from here
 * on, also while it is being sent or when nobody knows whether it arrived; deliver gives it back when the mail service refused it.
 */
async function takePlace(row: Row, to: string, now: Date, inForce = false): Promise<'ok' | 'last' | 'full'> {
  const key = addressKey(to)
  const x = row.user_x_id as string
  const limit = emailLimit(row.kind)
  // Always in this order, so two sends never wait for each other's lock.
  const each = {
    free: [
      { lock: `free:account:${x}`, max: DAILY_FREE_EMAILS, where: sql`user_x_id = ${x}` },
      { lock: `free:address:${key}`, max: DAILY_FREE_EMAILS, where: sql`email_to = ${key}` },
    ],
    news: [{ lock: `news:${x}`, max: DAILY_NEWS_EMAILS, where: sql`user_x_id = ${x}` }],
    time: [{ lock: `time:${row.booking_code}:${x}`, max: DAILY_TIME_EMAILS, where: sql`booking_code = ${row.booking_code} and user_x_id = ${x}` }],
  }
  const kinds = CALL_NOTICE_KINDS.filter((k) => emailLimit(k) === limit)
  return (await sql.begin(async (tx) => {
    let last = false
    for (const l of limit ? each[limit] : []) {
      await tx`select pg_advisory_xact_lock(hashtext('kit.call_emails'), hashtext(${l.lock}))`
      const [{ n }] = await tx`
        select count(*)::int as n from notifications
        where ${l.where} and email_to is not null and kind = any(${kinds}::text[]) and email_tried_at > ${new Date(now.getTime() - DAY_MS)} and id <> ${row.id}`
      if (n >= l.max && !inForce) {
        await tx`update notifications set email_error = 'capped', email_to = null where id = ${row.id}`
        return 'full'
      }
      last ||= n >= l.max - 1
    }
    await tx`update notifications set email_to = ${key}, email_error = null where id = ${row.id}`
    return last ? 'last' : 'ok'
  })) as 'ok' | 'last' | 'full'
}

/**
 * Sends one row's email (at most twice in all; a persistent one until it goes out). Never throws for a failed send: the row
 * records it. A persistent row is claimed first (no error, email_tried_at now), so nobody else sends it meanwhile.
 * A changed time that was replaced while it waited (email_after) is dropped without a word: whoever changed it caused a new notice.
 * retry: the email was written earlier, so a call's is sent only if that notice is still due now. What changed since has its own.
 */
async function deliver(id: number, now: Date = clockNow(), retry = false): Promise<void> {
  const [row] = await sql`
    update notifications set email_tries = email_tries + 1, email_tried_at = ${now}, email_error = case when ${persistent()} then null else email_error end
    where id = ${id} and emailed_at is null and email is not null
      and (email_after is null or email_after <= ${now})
      and case when ${persistent()} then email_tries < ${MAX_TRIES} and (email_error is not null or email_tried_at is null or email_tried_at <= ${new Date(now.getTime() - CRASHED_AFTER_MS)})
        else email_tries < 2 end
    returning id, user_x_id, email, kind, booking_code, dedupe_key, title, created_at, email_tries, email_after`
  if (!row) return
  const fail = (why: string) => sql`update notifications set email_error = ${why} where id = ${id}`
  const call = retry ? await callOf(row, now) : null
  const isCall = String(row.kind).startsWith('call_') && !OWNER_KINDS.has(row.kind)
  const tell = async (why: 'stale' | 'late' | 'many' | 'bad address') => {
    const [p] = await sql`select handle from creators where x_user_id = ${row.user_x_id}`
    if (p) await tellUnsent({ id, code: row.booking_code, handle: p.handle as string, xUserId: row.user_x_id, title: row.title, why, call: isCall, day: now.toISOString().slice(0, 10) })
  }
  if (call && !call.due) {
    const replaced = row.email_after && Number(row.email_tries) === 1 && now.getTime() - (row.email_after as Date).getTime() < LATE_MS
    await fail(call.missed && !replaced ? 'stale' : 'not needed')
    if (call.missed && !replaced) await tell('stale')
    return
  }
  let to: string | null
  if (row.user_x_id === OWNER_ROW) to = process.env.KIT_OWNER_EMAIL?.trim() || null
  else {
    const [p] = await sql`select email, email_bookings from creators where x_user_id = ${row.user_x_id}`
    if (p && p.email_bookings === false) return void (await fail('off'))
    to = (p?.email as string | null) ?? null
    // Saved before the check was this strict. It could name a second person, so nothing goes to it.
    if (to) {
      to = plainEmail(to)
      if (!to) {
        await fail('bad address')
        return tell('bad address')
      }
    }
  }
  if (!to) return void (await fail('no email'))
  const send = sender()
  if (!send) return void (await fail('no key'))
  let place = isCall ? await takePlace(row, to, now) : 'ok'
  if (isCall && place !== 'ok' && emailLimit(row.kind) === 'time') {
    await tell('many')
    if (place === 'full') {
      if ((await callOf(row, now))?.due) place = await takePlace(row, to, now, true)
      else return void (await fail('not needed'))
    }
  }
  if (place === 'full') return
  const m = row.email as RenderedEmail
  const out: OutgoingEmail = { to, from: EMAIL_FROM, subject: m.subject, html: m.html, text: m.text, headers: m.headers, idempotencyKey: `notification-${id}` }
  try {
    await send(out)
  } catch (e) {
    const status = e instanceof MailError ? e.status : Number((e as { status?: unknown })?.status ?? 0) || 0
    logged('email', e)
    // Refused: nothing went out, so its place in the daily limit is free again. Status 0 may have arrived, and keeps it.
    if (status) await sql`update notifications set email_to = null where id = ${id}`
    return void (await fail(`failed: ${status}`))
  }
  await sql`update notifications set emailed_at = ${now}, email_error = null where id = ${id}`
  if (now.getTime() - (row.created_at as Date).getTime() >= LATE_MS && call?.missed) await tell('late')
}

/** Two payments landed for one booking and the extra one could not be returned (payments.ts): the owner, once, with both transactions. */
export async function alertTwoPayments(bookingId: number, x: { nonce: number; authorizeTx: string | null; keptTx: string | null }): Promise<void> {
  try {
    const [r] = await sql`select * from bookings where id = ${bookingId}`
    await record('owner_alert', { ...sourceFromRow(r), extraPayment: x }, `${r.code}:owner_alert:twice:${x.nonce}`)
  } catch (e) {
    logged('owner_alert', e)
  }
}

/** The hook the store calls after a transition commits. Never throws. */
export async function notify(kind: NotifyKind, booking: NoticeSource): Promise<void> {
  try {
    if (hook) await hook(kind, booking)
  } catch (e) {
    logged(kind, e)
  }
  try {
    await record(kind, booking, `${booking.code}:${kind}`)
  } catch (e) {
    logged(kind, e)
  }
}

/** Emails about intro requests in a day. /admin has every one. */
const DAILY_INTRO_EMAILS = 50
const introMail = makeLimiter(DAILY_INTRO_EMAILS, 24 * 3600_000)

/** One email to the owner about something that isn't a booking (an intro request), in the background. Never throws. */
export function tellOwner(n: Notice, key: string): void {
  try {
    const to = process.env.KIT_OWNER_EMAIL?.trim()
    const send = sender()
    if (!to || !send || !introMail('all')) return
    const m = renderEmail(n, { handle: null, offUrl: null })
    track(send({ to, from: EMAIL_FROM, ...m, idempotencyKey: key }).catch((e) => logged('owner email', e)))
  } catch (e) {
    logged('owner email', e)
  }
}

/** The owner's alerts due for one booking now: the store calls it right after the transaction that made one due. */
export async function alertOwner(bookingId: number, now: Date): Promise<number> {
  try {
    return await alertsDue(now, bookingId)
  } catch (e) {
    logged('owner_alert', e)
    return 0
  }
}

// ---- the daily sweep's part ----

/**
 * Reminders before a deadline: requested (the creator replies by reply_by), countered and accepted (the
 * founder answers or pays by reply_by), funded with no waiting link (the creator posts by due_at). One per
 * person per deadline; the first sweep within REMIND_WITHIN_MS of it sends it, so with the hourly sweep it
 * lands 11 to 12h ahead. A counter that is taken moves reply_by, so the pay deadline gets its own. A request
 * to a placeholder (v7.3) gets none while it is one: that creator has no bell or email. A call's reminders are with its other
 * notices (callNoticesDue). Returns how many were written.
 */
export async function remindDue(now: Date): Promise<number> {
  const until = new Date(now.getTime() + REMIND_WITHIN_MS)
  const due = await sql`
    select * from bookings
    where chain_id = ${currentChainId()} and format <> 'call'
      and not (state = 'requested' and exists (select 1 from creators c where c.id = bookings.creator_id and c.placeholder))
      and ((state in ('requested', 'countered', 'accepted') and reply_by > ${now} and reply_by <= ${until})
       or (state = 'funded' and post_submitted_url is null and due_at > ${now} and due_at <= ${until}))
    order by id`
  let n = 0
  for (const r of due) {
    const deadline = (r.state === 'funded' ? r.due_at : r.reply_by) as Date
    try {
      n += (await record('reminder', sourceFromRow(r), `${r.code}:reminder:${deadline.toISOString()}`)).length
    } catch (e) {
      logged('reminder', e)
    }
  }
  return n
}

/** The owner is told when a call's dispute becomes theirs, and again this many days later. */
export const OWNER_ALERT_DAYS = [0, 3, 5, 6] as const
const DAY_MS = 24 * 3600_000

/**
 * Owner alerts not sent yet (the backstop for the transaction hook, which passes one booking), each once:
 * - every write that needs the owner: one per transaction (nonce), one per decision whose retries ran out;
 * - a call (v8.0) whose dispute is the owner's to decide: when their turn starts, then on days 3, 5 and 6 of the 7. The
 *   same days count for a call whose decided refund or payout keeps failing, from its last alert;
 * - a call whose decision is LIVE_OVERDUE_MS late without having failed often enough to be one of those, and one whose
 *   payout is past the authorization (escrow_expired): only the owner can move either;
 * - from the sweep: a call's email that isn't reaching someone (unsentDue);
 * - every live post whose payout re-read refused it (from the sweep only).
 * A finished booking alerts only for the last day's writes (it may still owe a remainder), never for old ones.
 * Up to v7 a booking had one alert for good (key `<code>:owner_alert`): what that one covered is not sent again.
 */
export async function alertsDue(now: Date, bookingId: number | null = null): Promise<number> {
  const chainId = currentChainId()
  const one = bookingId === null ? sql`` : sql`and b.id = ${bookingId}`
  let n = 0
  const send = async (id: number, key: string, more: Partial<NoticeSource> = {}) => {
    try {
      const [r] = await sql`select * from bookings where id = ${id}`
      n += (await record('owner_alert', { ...sourceFromRow(r), ...more }, `${r.code}:owner_alert:${key}`)).length
    } catch (e) {
      logged('owner_alert', e)
    }
  }

  const writes = await sql`
    select distinct d.id, d.key from (
      select b.id, b.code, b.state, e.at, case
          when e.data ? 'nonce' then 'tx:' || (e.data->>'nonce')
          when b.format = 'call' then 'event:' || e.id
          else 'retries:' || coalesce(e.data->>'effect', '') || ':' || coalesce(e.data->>'to', '') end as key
        from bookings b join booking_events e on e.booking_id = b.id and (e.kind = 'needs_owner' or (b.format = 'call' and e.kind = 'escrow_expired')) and not e.data ? 'payoutReread'
        where b.chain_id = ${chainId} ${one}
      union all
      select b.id, b.code, b.state, o.updated_at, 'tx:' || o.nonce
        from bookings b join operator_txs o on o.chain_id = ${chainId} and o.booking_id = b.id and o.status = 'needs_owner'
        where b.chain_id = ${chainId} ${one}
    ) d
    where not exists (select 1 from notifications n where n.dedupe_key = d.code || ':owner_alert:' || d.key)
      and not exists (select 1 from notifications n where n.dedupe_key = d.code || ':owner_alert' and n.created_at >= d.at)
      and (d.state in ('accepted', 'funded', 'live', 'flagged') or d.at > ${new Date(now.getTime() - DAY_MS)})
    order by d.id`
  for (const r of writes) await send(Number(r.id), String(r.key))

  const calls = await sql`
    select b.id, b.call_owner_since as since, null::bigint as event from bookings b
      where b.chain_id = ${chainId} and b.format = 'call' and b.state = 'flagged' and b.call_owner_since is not null and b.call_decision is null ${one}
    union all
    select b.id, e.at, e.id from bookings b
      join lateral (select id, at from booking_events where booking_id = b.id and kind = 'needs_owner' order by id desc limit 1) e on true
      where b.chain_id = ${chainId} and b.format = 'call' and b.state in ('funded', 'live', 'flagged') and b.call_decision is not null ${one}
    order by id`
  for (const r of calls) {
    const since = r.since as Date
    // Only the latest day reached: after a stopped cron the owner gets one alert, not four.
    const days = OWNER_ALERT_DAYS.filter((d) => since.getTime() + d * DAY_MS <= now.getTime()).at(-1)
    if (days === undefined || (r.event !== null && days === 0)) continue // a failing one's first alert is above
    if (r.event !== null) await send(Number(r.id), `event:${r.event}:day${days}`)
    else await send(Number(r.id), `turn:${since.getTime()}:day${days}`, { ownerTurn: { days, by: new Date(since.getTime() + CALL_OWNER_MS) } })
  }

  const late = await sql`
    select b.id, b.call_decision->>'at' as at from bookings b
    where b.chain_id = ${chainId} and b.format = 'call' and b.state in ('funded', 'live', 'flagged') and b.call_tries < ${CALL_TRIES_ALERT}
      and (b.call_decision->>'dueAt')::timestamptz + ${LIVE_OVERDUE_MS} * interval '1 millisecond' < ${now} ${one}
    order by b.id`
  for (const r of late) await send(Number(r.id), `late:${new Date(r.at as string).getTime()}`)
  if (bookingId !== null) return n
  n += await unsentDue(now)

  const blocked = await sql`
    select b.id, e.data->>'reason' as reason from bookings b
    join booking_events e on e.booking_id = b.id and e.kind = 'needs_owner' and e.data ? 'payoutReread'
    where b.chain_id = ${chainId} and b.state = 'live'
      and not exists (select 1 from notifications n where n.dedupe_key = b.code || ':owner_alert:payout')
    order by b.id`
  for (const r of blocked) await send(Number(r.id), 'payout', { payoutBlocked: String(r.reason) })
  return n
}

/**
 * The one retry (email_tries stays at most 2), for rows from the last 7 days:
 * - a send Resend refused (a non-zero status: nothing went out);
 * - a send that may have gone out (status 0: a timeout or network error), only under 24h old so the same
 *   idempotency key still dedupes it at Resend;
 * - a crashed send (tried, no outcome recorded, over 10 minutes old), also only under 24h old.
 * A persistent row instead gets a try on every sweep while under 24h old: refused, unknown, crashed, or never started. The same
 * idempotency key covers all of them, so none can arrive twice, and after 24h nothing is sent. A call's is dropped instead when
 * it is no longer true (deliver). Returns how many were tried.
 */
export async function retryEmails(now: Date): Promise<number> {
  const week = new Date(now.getTime() - RETRY_FOR_MS)
  const day = new Date(now.getTime() - IDEMPOTENT_MS)
  const crashed = new Date(now.getTime() - CRASHED_AFTER_MS)
  const rows = await sql`
    select id from notifications
    where emailed_at is null and email is not null and case when ${persistent()} then
        email_tries < ${MAX_TRIES} and created_at > ${day} and (email_error like 'failed:%' or email_error = 'capped' or (email_error is null and email_tried_at is null and email_after <= ${now})
          or (email_error is null and coalesce(email_tried_at, email_after, created_at) <= ${crashed}))
      else email_tries > 0 and email_tries < 2 and created_at > ${week}
        and ((email_error like 'failed:%' and email_error <> 'failed: 0')
          or (email_error = 'failed: 0' and created_at > ${day})
          or (email_error is null and created_at <= ${crashed} and created_at > ${day})) end
    order by id`
  for (const r of rows) {
    try {
      await deliver(Number(r.id), now, true)
    } catch (e) {
      logged('retry', e)
    }
  }
  return rows.length
}

// ---- the bell ----

/** href: where the item goes (the notice's path): /b/<code>, or /admin for the owner's kinds. */
export type BellItem = { id: number; kind: string; code: string; href: string; title: string; body: string; at: string; seen: boolean }

/** The latest 20 for this person, newest first. */
export async function listNotifications(xUserId: string, limit = 20): Promise<BellItem[]> {
  const rows = await sql`
    select id, kind, booking_code, title, body, created_at, seen_at from notifications
    where user_x_id = ${xUserId} order by id desc limit ${limit}`
  return rows.map((r) => ({
    id: Number(r.id),
    kind: r.kind as string,
    code: r.booking_code as string,
    href: OWNER_KINDS.has(r.kind as string) ? '/admin' : `/b/${r.booking_code}`,
    title: r.title as string,
    body: r.body as string,
    at: (r.created_at as Date).toISOString(),
    seen: r.seen_at !== null,
  }))
}

/** Opening the bell marks everything seen. */
export async function markSeen(xUserId: string): Promise<void> {
  await sql`update notifications set seen_at = now() where user_x_id = ${xUserId} and seen_at is null`
}

/** The blue dot: anything unseen. */
export async function hasUnseen(xUserId: string): Promise<boolean> {
  const [r] = await sql`select exists (select 1 from notifications where user_x_id = ${xUserId} and seen_at is null) as x`
  return r?.x === true
}

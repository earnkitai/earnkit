import { createHmac, timingSafeEqual } from 'node:crypto'
import { sql } from '../db'
import { currentChainId } from '../chain/config'
import { CALL_OWNER_MS } from '../booking/call-rules'
import { payQuote } from '../booking/quote'
import { now as clockNow } from '../clock'
import { authSecret } from '../auth/session'
import { BOTH_KINDS, displayName, noticeCopy, type Notice, type NoticeBooking, type NoticeKind, type NotifyKind, type Person } from './copy'
import { EMAIL_FROM, EMAIL_ORIGIN, renderEmail, type RenderedEmail } from './email-html'
import { MailError, resendKey, resendSender, type EmailSender, type OutgoingEmail } from './send'

export { NOTIFY_KINDS, NOTICE_KINDS, noticeCopy, bellLine, type NotifyKind, type NoticeKind, type Audience } from './copy'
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
const OWNER_KINDS = new Set(['flagged_owner', 'owner_alert'])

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

type Target = { xUserId: string; handle: string | null; error: string | null; email: RenderedEmail | null }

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
 * The notices a call may send. Every other one is worded for a post ("Post by Dec 29"), so for a call nothing is
 * written, not even the bell row, until it has its own words (v8.0 Task 3). The owner's stuck-payment alert names no post.
 */
const CALL_NOTICES: ReadonlySet<NoticeKind> = new Set<NoticeKind>(['owner_alert'])

/** Writes the bell rows for one event, then sends their emails in the background. Returns the new row ids. */
async function record(kind: NoticeKind, src: NoticeSource, key: string): Promise<number[]> {
  if (src.format === 'call' && !CALL_NOTICES.has(kind)) return []
  const people = await sql`select id, x_user_id, handle, name, email, email_bookings, placeholder from creators where id in (${src.creatorId}, ${src.founderId})`
  const byId = new Map(people.map((p) => [Number(p.id), p]))
  const c = byId.get(src.creatorId)
  const f = byId.get(src.founderId)
  if (!c || !f) return []
  // The request and its reply reminder go to the creator only. A placeholder (an offer to someone who never
  // signed in) has no bell or email yet, so it gets neither; once they sign in, placeholder is false and the
  // reminder reaches them. A signed-in person who isn't live is told like anyone else.
  if (c.placeholder === true && src.state === 'requested' && (kind === 'requested' || kind === 'reminder')) return []
  const person = (p: Row): Person => ({ name: displayName(p.name as string | null, p.handle as string), handle: p.handle as string })
  const ctx = { booking: await withPayTotal(kind, src), founder: person(f), creator: person(c) }
  const canSend = sender() !== null

  const targets: (Target & { n: Notice })[] = []
  // A kind that goes to both people is written once for each (the row's dedupe key is per person).
  for (const side of BOTH_KINDS.has(kind) ? (['creator', 'founder'] as const) : [undefined]) {
    const n = noticeCopy(kind, ctx, side)
    if (n.to === 'owner') {
      for (const id of ownerIds()) targets.push({ n, xUserId: id, handle: null, error: 'bell only', email: null })
      if (process.env.KIT_OWNER_EMAIL?.trim())
        targets.push({ n, xUserId: OWNER_ROW, handle: null, error: canSend ? null : 'no key', email: canSend ? renderEmail(n, { handle: null, offUrl: null }) : null })
    } else {
      const p = n.to === 'creator' ? c : f
      const xUserId = p.x_user_id as string
      const error = !p.email ? 'no email' : p.email_bookings === false ? 'off' : canSend ? null : 'no key'
      targets.push({ n, xUserId, handle: p.handle as string, error, email: error ? null : renderEmail(n, { handle: p.handle as string, offUrl: emailOffUrl(xUserId) }) })
    }
  }

  const fresh: number[] = []
  for (const t of targets) {
    const [r] = await sql`
      insert into notifications (user_x_id, kind, booking_code, title, body, email_error, dedupe_key, email)
      values (${t.xUserId}, ${kind}, ${src.code}, ${t.n.headline}, ${t.n.amount}, ${t.error}, ${key}, ${t.email ? sql.json(t.email as never) : null})
      on conflict (user_x_id, dedupe_key) where dedupe_key is not null do nothing
      returning id`
    if (!r) continue
    fresh.push(Number(r.id))
    if (t.error === null) track(deliver(Number(r.id)).catch((e) => logged('deliver', e)))
  }
  return fresh
}

/** Sends one row's email (at most twice in all). Never throws for a failed send: the row records it. */
async function deliver(id: number): Promise<void> {
  const [row] = await sql`
    update notifications set email_tries = email_tries + 1
    where id = ${id} and emailed_at is null and email is not null and email_tries < 2
    returning id, user_x_id, email`
  if (!row) return
  const fail = (why: string) => sql`update notifications set email_error = ${why} where id = ${id}`
  let to: string | null
  if (row.user_x_id === OWNER_ROW) to = process.env.KIT_OWNER_EMAIL?.trim() || null
  else {
    const [p] = await sql`select email, email_bookings from creators where x_user_id = ${row.user_x_id}`
    if (p && p.email_bookings === false) return void (await fail('off'))
    to = (p?.email as string | null) ?? null
  }
  if (!to) return void (await fail('no email'))
  const send = sender()
  if (!send) return void (await fail('no key'))
  const m = row.email as RenderedEmail
  const out: OutgoingEmail = { to, from: EMAIL_FROM, subject: m.subject, html: m.html, text: m.text, headers: m.headers, idempotencyKey: `notification-${id}` }
  try {
    await send(out)
  } catch (e) {
    const status = e instanceof MailError ? e.status : Number((e as { status?: unknown })?.status ?? 0) || 0
    logged('email', e)
    return void (await fail(`failed: ${status}`))
  }
  await sql`update notifications set emailed_at = now(), email_error = null where id = ${id}`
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
 * to a placeholder (v7.3) gets none while it is one: that creator has no bell or email. Returns how many were written.
 */
export async function remindDue(now: Date): Promise<number> {
  const until = new Date(now.getTime() + REMIND_WITHIN_MS)
  const due = await sql`
    select * from bookings
    where chain_id = ${currentChainId()}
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
        from bookings b join booking_events e on e.booking_id = b.id and e.kind = 'needs_owner' and not e.data ? 'payoutReread'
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
  if (bookingId !== null) return n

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
 * Returns how many were tried.
 */
export async function retryEmails(now: Date): Promise<number> {
  const week = new Date(now.getTime() - RETRY_FOR_MS)
  const day = new Date(now.getTime() - IDEMPOTENT_MS)
  const crashed = new Date(now.getTime() - CRASHED_AFTER_MS)
  const rows = await sql`
    select id from notifications
    where emailed_at is null and email is not null and email_tries > 0 and email_tries < 2 and created_at > ${week}
      and ((email_error like 'failed:%' and email_error <> 'failed: 0')
        or (email_error = 'failed: 0' and created_at > ${day})
        or (email_error is null and created_at <= ${crashed} and created_at > ${day}))
    order by id`
  for (const r of rows) {
    try {
      await deliver(Number(r.id))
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

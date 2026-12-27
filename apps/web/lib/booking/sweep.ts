import { createHash, timingSafeEqual } from 'node:crypto'
import { sql } from '../db'
import { now as clockNow } from '../clock'
import { currentChainId } from '../chain/config'
import { X_COSTS } from '../x/costs'
import { chargeX } from '../x/spend'
import { getProvider, type XProvider } from '../x/provider'
import { extrasLeft } from './payments'
import { verifySubmitted } from './post-check'
import { settleCounted } from './store'
import { CALL_OWNER_MS } from './call-rules'
import { alertsDue, callNoticesDue, remindDue, retryEmails } from '../notify'

/**
 * The sweep, the driver for money safety. POST /api/sweep runs it every hour (GitHub workflow
 * kit-sweep.yml, minute 7), so a payout due at live + 24h lands within the hour. Order:
 * 1. every waiting post link is checked with X first (verifySubmitted), so the hold's expiry can never void
 *    a post X would confirm;
 * 2. every booking that may need settling is settled, with expireSubmissions on: requested, countered and
 *    accepted past reply_by (no money: expire or lapse, never a capture), funded past due_at, live past
 *    flag_by (settle re-reads the post first: present captures, gone twice voids, unknown waits; a flagged
 *    post never moves on its own; a call (v8.0) reads nothing: see callClock in call-rules.ts; a decision it saved is tried
 *    again until it lands), plus, whatever the state, any booking with a write pending (pending_tx) or an
 *    open operator outbox row (a released booking that still owes its remainder void included);
 * 3. impressions are read once at day 7 after going live, on the reserved post lane;
 * 4. notifications (Task 9): reminders 12 to 36h before a reply or post deadline, the owner's alert for any
 *    booking that reached needs_owner and was not alerted yet, or a call that waits for their decision (again on days
 *    3, 5 and 6), every notice a call is due that was not written yet (callNoticesDue), and the retries of failed emails.
 *
 * Idempotent, and safe to run twice at once: settle skips a row another settle holds, verifySubmitted and
 * the impressions read each work under a row-level guard. Returns counts.
 */

export type SweepCounts = {
  /** Waiting post links checked with X. */
  checked: number
  live: number
  rejected: number
  waiting: number
  /** Bookings settled, and the state moves those settles made. */
  settled: number
  moved: number
  /** Day-7 impression reads stored. */
  impressions: number
  /** Bookings whose step threw (logged by class name; the next run tries again). */
  errors: number
  /** Task 9: reminder rows written (and any call notice the store could not), owner alert rows written, failed emails tried again. */
  reminders: number
  alerts: number
  emailRetries: number
}

type Deps = { provider?: Pick<XProvider, 'tweetById' | 'ready'> }

const D = 24 * 3600_000
/** Impressions are read once, from day 7 after live; a post X can't read for a week after that is left. */
export const IMPRESSIONS_AFTER_MS = 7 * D
const IMPRESSIONS_UNTIL_MS = 14 * D

function logged(step: string, e: unknown) {
  console.error(`sweep: ${step} failed ${e instanceof Error ? e.name : 'unknown'}`)
}

export async function sweep(now: Date = clockNow(), deps: Deps = {}): Promise<SweepCounts> {
  const c: SweepCounts = { checked: 0, live: 0, rejected: 0, waiting: 0, settled: 0, moved: 0, impressions: 0, errors: 0, reminders: 0, alerts: 0, emailRetries: 0 }

  // 1. Waiting post links, before any clock.
  // Only the running chain's bookings: another chain's rows never move here (C1).
  const chainId = currentChainId()
  const waiting = await sql`select id, code from bookings where chain_id = ${chainId} and state = 'funded' and format <> 'call' and post_submitted_url is not null order by id`
  for (const r of waiting) {
    try {
      // One check per link at a time: a second sweep running now skips it (no second X charge).
      const v = await sql.begin(async (tx) => {
        const [{ ok }] = await tx`select pg_try_advisory_xact_lock(hashtext('kit.post_verify'), ${Number(r.id)}::int) as ok`
        return ok ? verifySubmitted(String(r.code), { provider: deps.provider, now }) : ('none' as const)
      })
      if (v === 'none') continue
      c.checked++
      c[v]++
    } catch (e) {
      c.errors++
      logged('post check', e)
    }
  }

  // 2. Settle. The clock columns pick a superset; settle decides exactly.
  const due = await sql`
    select b.code from bookings b
    where b.chain_id = ${chainId} and ((b.state in ('requested', 'countered', 'accepted') and b.reply_by <= ${now})
      or (b.state = 'funded' and b.due_at <= ${now})
      or (b.state = 'live' and b.flag_by <= ${now})
      or (b.state = 'flagged' and b.format = 'call' and b.call_report->>'answer' is null and (b.call_report->>'answerBy')::timestamptz <= ${now})
      or (b.state in ('funded', 'live', 'flagged') and (b.call_decision->>'dueAt')::timestamptz <= ${now} and coalesce(b.call_retry_at, ${now}) <= ${now})
      or (b.state = 'flagged' and b.format = 'call' and b.call_owner_since <= ${new Date(now.getTime() - CALL_OWNER_MS)})
      or b.pending_tx is not null
      or exists (select 1 from operator_txs o where o.chain_id = ${chainId} and o.booking_id = b.id and o.status in ('signed', 'sent', 'needs_owner'))
      or b.code = any(${(await extrasLeft()).map((x) => x.code)}))
    order by b.id`
  for (const r of due) {
    try {
      const s = await settleCounted(String(r.code), now, { expireSubmissions: true, provider: deps.provider })
      c.settled++
      c.moved += s.moved
    } catch (e) {
      c.errors++
      logged('settle', e)
    }
  }

  // 3. Impressions at day 7.
  const posts = await sql`
    select id, post_id from bookings
    where chain_id = ${chainId} and state in ('live', 'flagged', 'released') and format <> 'call' and post_id is not null and impressions_d7 is null
      and live_at <= ${new Date(now.getTime() - IMPRESSIONS_AFTER_MS)} and live_at > ${new Date(now.getTime() - IMPRESSIONS_UNTIL_MS)}
    order by id`
  const provider = deps.provider ?? getProvider()
  for (const r of posts) {
    if (provider.ready && !provider.ready()) break
    try {
      if (await readImpressions(Number(r.id), String(r.post_id), provider, now)) c.impressions++
    } catch (e) {
      c.errors++
      logged('impressions', e)
    }
  }

  // 4. Notifications: reminders, owner alerts, the one email retry. Each never blocks the steps above.
  for (const [step, f] of [
    ['reminders', async () => (await remindDue(now)) + (await callNoticesDue(now))],
    ['alerts', () => alertsDue(now)],
    ['emailRetries', () => retryEmails(now)],
  ] as const) {
    try {
      c[step] = await f()
    } catch (e) {
      c.errors++
      logged(step, e)
    }
  }
  return c
}

/**
 * One day-7 read, under a per-booking advisory lock (a second sweep at the same moment skips it) and only
 * while impressions_d7 is still empty, so it is charged and stored once. At most one try a day
 * (an impressions_attempt event, written before the charge). Charged to the post lane, the
 * reserved last 10% of the X cap. False when the lane is out, X can't be read, or the post is gone.
 */
async function readImpressions(id: number, postId: string, provider: Pick<XProvider, 'tweetById'>, now: Date): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [{ ok }] = await tx`select pg_try_advisory_xact_lock(hashtext('kit.impressions'), ${id}::int) as ok`
    if (!ok) return false
    const [b] = await tx`select impressions_d7 from bookings where id = ${id}`
    if (!b || b.impressions_d7 !== null) return false
    // At most one try a day, recorded whatever comes of it.
    const [tried] = await tx`select 1 from booking_events where booking_id = ${id} and kind = 'impressions_attempt' and at > ${new Date(now.getTime() - D)} limit 1`
    if (tried) return false
    await tx`insert into booking_events (booking_id, kind, at, data) values (${id}, 'impressions_attempt', ${now}, ${tx.json({ postId })})`
    if (!(await chargeX(X_COSTS.postRead, 'post', now))) return false
    let post: Awaited<ReturnType<XProvider['tweetById']>>
    try {
      post = await provider.tweetById(postId)
    } catch (e) {
      logged('impressions read', e)
      return false
    }
    if (post === 'not_found' || post.impressions === null) return false
    await tx`update bookings set impressions_d7 = ${post.impressions}, impressions = ${post.impressions}, updated_at = now() where id = ${id}`
    await tx`insert into booking_events (booking_id, kind, at, data) values (${id}, 'impressions_d7', ${now}, ${tx.json({ impressions: post.impressions })})`
    return true
  }) as Promise<boolean>
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest()

/**
 * The cron's Authorization header against KIT_CRON_SECRET: exactly `Bearer <secret>`, compared in constant
 * time (both sides hashed to the same length first). unset: no secret configured (the route answers 503).
 */
export function sweepAuth(header: string | null, secret: string | undefined): 'ok' | 'bad' | 'unset' {
  if (!secret) return 'unset'
  const want = digest(`Bearer ${secret}`)
  const got = digest(typeof header === 'string' ? header : '')
  return timingSafeEqual(want, got) ? 'ok' : 'bad'
}

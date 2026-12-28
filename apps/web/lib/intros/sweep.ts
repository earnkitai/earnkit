import { now as clockNow } from '../clock'
import { sql } from '../db'
import { DAY_MS, introsOn, queue, type IntroEmailKind, type Tx } from './base'
import { expireDue } from './intro'
import { sendDue } from './mail'
import { findMatches } from './match'
import { queueOwnerNews } from './owner-mail'
import { checkRefunds, settleOpen } from './pay'

/** Days after the introduction went out until we ask whether they met. */
export const MET_DAYS = 5
/** Days after paying until a founder who hasn't asked for the introduction hears of it. After 7 the owner does (UNUSED_DAYS). */
export const REMIND_DAYS = [1, 5] as const

/** What only the time makes due: "Did you two meet?" and the reminders, each once. After a stopped sweep a founder gets the later reminder only. Returns how many. */
export async function queueByTime(now: Date = clockNow()): Promise<number> {
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS)
  const [first, second] = REMIND_DAYS
  const rows = await sql`select * from (
      select i.id, i.code, 'did_you_meet' as kind from intros i join intro_emails m on m.dedupe_key = 'meet:' || i.code where i.state = 'introduced' and m.sent_at <= ${ago(MET_DAYS)}
      union all select id, code, case when paid_at <= ${ago(second)} then 'remind_5' else 'remind_1' end from intros where state = 'paid' and paid_at <= ${ago(first)}
    ) due where not exists (select 1 from intro_emails e where e.dedupe_key = due.kind || ':' || due.code)`
  for (const r of rows) await queue(sql as unknown as Tx, r.kind as IntroEmailKind, [{ id: Number(r.id), code: r.code }], now)
  return rows.length
}

/** The route's caller waits 5 minutes for everything, the bookings' sweep included. */
const BUDGET_MS = 150_000

/**
 * The intros' part of the hourly sweep (app/api/sweep). The order matters: payments first, as a yes whose payment
 * page has just ended unpaid may then expire; what the time makes due and new matches before the emails; the owner last, with what this run found. A step that fails
 * is logged and the others go on; what is left waits for the next hour. Safe to run twice at once. Null when intros are off.
 */
export async function sweepIntros(now: Date = clockNow(), budgetMs = BUDGET_MS): Promise<Record<string, unknown> | null> {
  if (!introsOn()) return null
  const end = performance.now() + budgetMs
  // In tests the emails see the time the sweep was given; in real life the time that passes.
  const offset = now.getTime() - clockNow().getTime()
  const clock = () => new Date(clockNow().getTime() + offset)
  const out: Record<string, unknown> = {}
  const steps: [string, number, (ms: number) => Promise<unknown>][] = [
    ['payments', 60_000, (ms) => settleOpen(now, ms)],
    ['expired', 0, () => expireDue(now)],
    ['due', 0, () => queueByTime(now)],
    ['matches', 0, async () => { const m = await findMatches(now); return 'error' in m ? m : { made: m.made.length, dropped: m.dropped } }],
    ['emails', 45_000, (ms) => sendDue({ ms, now: clock })],
    ['refunds', 25_000, (ms) => checkRefunds(now, ms)],
    ['owner', 10_000, async (ms) => { await queueOwnerNews(now); return sendDue({ ms, now: clock }) }],
  ]
  for (const [name, most, run] of steps) {
    const left = end - performance.now()
    if (left <= 0) {
      out[name] = 'no time'
      continue
    }
    try {
      out[name] = await run(Math.min(most, left))
    } catch (e) {
      console.error(`intros: sweep ${name} failed ${e instanceof Error ? e.name : 'unknown'}`)
      out[name] = 'failed'
    }
  }
  return out
}

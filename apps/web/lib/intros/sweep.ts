import { now as clockNow } from '../clock'
import { sql } from '../db'
import { DAY_MS, introsOn, queue, type IntroEmailKind, type Tx } from './base'
import { endMetQuestions, expireDue } from './intro'
import { sendDue } from './mail'
import { findMatches } from './match'
import { queueOwnerNews } from './owner-mail'
import { dropForms } from './people'
import { suggestPairs } from './suggest'
import { CHECK_DAYS, checkRefunds, settleOpen } from './pay'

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

/** Whether anybody's money is not where it belongs yet, or a refund could still fail (checkRefunds). */
async function moneyOpen(now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - CHECK_DAYS * DAY_MS)
  const [r] = await sql`select exists (select 1 from intros where (checkout_id is not null and payment_id is null) or owner_why is not null or state in ('paid', 'refund_asked', 'refunding')
      or (state = 'refunded' and refunded_at > ${since} and by_hand_at is null))
    or exists (select 1 from intro_returns where done_at is null or (done_at > ${since} and by_hand_at is null)) as open`
  return r.open
}
/** The steps that also run while intros are off: they ask nobody and introduce nobody. */
const MONEY_STEPS = ['answers', 'payments', 'emails', 'refunds', 'owner']

/** The route's caller waits 5 minutes for everything, the bookings' sweep included. */
const BUDGET_MS = 150_000
/** For the owner, who hears of trouble also when that trouble took all the time. On top of the budget, if need be. */
const OWNER_MS = 10_000

/**
 * The intros' part of the hourly sweep (app/api/sweep). The order matters: refunds nobody answered about before the payments, which send
 * them back; those before the end of time, as a yes whose payment
 * page has just ended unpaid may then expire; what the time makes due and new matches before the emails; the owner last, with what this run found. A step that fails
 * is logged and the others go on; what is left waits for the next hour. Safe to run twice at once. ok: every step ran without
 * failing, and there is a way to send email. While intros are off only money is looked after (MONEY_STEPS, and MONEY_MAIL in mail.ts), for whoever
 * paid before; null when there is none of it.
 */
export async function sweepIntros(now: Date = clockNow(), budgetMs = BUDGET_MS): Promise<{ ok: boolean; [step: string]: unknown } | null> {
  const on = introsOn()
  if (!on && !(await moneyOpen(now))) return null
  const end = performance.now() + budgetMs
  // In tests the emails see the time the sweep was given; in real life the time that passes.
  const offset = now.getTime() - clockNow().getTime()
  const clock = () => new Date(clockNow().getTime() + offset)
  const out: { ok: boolean; [step: string]: unknown } = { ok: true }
  const steps: [string, number, (ms: number) => Promise<unknown>][] = [
    ['answers', 0, () => endMetQuestions(now)],
    ['payments', 60_000, (ms) => settleOpen(now, ms)],
    ['expired', 0, () => expireDue(now)],
    ['forms', 0, () => dropForms(now)],
    ['due', 0, () => queueByTime(now)],
    ['matches', 30_000, async (ms) => { const m = await findMatches(now, ms); if ('error' in m) throw new Error('busy'); return { made: m.made.length, dropped: m.dropped } }],
    ['emails', 45_000, async (ms) => { const m = await sendDue({ ms, now: clock }); if (m.off) out.ok = false; return m }],
    ['refunds', 25_000, (ms) => checkRefunds(now, ms)],
    // After everything about money and time, as it can take a while and can wait.
    ['suggest', 45_000, (ms) => suggestPairs(now, ms)],
    ['owner', OWNER_MS, async (ms) => { await queueOwnerNews(now); return sendDue({ ms, now: clock }) }],
  ]
  for (const [name, most, run] of steps) {
    if (!on && !MONEY_STEPS.includes(name)) continue
    const left = Math.max(end - performance.now(), name === 'owner' ? OWNER_MS : 0)
    if (left <= 0) {
      out[name] = 'no time'
      continue
    }
    try {
      out[name] = await run(Math.min(most, left))
    } catch (e) {
      console.error(`intros: sweep ${name} failed ${e instanceof Error ? e.name : 'unknown'}`)
      out[name] = 'failed'
      out.ok = false
    }
  }
  return out
}

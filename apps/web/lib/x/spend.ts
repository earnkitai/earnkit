import { sql } from '../db'
import { monthlyCapUsd } from './costs'

export function currentMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7)
}

/** The UTC day, as YYYY-MM-DD. */
export function currentDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** Days in now's UTC month (28 to 31). */
export function daysInMonth(now: Date = new Date()): number {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate()
}

/**
 * Lanes of the monthly cap. public: lookups of accounts not on EarnKit, 70%. member: refreshes and sign-in, all but the post
 * reserve. post: the booking post check (money waits on it), the whole cap: the last 10% ($2 of $20) is
 * only ever spent on post checks.
 */
export type SpendScope = 'public' | 'member' | 'post'

export const PUBLIC_SHARE = 0.7
/** The share of the cap only post checks may use. */
export const POST_RESERVE_SHARE = 0.1

function limitFor(scope: SpendScope): number {
  const cap = monthlyCapUsd()
  if (scope === 'public') return cap * PUBLIC_SHARE
  if (scope === 'member') return cap * (1 - POST_RESERVE_SHARE)
  return cap
}

/**
 * Public spend allowed per UTC day: the public share spread evenly over the month, so one IP
 * (or one busy day) can't use up the month. "Try again tomorrow" is then true.
 */
export function publicDailyLimit(now: Date = new Date()): number {
  return (monthlyCapUsd() * PUBLIC_SHARE) / daysInMonth(now)
}

const EPS = 1e-9

/** True when `usd` more would still fit under the scope's limits (read only; chargeX is the atomic guard). */
export async function hasHeadroom(usd: number, scope: SpendScope = 'public', now: Date = new Date()): Promise<boolean> {
  const [row] = await sql`select usd from x_spend where month = ${currentMonth(now)}`
  if (Number(row?.usd ?? 0) + usd > limitFor(scope) + EPS) return false
  if (scope !== 'public') return true
  const [day] = await sql`select usd from x_spend_day where day = ${currentDay(now)}::date`
  return Number(day?.usd ?? 0) + usd <= publicDailyLimit(now) + EPS
}

class OverLimit extends Error {}

/**
 * Atomically adds usd to this month's spend (and, for public, today's public spend). False when it
 * would pass any of the scope's limits; then nothing is added anywhere.
 */
export async function chargeX(usd: number, scope: SpendScope = 'public', now: Date = new Date()): Promise<boolean> {
  const cap = limitFor(scope)
  if (!Number.isFinite(usd) || usd < 0 || usd > cap) return false
  const amount = usd.toFixed(4)
  const month = currentMonth(now)
  if (scope !== 'public') {
    const rows = await sql`
      insert into x_spend (month, usd) values (${month}, ${amount})
      on conflict (month) do update set usd = x_spend.usd + ${amount}::numeric
        where x_spend.usd + ${amount}::numeric <= ${cap}::numeric
      returning usd`
    return rows.length > 0
  }
  const daily = publicDailyLimit(now)
  if (usd > daily + EPS) return false
  try {
    // Day row first, then month row (member charges lock only the month row), so no lock cycles.
    return await sql.begin(async (tx) => {
      const d = await tx`
        insert into x_spend_day (day, usd) values (${currentDay(now)}::date, ${amount})
        on conflict (day) do update set usd = x_spend_day.usd + ${amount}::numeric
          where x_spend_day.usd + ${amount}::numeric <= ${daily}::numeric
        returning usd`
      if (d.length === 0) return false
      const m = await tx`
        insert into x_spend (month, usd) values (${month}, ${amount})
        on conflict (month) do update set usd = x_spend.usd + ${amount}::numeric
          where x_spend.usd + ${amount}::numeric <= ${cap}::numeric
        returning usd`
      if (m.length === 0) throw new OverLimit()
      return true
    })
  } catch (e) {
    if (e instanceof OverLimit) return false
    throw e
  }
}

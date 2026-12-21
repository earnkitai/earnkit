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

export type SpendScope = 'public' | 'member'

/** Public lookups may use 70% of the cap; member refreshes and sign-in use all of it. */
export const PUBLIC_SHARE = 0.7

function limitFor(scope: SpendScope): number {
  const cap = monthlyCapUsd()
  return scope === 'public' ? cap * PUBLIC_SHARE : cap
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
  if (scope === 'member') return true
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
  if (scope === 'member') {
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

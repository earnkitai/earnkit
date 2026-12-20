import { sql } from '../db'
import { monthlyCapUsd } from './costs'

export function currentMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7)
}

/** Atomically adds usd to this month's spend. False when it would pass the cap (nothing is added). */
export async function chargeX(usd: number): Promise<boolean> {
  const cap = monthlyCapUsd()
  if (!Number.isFinite(usd) || usd < 0 || usd > cap) return false
  const amount = usd.toFixed(4)
  const rows = await sql`
    insert into x_spend (month, usd) values (${currentMonth()}, ${amount})
    on conflict (month) do update set usd = x_spend.usd + ${amount}::numeric
      where x_spend.usd + ${amount}::numeric <= ${cap}::numeric
    returning usd`
  return rows.length > 0
}

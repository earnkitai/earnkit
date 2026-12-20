import { sql } from '../db'
import { monthlyCapUsd } from './costs'

export function currentMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7)
}

export type SpendScope = 'public' | 'member'

/** Public lookups may use 70% of the cap; member refreshes and sign-in use all of it. */
export const PUBLIC_SHARE = 0.7

function limitFor(scope: SpendScope): number {
  const cap = monthlyCapUsd()
  return scope === 'public' ? cap * PUBLIC_SHARE : cap
}

/** True when `usd` more would still fit under the scope's limit (read only; chargeX is the atomic guard). */
export async function hasHeadroom(usd: number, scope: SpendScope = 'public'): Promise<boolean> {
  const [row] = await sql`select usd from x_spend where month = ${currentMonth()}`
  return Number(row?.usd ?? 0) + usd <= limitFor(scope) + 1e-9
}

/** Atomically adds usd to this month's spend. False when it would pass the scope's limit (nothing is added). */
export async function chargeX(usd: number, scope: SpendScope = 'public'): Promise<boolean> {
  const cap = limitFor(scope)
  if (!Number.isFinite(usd) || usd < 0 || usd > cap) return false
  const amount = usd.toFixed(4)
  const rows = await sql`
    insert into x_spend (month, usd) values (${currentMonth()}, ${amount})
    on conflict (month) do update set usd = x_spend.usd + ${amount}::numeric
      where x_spend.usd + ${amount}::numeric <= ${cap}::numeric
    returning usd`
  return rows.length > 0
}

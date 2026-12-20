export const X_COSTS = { userRead: 0.01, postRead: 0.005, postsPerRead: 20 } as const

const DEFAULT_CAP = 20

/** Monthly cap in USD from KIT_X_MONTHLY_CAP_USD; falls back to 20 on missing or invalid values. */
export function monthlyCapUsd(): number {
  const raw = process.env.KIT_X_MONTHLY_CAP_USD
  if (raw === undefined || raw.trim() === '') return DEFAULT_CAP
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_CAP
}

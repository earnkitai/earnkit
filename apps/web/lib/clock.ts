/**
 * The app's "now". Outside production, KIT_NOW_OFFSET_MS (milliseconds, may be negative) moves it,
 * so e2e tests can pass booking clocks without waiting. In production the offset is always 0.
 */
export function now(): Date {
  return new Date(Date.now() + offsetMs())
}

function offsetMs(): number {
  if (process.env.NODE_ENV === 'production') return 0
  const raw = process.env.KIT_NOW_OFFSET_MS
  if (raw === undefined || raw.trim() === '') return 0
  const n = Number(raw)
  return Number.isFinite(n) ? n : 0
}

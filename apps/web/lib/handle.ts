const RESERVED = new Set([
  'home', 'explore', 'search', 'i', 'intent', 'settings', 'notifications', 'messages',
  'compose', 'login', 'signup', 'tos', 'privacy', 'share', 'hashtag',
])
const HANDLE_RE = /^[a-z0-9_]{1,15}$/

/** Lowercase X handle from "@Name", "x.com/name", "https://twitter.com/name/status/1" etc. Null when not a handle. */
export function normaliseHandle(input: string): string | null {
  if (typeof input !== 'string') return null
  let s = input.trim().toLowerCase()
  s = s.replace(/^https?:\/\//, '').replace(/^www\./, '')
  const m = s.match(/^(?:mobile\.)?(?:x|twitter)\.com\/(.*)$/)
  if (m) s = m[1].split(/[/?#]/)[0]
  s = s.replace(/^@/, '')
  return HANDLE_RE.test(s) && !RESERVED.has(s) ? s : null
}

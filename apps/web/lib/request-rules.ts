export type RequestRule = { kind: 'anyone' } | { kind: 'verified' } | { kind: 'min_followers'; min: number }

export const MAX_WONT_DO = 280
export const MAX_MIN_FOLLOWERS = 10_000_000
const SIGN_IN_AGAIN = 'Sign in with X again so we can check your account.'

/** The founder is checked against the creator's rule. Unknown data never passes a rule that needs it. */
export function canRequest(
  founder: { verified: boolean | null; followers: number | null },
  rule: RequestRule,
  creatorHandle = 'them',
): { ok: true } | { error: string } {
  if (rule.kind === 'anyone') return { ok: true }
  if (rule.kind === 'verified') {
    if (founder.verified === null) return { error: SIGN_IN_AGAIN }
    return founder.verified ? { ok: true } : { error: `Only verified X accounts can request @${creatorHandle}.` }
  }
  if (founder.followers === null) return { error: SIGN_IN_AGAIN }
  return founder.followers >= rule.min
    ? { ok: true }
    : { error: `@${creatorHandle} takes requests from accounts with ${rule.min.toLocaleString('en-US')}+ followers.` }
}

/** The line on the request sheet. Null when anyone can ask. */
export function ruleLine(rule: RequestRule): string | null {
  if (rule.kind === 'verified') return 'Verified X accounts only'
  if (rule.kind === 'min_followers') return `${rule.min.toLocaleString('en-US')}+ followers`
  return null
}

/** Read the stored columns back into a rule. Anything odd is 'anyone'. */
export function ruleFromRow(kind: unknown, min: unknown): RequestRule {
  if (kind === 'verified') return { kind: 'verified' }
  if (kind === 'min_followers' && typeof min === 'number' && min >= 1) return { kind: 'min_followers', min }
  return { kind: 'anyone' }
}

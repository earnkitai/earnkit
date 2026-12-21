export type AudienceInput = {
  followers: number | null
  typicalReach: number | null
  engagement: number | null
  reachP90: number | null
}

export type AudienceCheck = { key: 'views' | 'engagement' | 'steady'; ok: boolean; label: string }
export type Audience = { verdict: 'real' | 'inflated' | 'unknown'; checks: AudienceCheck[] }

// Starting values, tuned later.
export const AUDIENCE = { minViews: 0.02, minEngagement: 0.002, maxSpike: 8 }

const pct = (n: number) => `${Math.round(n * 1000) / 10}%`

/** Whether a creator's audience looks real, from numbers the worth lookup already has. Any missing input: unknown. */
export function audience(p: AudienceInput): Audience {
  const { followers, typicalReach, engagement, reachP90 } = p
  if (followers == null || typicalReach == null || engagement == null || reachP90 == null) return { verdict: 'unknown', checks: [] }
  if (!(followers > 0) || !(typicalReach > 0)) return { verdict: 'unknown', checks: [] }
  const views = typicalReach / followers
  const checks: AudienceCheck[] = [
    { key: 'views', ok: views >= AUDIENCE.minViews, label: `${pct(views)} of followers see a typical post` },
    { key: 'engagement', ok: engagement >= AUDIENCE.minEngagement, label: `${pct(engagement)} engage` },
    { key: 'steady', ok: reachP90 / typicalReach <= AUDIENCE.maxSpike, label: 'Steady, not one viral post' },
  ]
  return { verdict: checks.every((c) => c.ok) ? 'real' : 'inflated', checks }
}

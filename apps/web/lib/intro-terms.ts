/** The choices and words of an intro request, for the steps, the home page, the docs and the connector. Safe in the browser. */

/** "acme.com" for https://www.acme.com/x */
export const hostOf = (site: string): string => { try { return new URL(site).hostname.replace(/^www\./, '') } catch { return '' } }

/** Dollars for one meeting that happens. */
export const INTRO_PRICE = 400
export const INTRO_TERMS = `It's free to ask. A meeting is $${INTRO_PRICE}, and you get it all back if they're not the right person, or if you don't meet.`

/** Who they would love to meet, and which one they are themselves (kind): one list, so the two can be matched. Six and their own words: more is a list to read, not a tap. */
export const MEET_LABEL = {
  founders: 'Startup founders',
  crypto: 'Crypto founders',
  developers: 'Developers',
  ai: 'AI teams',
  marketing: 'Marketing teams',
  shops: 'Online stores',
  other: 'Someone else',
} as const
/** The same six for "Which one are you?", and for how someone is named to the other side. Other says nothing by itself. */
export const KIND_LABEL: Record<Meet, string> = {
  founders: 'Startup founder', crypto: 'Crypto founder', developers: 'Developer', ai: 'AI team', marketing: 'Marketing team', shops: 'Online store', other: 'Someone else',
}
/** One of them, for "We found a developer". Not more than they told us: a team is not its lead. */
export const ONE_OF: Record<Meet, string> = {
  founders: 'startup founder', crypto: 'crypto founder', developers: 'developer', ai: 'someone on an AI team', marketing: 'someone on a marketing team', shops: 'someone with an online store', other: 'someone',
}
/** What someone builds, and what someone needs: one list, so the two can be matched. */
export const FIELD_LABEL = {
  devtools: 'Dev tools',
  ai: 'AI tools',
  security: 'Security',
  finance: 'Finance',
  growth: 'Marketing',
  hiring: 'Hiring',
  design: 'Design',
  other: 'Something else',
} as const
/** The same, as it reads after "needs". Null for their own words: those stay out of every sentence of ours. */
export const NEED_WORDS: Record<keyof typeof FIELD_LABEL, string | null> = {
  devtools: 'a dev tool', ai: 'an AI tool', security: 'a security tool', finance: 'a finance tool', growth: 'a marketing tool', hiring: 'a hiring tool', design: 'a design tool', other: null,
}
export type Meet = keyof typeof MEET_LABEL
export type Field = keyof typeof FIELD_LABEL
export const MEETS = Object.keys(MEET_LABEL) as Meet[]
export const FIELDS = Object.keys(FIELD_LABEL) as Field[]
export const isMeet = (v: unknown): v is Meet => typeof v === 'string' && Object.hasOwn(MEET_LABEL, v)
export const isField = (v: unknown): v is Field => typeof v === 'string' && Object.hasOwn(FIELD_LABEL, v)
/** Most picks in one step. */
export const MAX_PICKS = 3
export const MAX_SITE = 200
/** Their own words for "Someone else" and "Something else". */
export const MAX_OTHER = 60
export type Other = { kind?: string; meets?: string; builds?: string; needs?: string }
export const MAX_NAME = 60
/** The line that completes "[Name] makes ...". */
export const MAX_MAKES = 120
/** What the person met says after their yes. The founder sees both before paying. */
export const TEAM_LABEL = { solo: 'Just me', small: '2 to 10', medium: '11 to 50', large: 'More than 50' } as const
export const TIMING_LABEL = { month: 'This month', soon: 'Soon', looking: 'Just looking' } as const
export type Team = keyof typeof TEAM_LABEL
export type Timing = keyof typeof TIMING_LABEL
export const isTeam = (v: unknown): v is Team => typeof v === 'string' && Object.hasOwn(TEAM_LABEL, v)
export const isTiming = (v: unknown): v is Timing => typeof v === 'string' && Object.hasOwn(TIMING_LABEL, v)
/** The six to tap. For needs, design takes the place of what they build themselves. */
export const MEET_TILES = MEETS.filter((m) => m !== 'other')
export const BUILD_TILES = FIELDS.filter((f) => f !== 'other' && f !== 'design')
export const needTiles = (builds: Field | null): Field[] => BUILD_TILES.map((f) => (f === builds ? 'design' : f))

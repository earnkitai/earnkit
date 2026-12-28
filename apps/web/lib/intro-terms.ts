/** The choices and words of an intro request, for the steps, the home page, the docs and the connector. Safe in the browser. */

/** Dollars for one meeting that happens. */
export const INTRO_PRICE = 400
export const INTRO_TERMS = `It's free to ask. A meeting is $${INTRO_PRICE}, and you get it all back if they're not the right person, or if you don't meet.`

/** Who they would love to meet. Six and their own words: more is a list to read, not a tap. */
export const MEET_LABEL = {
  founders: 'Startup founders',
  crypto: 'Crypto founders',
  developers: 'Developers',
  ai: 'AI teams',
  marketing: 'Marketing teams',
  shops: 'Online stores',
  other: 'Someone else',
} as const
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
export type Other = { meets?: string; builds?: string; needs?: string }
/** The six to tap. For needs, design takes the place of what they build themselves. */
export const MEET_TILES = MEETS.filter((m) => m !== 'other')
export const BUILD_TILES = FIELDS.filter((f) => f !== 'other' && f !== 'design')
export const needTiles = (builds: Field | null): Field[] => BUILD_TILES.map((f) => (f === builds ? 'design' : f))

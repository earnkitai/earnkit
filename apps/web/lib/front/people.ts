import { listCallPeople, type CallPerson } from '../calls/list'
import { bioLine } from '../creator-page'
import { ROLE_LABEL } from '../calls/choices'

/**
 * Who the calls home page shows, and whether it is the home page yet. Everyone on it really takes calls: they come from
 * the same public list as /people, so never a booking link or an email.
 */

/** The calls page becomes / from this many people with calls on. */
export const CALLS_HOME_MIN = 5
/** More than the page has room for, so people without a photo can be passed over. */
const READ = 12
const KEEP_MS = 5 * 60_000
/** After a failed read, what was known stands this long before the next try. */
const RETRY_MS = 30_000
/** The nav and footer of every page ask this, so a slow database holds a page up no longer than this. */
const PATIENCE_MS = 1_000

type Kept = { until: number; people: CallPerson[]; read: Promise<CallPerson[]> | null }
// On globalThis: Next builds each page with its own copy of this module.
const g = globalThis as typeof globalThis & { __kitFront?: Kept }

const keepMs = (): number => {
  const raw = process.env.KIT_HOME_CACHE_MS
  const n = raw?.trim() ? Number(raw) : NaN
  return Number.isFinite(n) && n >= 0 ? n : KEEP_MS
}

/** The first people of the public list, read at most every five minutes however many visits there are. Never throws. */
export async function frontPeople(read: () => Promise<CallPerson[]> = () => listCallPeople({ limit: READ })): Promise<CallPerson[]> {
  const k = (g.__kitFront ??= { until: 0, people: [], read: null })
  if (Date.now() < k.until) return k.people
  k.read ??= (async () => {
    try {
      k.people = await read()
      k.until = Date.now() + keepMs()
    } catch (e) {
      console.error(`calls home: ${e instanceof Error ? e.name : 'read failed'}`)
      k.until = Date.now() + Math.min(RETRY_MS, keepMs())
    } finally {
      k.read = null
    }
    return k.people
  })()
  if (k.until === 0) return k.read // the first read: there is nothing older to show
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<CallPerson[]>((r) => { timer = setTimeout(() => r(k.people), PATIENCE_MS) })
  return Promise.race([k.read, late]).finally(() => clearTimeout(timer))
}

export function forgetFrontPeopleForTests(): void {
  g.__kitFront = undefined
}

/** KIT_CALLS_HOME=on or off decides; anything else leaves it to how many people take calls. */
export function isCallsHome(people: number, setting: string | undefined = process.env.KIT_CALLS_HOME): boolean {
  const s = setting?.trim().toLowerCase()
  if (s === 'on') return true
  if (s === 'off') return false
  return people >= CALLS_HOME_MIN
}

/** Whether / is the calls page, which is also when Find people is the main link. */
export async function callsHomeOn(): Promise<boolean> {
  return isCallsHome((await frontPeople()).length)
}

/** One person as the home page shows them. Built field by field, because it is sent to the browser. */
export type FrontPerson = { handle: string; name: string; first: string; avatarUrl: string | null; roles: string; line: string; price: string; topics: CallPerson['for'] }

const frontPerson = (p: CallPerson): FrontPerson => {
  const roles = p.roles.map((r, i) => (i ? ROLE_LABEL[r].toLowerCase() : ROLE_LABEL[r])).join(' and ')
  const name = p.name.trim() || p.handle
  return { handle: p.handle, name, first: name.split(/\s+/)[0], avatarUrl: p.avatarUrl, roles, line: bioLine(p.bio) ?? roles, price: `$${p.price.toLocaleString('en-US')}`, topics: p.for }
}

/**
 * Who goes where: `star` is on the ask, call and closing cards, `list` under People worth meeting, `towers` in the
 * city. People with a photo and a bio come first, else in the list's own order (most followed first). With few people
 * the lists are short, and with nobody `star` is null.
 */
export function pickFront(people: readonly CallPerson[]): { star: FrontPerson | null; list: FrontPerson[]; towers: FrontPerson[] } {
  const full = (p: CallPerson) => (p.avatarUrl ? 2 : 0) + (bioLine(p.bio) ? 1 : 0)
  const all = [...people].sort((a, b) => full(b) - full(a)).map(frontPerson)
  return { star: all[0] ?? null, list: all.slice(0, 3), towers: all.slice(0, 4) }
}

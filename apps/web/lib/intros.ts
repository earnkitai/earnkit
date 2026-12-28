import { isOwner } from './booking/admin'
import { sql } from './db'
import { checkEmail, normaliseEmail } from './home'
import { FIELD_LABEL, INTRO_PRICE, MAX_OTHER, MAX_PICKS, MAX_SITE, MEET_LABEL, isField, isMeet, type Field, type Meet, type Other } from './intro-terms'
import { tellOwner } from './notify'
import { makeLimiter } from './rate-limit'

/** Intros (v8.1): a founder says who they would like to meet, and a person at EarnKit looks for a match (kit.intro_requests). */

const HOUR_MS = 3600_000
/** Requests an hour from one address or one email. */
export const INTROS_PER_HOUR = 5
/** Requests an hour through assistants together: many people share an assistant's address. */
export const AGENT_INTROS_PER_HOUR = 60

type Limiter = ReturnType<typeof makeLimiter>
/** One store per process, even across route bundles. */
const g = globalThis as { __kitIntros?: Limiter; __kitAgentIntros?: Limiter }
const left: Limiter = (k) => (g.__kitIntros ??= makeLimiter(INTROS_PER_HOUR, HOUR_MS, 10_000, { evict: true }))(k)
const agentsLeft: Limiter = (k) => (g.__kitAgentIntros ??= makeLimiter(AGENT_INTROS_PER_HOUR, HOUR_MS))(k)
export function forgetIntroLimitsForTests(): void {
  g.__kitIntros = g.__kitAgentIntros = undefined
}

export type IntroInput = { meets: Meet[]; builds: Field; needs: Field[]; other?: Other; site: string; email: string }
/** ip: clientIp of a visitor. Null for an assistant, whose address is not the founder's. */
export type IntroAsker = { ip: string | null; xUserId?: string | null }

const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '')
/** The known keys once each, or null when there is anything else or too many. */
function picks<T extends string>(v: unknown, is: (x: unknown) => x is T): T[] | null {
  if (!Array.isArray(v) || !v.every(is)) return null
  const once = [...new Set(v)]
  return once.length <= MAX_PICKS ? once : null
}
/** "acme.com" or a full address, as https://host/path. Null when it isn't one. */
function siteOf(v: string): string | null {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`)
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !/^[^.]+(\.[^.]+)+$/.test(u.hostname)) return null
    return `https://${u.host}${u.pathname.replace(/\/$/, '')}`
  } catch {
    return null
  }
}

const list = (v: string[]) => v.join(', ')

/** Saves a request and tells the owner. field: which box the error is about. */
export async function askForIntro(input: IntroInput, who: IntroAsker): Promise<{ ok: true } | { error: string; field?: keyof IntroInput }> {
  const meets = picks(input?.meets, isMeet)
  if (!meets?.length) return { error: 'Who would you love to meet?', field: 'meets' }
  if (!isField(input?.builds)) return { error: 'What do you build?', field: 'builds' }
  const builds = input.builds
  const needs = picks(input?.needs, isField)
  if (!needs) return { error: `Up to ${MAX_PICKS} is enough.`, field: 'needs' }
  const other: Other = {}
  for (const [k, on] of [['meets', meets.includes('other')], ['builds', builds === 'other'], ['needs', needs.includes('other')]] as const) {
    if (!on) continue
    const words = clean(input.other?.[k])
    if (!/[\p{L}\p{N}]/u.test(words)) return { error: k === 'meets' ? 'Who is it?' : 'What is it?', field: k }
    if (words.length > MAX_OTHER) return { error: `There's room for ${MAX_OTHER} characters here.`, field: k }
    other[k] = words
  }
  const site = siteOf(clean(input?.site))
  if (!site || site.length > MAX_SITE) return { error: "Add your website, so they can see what you build.", field: 'site' }
  const raw = clean(input?.email)
  if (!raw) return { error: 'Add your email, so we can write.', field: 'email' }
  const email = checkEmail(raw) ? null : normaliseEmail(raw)
  if (!email || email.length > 254) return { error: "We couldn't read that email address.", field: 'email' }
  const keys = [`e:${email.toLowerCase()}`, ...(who.ip ? [`ip:${who.ip}`] : [])]
  const some = keys.map((k) => left(k)).every(Boolean)
  if (!some || (!who.ip && !agentsLeft('all'))) return { error: 'We have a few from you already, thank you. You can send more in an hour.' }
  const via = who.ip ? 'web' : 'agent'
  const [row] = await sql`insert into intro_requests (meets, builds, needs, other, site, email, via, x_user_id) values (${meets}, ${builds}, ${needs}, ${sql.json(other)}, ${site}, ${email}, ${via}, ${who.xUserId || null}) returning id`
  // The request is saved and on /admin whatever happens to this email.
  tellOwner(
    {
      kind: 'owner_alert', to: 'owner', path: '/admin', cta: 'Open admin', paid: false,
      subject: 'Someone would like an intro', amount: `$${INTRO_PRICE}`, money: 'New intro request', headline: `Would love to meet: ${list(meets.map((m) => (m === 'other' && other.meets) || MEET_LABEL[m]))}`, note: null,
      details: [['Builds', other.builds ?? FIELD_LABEL[builds]], ['Needs', list(needs.map((n) => (n === 'other' && other.needs) || FIELD_LABEL[n])) || 'Nothing now'], ['Site', site], ['Email', email], ['From', via === 'web' ? 'The site' : 'An assistant']],
    },
    `intro:${row.id}`,
  )
  return { ok: true }
}

export type IntroRequest = { id: number; meets: Meet[]; builds: Field; needs: Field[]; other: Other; site: string; email: string; via: 'web' | 'agent'; at: Date }

/** For /admin, newest first. Null unless the owner asks. */
export async function introRequests(ownerXId: string | null | undefined, limit = 200): Promise<IntroRequest[] | null> {
  if (!isOwner(ownerXId)) return null
  const rows = await sql`select id, meets, builds, needs, other, site, email, via, at from intro_requests order by id desc limit ${limit}`
  return rows.map((r) => ({ id: Number(r.id), meets: r.meets, builds: r.builds, needs: r.needs, other: r.other, site: r.site, email: r.email, via: r.via, at: r.at }))
}

/** Deletes one request: it is done with, or someone asked us to. */
export async function deleteIntroRequest(ownerXId: string | null | undefined, id: number): Promise<{ ok: true } | { error: string }> {
  if (!isOwner(ownerXId)) return { error: "You can't do that." }
  if (!Number.isSafeInteger(id)) return { error: 'That request is gone.' }
  await sql`delete from intro_requests where id = ${id}`
  return { ok: true }
}

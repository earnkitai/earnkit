import { sql } from '../db'
import { now as clockNow } from '../clock'
import { checkEmail, normaliseEmail } from '../home'
import { isField, isMeet, MAX_NAME, MAX_OTHER, MAX_PICKS, MAX_SITE, type Field, type Meet, type Other } from '../intro-terms'
import { makeLimiter } from '../rate-limit'
import { DAY_MS, inTx, oneAtATime, SIGN_IN, type Asker, type DueEmail } from './base'
import { CONFIRM_DAYS, type Link, type LinkKind } from './links'

/**
 * The people of the intros (v8.1): what they build, who they would love to meet, what they need. An X account has one row.
 * Someone without one gives an email address: what they send waits in a row of its own, which nothing uses, until the link we
 * mail to that address is opened and confirmed. So nobody can sign somebody else up, or change what they said.
 */

const HOUR_MS = 3600_000
/** Forms an hour from one address or one email. */
export const INTROS_PER_HOUR = 5

type Limiter = ReturnType<typeof makeLimiter>
/** One store per process, even across route bundles. */
const g = globalThis as { __kitIntros?: Limiter }
const left: Limiter = (k) => (g.__kitIntros ??= makeLimiter(INTROS_PER_HOUR, HOUR_MS, 10_000, { evict: true }))(k)
export function forgetIntroLimitsForTests(): void {
  g.__kitIntros = undefined
}

/** As the form sends it. kind: what they are themselves, null when not answered. name: only without an X account. */
export type PersonInput = { kind: Meet | null; meets: Meet[]; builds: Field; needs: Field[]; other?: Other; site: string; email: string; name?: string }
export type Refused = { error: string; field?: keyof PersonInput }

const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '')
const hasWord = (s: string) => /[\p{L}\p{N}]/u.test(s)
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
/** Their own words where they picked "Something else" (or someone), and only there. */
function ownWords(input: Other | undefined, on: Record<keyof Other, boolean>): Other | Refused {
  const other: Other = {}
  for (const k of ['kind', 'meets', 'builds', 'needs'] as const) {
    if (!on[k]) continue
    const words = clean(input?.[k])
    if (!hasWord(words)) return { error: k === 'meets' ? 'Who is it?' : 'What is it?', field: k }
    if (words.length > MAX_OTHER) return { error: `There's room for ${MAX_OTHER} characters here.`, field: k }
    other[k] = words
  }
  return other
}

type Answers = { kind: Meet; meets: Meet[]; builds: Field; needs: Field[]; other: Other; site: string; email: string }

/** What the form says, checked and tidied; or what is wrong with it, and in which box. */
function checked(input: PersonInput): Refused | (Answers & { error?: undefined }) {
  const meets = picks(input?.meets, isMeet)
  if (!meets?.length) return { error: 'Who would you love to meet?', field: 'meets' }
  if (!isMeet(input?.kind)) return { error: 'Which one are you?', field: 'kind' }
  if (!isField(input?.builds)) return { error: 'What do you build?', field: 'builds' }
  const needs = picks(input?.needs, isField)
  if (!needs) return { error: `Up to ${MAX_PICKS} is enough.`, field: 'needs' }
  const other = ownWords(input.other, { kind: input.kind === 'other', meets: meets.includes('other'), builds: input.builds === 'other', needs: needs.includes('other') })
  if ('error' in other) return other
  const site = siteOf(clean(input?.site))
  if (!site || site.length > MAX_SITE) return { error: 'Add your website, so they can see what you build.', field: 'site' }
  const raw = clean(input?.email)
  if (!raw) return { error: 'Add your email, so we can write.', field: 'email' }
  const email = checkEmail(raw) ? null : normaliseEmail(raw)
  if (!email || email.length > 254) return { error: "We couldn't read that email address.", field: 'email' }
  return { kind: input.kind, meets, builds: input.builds, needs, other, site, email }
}

// ---- who is asking ----

/** The row of whoever is asking: their X account's, or the one their link is for (if that kind of link will do). Null for nobody. */
export async function personIdOf(who: Asker, kinds: LinkKind[] = ['person', 'intro']): Promise<number | null> {
  if (who.xUserId) {
    const [p] = await sql`select id from intro_people where x_user_id = ${who.xUserId}`
    if (p) return Number(p.id)
  }
  if (!who.link || !kinds.includes(who.link.kind)) return null
  const [p] = await sql`select id from intro_people where id = ${who.link.personId} and confirmed_at is not null`
  return p ? Number(p.id) : null
}

// ---- saving ----

/**
 * Saves the whole form, new or again. With an X account it counts at once. Without one it waits, and the one email due asks
 * that address to confirm; the answer is the same whether or not we know the address. Someone back through their own link
 * (person) who keeps their address needs no second one. ip: clientIp of the visitor.
 */
export async function savePerson(input: PersonInput, who: Asker & { ip: string }, now: Date = clockNow()): Promise<{ ok: true; confirm: boolean; emails: DueEmail[] } | Refused> {
  const p = checked(input)
  if (p.error !== undefined) return p
  const answers = { kind: p.kind, meets: p.meets, builds: p.builds, needs: p.needs, site: p.site, email: p.email, updated_at: now }

  if (who.xUserId) {
    const [x] = await sql`select handle, name, avatar_url from creators where x_user_id = ${who.xUserId}`
    if (!x) return { error: SIGN_IN }
    if (!allowed(p.email, who.ip)) return { error: TOO_MANY }
    const name = (clean(x.name) || clean(x.handle)).slice(0, MAX_NAME)
    // They asked us to write, so emails are on again.
    const row = { ...answers, other: sql.json(p.other), name, photo_url: x.avatar_url ?? null, handle: x.handle, emails_off: false }
    await sql`insert into intro_people ${sql({ ...row, x_user_id: who.xUserId, confirmed_at: now, created_at: now })}
      on conflict (x_user_id) do update set ${sql(row)}`
    return { ok: true, confirm: false, emails: [] }
  }

  const name = clean(input?.name)
  if (!hasWord(name)) return { error: 'Add your name.', field: 'name' }
  if (name.length > MAX_NAME) return { error: `There's room for ${MAX_NAME} characters here.`, field: 'name' }
  if (!allowed(p.email, who.ip)) return { error: TOO_MANY }
  const row = { ...answers, other: sql.json(p.other), name }
  const me = await personIdOf(who, ['person'])
  if (me) {
    const same = await sql`update intro_people set ${sql({ ...row, emails_off: false })}
      where id = ${me} and x_user_id is null and lower(email) = lower(${p.email}) returning id`
    if (same.length) return { ok: true, confirm: false, emails: [] }
  }
  await sql`delete from intro_people where confirmed_at is null and created_at < ${new Date(now.getTime() - CONFIRM_DAYS * DAY_MS)}`
  const [made] = await sql`insert into intro_people ${sql({ ...row, created_at: now })} returning id`
  const id = Number(made.id)
  return { ok: true, confirm: true, emails: [{ kind: 'confirm', key: `confirm:${id}`, to: [id], code: null }] }
}

const TOO_MANY = 'We have a few from you already, thank you. You can send more in an hour.'
/** Counts this form against both the email and the visitor's address. */
const allowed = (email: string, ip: string) => [`e:${email.toLowerCase()}`, `ip:${ip}`].map((k) => left(k)).every(Boolean)

const OLD_LINK = 'This link has been used or is too old. Fill in the form again, and we will send a new one.'

/**
 * The button behind the confirm link: what was sent with that address counts from now on. An address we know keeps its row,
 * with the new answers. personId: for a person link in their cookie. Pressing twice is fine.
 */
export async function confirmPerson(link: Link | null, now: Date = clockNow()): Promise<{ ok: true; personId: number } | { error: string }> {
  if (link?.kind !== 'confirm') return { error: OLD_LINK }
  return inTx(async (tx) => {
    // One address at a time: two links for it may be pressed together.
    await oneAtATime(tx, 'confirm')
    const [w] = await tx`select * from intro_people where id = ${link.personId} and x_user_id is null`
    if (!w) return { error: OLD_LINK }
    if (w.confirmed_at) return { ok: true as const, personId: Number(w.id) }
    const [known] = await tx`select id from intro_people where lower(email) = lower(${w.email}) and x_user_id is null and confirmed_at is not null`
    const id = Number(known?.id ?? w.id)
    if (known) {
      await tx`update intro_people k set name = w.name, kind = w.kind, meets = w.meets, builds = w.builds, needs = w.needs, other = w.other,
          site = w.site, email = w.email, emails_off = false, updated_at = ${now}
        from intro_people w where k.id = ${id} and w.id = ${w.id}`
    } else await tx`update intro_people set confirmed_at = ${now}, updated_at = ${now} where id = ${id}`
    // The others would put older answers back.
    await tx`delete from intro_people where lower(email) = lower(${w.email}) and confirmed_at is null`
    return { ok: true as const, personId: id }
  })
}

// ---- settings ----

/** What they need now. None: nobody is introduced to them until they say so. */
export async function setNeeds(who: Asker, input: { needs: Field[]; other?: string }, now: Date = clockNow()): Promise<{ ok: true } | Refused> {
  const needs = picks(input?.needs, isField)
  if (!needs) return { error: `Up to ${MAX_PICKS} is enough.`, field: 'needs' }
  const other = ownWords({ needs: input.other }, { kind: false, meets: false, builds: false, needs: needs.includes('other') })
  if ('error' in other) return other
  const id = await personIdOf(who)
  if (!id) return { error: SIGN_IN }
  await sql`update intro_people set needs = ${needs}, other = (other - 'needs') || ${sql.json(other)}, updated_at = ${now} where id = ${id}`
  return { ok: true }
}

/** The switch "Show me on EarnKit". Off until they turn it on themselves. */
export async function setShown(who: Asker, on: boolean, now: Date = clockNow()): Promise<{ ok: true } | { error: string }> {
  const id = await personIdOf(who)
  if (!id) return { error: SIGN_IN }
  await sql`update intro_people set shown = ${on === true}, updated_at = ${now} where id = ${id}`
  return { ok: true }
}

/** "Stop these emails". Nobody is matched with them either, as an email is the only way to ask. Sending the form again turns them on. */
export async function stopEmails(who: Asker, now: Date = clockNow()): Promise<{ ok: true } | { error: string }> {
  // The link in the email says whose emails, whoever is signed in on this browser.
  const id = who.link?.kind === 'off' ? await personIdOf({ link: who.link }, ['off']) : await personIdOf(who)
  if (!id) return { error: SIGN_IN }
  await sql`update intro_people set emails_off = true, updated_at = ${now} where id = ${id}`
  return { ok: true }
}

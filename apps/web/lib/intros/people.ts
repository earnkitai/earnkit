import { sql } from '../db'
import { now as clockNow } from '../clock'
import { checkEmail, normaliseEmail } from '../home'
import { isField, isMeet, MAX_NAME, MAX_OTHER, MAX_PICKS, MAX_SITE, type Field, type Meet, type Other } from '../intro-terms'
import { makeLimiter } from '../rate-limit'
import { DAY_MS, inTx, oneAtATime, SIGN_IN, type Asker, type DueEmail, type Tx } from './base'
import { addressKey, CONFIRM_DAYS, type Link, type LinkKind } from './links'

/**
 * The people of the intros (v8.1): what they build, who they would love to meet, what they need. An X account has one row.
 * Someone without one has a row for each form they sent, and one row per address once that is confirmed.
 *
 * Nobody can sign somebody else up. Signing in with X says nothing about an email address, so for everyone a new or changed
 * address is pending until the link we mail to it is opened and its button pressed. Matching and every other email use the
 * confirmed one only, which stays in use while a change waits. "Stop these emails" belongs to the address, not to a row: only
 * confirming that address again undoes it. No answer here tells whether we know an address, or whether it stopped our emails.
 */

const HOUR_MS = 3600_000
/** Forms an hour from one visitor, and for one email address. */
export const INTROS_PER_HOUR = 5
/** Confirm emails to one address in 24 hours, whoever asks. Counted in the database: the limits above are forgotten at each deploy. */
export const CONFIRMS_A_DAY = 3

type Limiter = ReturnType<typeof makeLimiter>
/** One store of each per process, even across route bundles. Two, so a crowd of made-up addresses never pushes out the visitors. */
const g = globalThis as { __kitIntroIps?: Limiter; __kitIntroEmails?: Limiter }
const perHour = () => makeLimiter(INTROS_PER_HOUR, HOUR_MS, 10_000, { evict: true })
const ipLeft: Limiter = (k) => (g.__kitIntroIps ??= perHour())(k)
const emailLeft: Limiter = (k) => (g.__kitIntroEmails ??= perHour())(k)
export function forgetIntroLimitsForTests(): void {
  g.__kitIntroIps = g.__kitIntroEmails = undefined
}
const TOO_MANY = 'We have a few from you already, thank you. You can send more in an hour.'
/** The visitor first: a refused one never touches the count of an address, which may be somebody else's. */
const allowed = (email: string, ip: string) => ipLeft(ip) && emailLeft(email.toLowerCase())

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
  const [p] = await sql`select id from intro_people where id = ${who.link.personId} and email is not null`
  return p ? Number(p.id) : null
}

// ---- addresses ----

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase()
const keyOf = (email: string) => addressKey(email.toLowerCase())

/** Which of these addresses stopped our emails, in lowercase. Every email but confirm asks this first. */
export async function stoppedOf(emails: string[], db: Tx | typeof sql = sql): Promise<Set<string>> {
  if (!emails.length) return new Set()
  const rows = await db`select address from intro_addresses where address in ${db(emails.map(keyOf))} and stopped_at is not null`
  const keys = new Set(rows.map((r) => r.address))
  return new Set(emails.map((e) => e.toLowerCase()).filter((e) => keys.has(addressKey(e))))
}

/** Takes one of the address's confirm emails of today. False when they are used up. One statement, so two at once can't share one. */
async function takeConfirm(tx: Tx, email: string, now: Date): Promise<boolean> {
  const dayAgo = new Date(now.getTime() - DAY_MS)
  const rows = await tx`insert into intro_addresses as a (address, confirms) values (${keyOf(email)}, array[${now}::timestamptz])
    on conflict (address) do update set confirms = array(select t from unnest(a.confirms) t where t > ${dayAgo}) || ${now}::timestamptz
    where (select count(*) from unnest(a.confirms) t where t > ${dayAgo}) < ${CONFIRMS_A_DAY} returning address`
  return rows.length > 0
}
const confirmDue = (id: number, address: string, now: Date): DueEmail => ({ kind: 'confirm', key: `confirm:${id}:${addressKey(address)}:${now.getTime()}`, to: [id], code: null, address })

// ---- saving ----

/** confirm: a link is on its way to that address, or today's three already are (then none is due, and the answer is the same). */
export type Saved = { ok: true; confirm: boolean; emails: DueEmail[] }

/**
 * Saves the whole form, new or again. The answers of an X account, or of someone back through their own link (person), count at
 * once; a new or changed address waits. Anyone else's form waits as a whole. ip: clientIp of the visitor.
 */
export async function savePerson(input: PersonInput, who: Asker & { ip: string }, now: Date = clockNow()): Promise<Saved | Refused> {
  const p = checked(input)
  if (p.error !== undefined) return p
  const answers = { kind: p.kind, meets: p.meets, builds: p.builds, needs: p.needs, other: sql.json(p.other), site: p.site, updated_at: now }

  if (who.xUserId) {
    const [x] = await sql`select handle, name, avatar_url from creators where x_user_id = ${who.xUserId}`
    if (!x) return { error: SIGN_IN }
    if (!allowed(p.email, who.ip)) return { error: TOO_MANY }
    const row = { ...answers, name: (clean(x.name) || clean(x.handle)).slice(0, MAX_NAME), photo_url: x.avatar_url ?? null, handle: x.handle }
    return inTx(async (tx) => {
      const [r] = await tx`insert into intro_people ${tx({ ...row, x_user_id: who.xUserId!, pending_email: p.email, created_at: now })}
        on conflict (x_user_id) do update set ${tx(row)} returning id`
      return saveAddress(tx, Number(r.id), p.email, now)
    })
  }

  const name = clean(input?.name)
  if (!hasWord(name)) return { error: 'Add your name.', field: 'name' }
  if (name.length > MAX_NAME) return { error: `There's room for ${MAX_NAME} characters here.`, field: 'name' }
  if (!allowed(p.email, who.ip)) return { error: TOO_MANY }
  const me = await personIdOf(who, ['person'])
  return inTx(async (tx) => {
    if (me) {
      const mine = await tx`update intro_people set ${tx({ ...answers, name })} where id = ${me} and x_user_id is null returning id`
      if (mine.length) return saveAddress(tx, me, p.email, now)
    }
    await tx`delete from intro_people where x_user_id is null and email is null and created_at < ${new Date(now.getTime() - CONFIRM_DAYS * DAY_MS)}`
    // Without a link to confirm it, a waiting row could never count.
    if (!(await takeConfirm(tx, p.email, now))) return { ok: true as const, confirm: true, emails: [] }
    const [made] = await tx`insert into intro_people ${tx({ ...answers, name, pending_email: p.email, created_at: now })} returning id`
    return { ok: true as const, confirm: true, emails: [confirmDue(Number(made.id), p.email, now)] }
  })
}

/** The address of a row that counts already: nothing to do when it is their confirmed one, else it waits beside that one. */
async function saveAddress(tx: Tx, id: number, email: string, now: Date): Promise<Saved> {
  const [r] = await tx`select email, pending_email from intro_people where id = ${id} for update`
  if (same(r.email, email)) {
    // Back to the old address: a change that waited is off. (The same address waiting is confirmAgain's, and stays.)
    if (!same(r.pending_email, email)) await tx`update intro_people set pending_email = null where id = ${id}`
    return { ok: true, confirm: false, emails: [] }
  }
  await tx`update intro_people set pending_email = ${email} where id = ${id}`
  return { ok: true, confirm: true, emails: (await takeConfirm(tx, email, now)) ? [confirmDue(id, email, now)] : [] }
}

/**
 * "Send the link again", and the only way back after "Stop these emails": a new confirm email to the address that waits, or to
 * their own one that stopped.
 */
export async function confirmAgain(who: Asker & { ip: string }, now: Date = clockNow()): Promise<Saved | { error: string }> {
  if (!ipLeft(who.ip)) return { error: TOO_MANY }
  const id = await personIdOf(who)
  if (!id) return { error: SIGN_IN }
  return inTx(async (tx) => {
    const [r] = await tx`select email, pending_email from intro_people where id = ${id} for update`
    const email: string = r.pending_email ?? r.email
    if (!r.pending_email && !(await stoppedOf([email], tx)).size) return { ok: true as const, confirm: false, emails: [] }
    await tx`update intro_people set pending_email = ${email} where id = ${id}`
    return { ok: true as const, confirm: true, emails: (await takeConfirm(tx, email, now)) ? [confirmDue(id, email, now)] : [] }
  })
}

const OLD_LINK = 'This link has been used or is too old. Fill in the form again, and we will send a new one.'

/**
 * The button behind the confirm link (a POST: mail scanners open links). It counts for the row and the exact address it was
 * sent for. Someone without an X account whose address we know keeps that row, with the new answers. Pressing twice is fine.
 * personId: for a person link in their cookie; null for an X account, which signs in with X.
 */
export async function confirmPerson(link: Link | null, now: Date = clockNow()): Promise<{ ok: true; personId: number | null } | { error: string }> {
  if (link?.kind !== 'confirm') return { error: OLD_LINK }
  return inTx(async (tx) => {
    // Two links for one address may be pressed together.
    await oneAtATime(tx, 'confirm')
    const [w] = await tx`select * from intro_people where id = ${link.personId} for update`
    if (!w) return { error: OLD_LINK }
    if (!w.pending_email || addressKey(w.pending_email) !== link.address) {
      return w.email && addressKey(w.email) === link.address ? { ok: true as const, personId: w.x_user_id ? null : Number(w.id) } : { error: OLD_LINK }
    }
    const email: string = w.pending_email
    let id = Number(w.id)
    if (!w.x_user_id) {
      const [known] = await tx`select id from intro_people where lower(email) = lower(${email}) and x_user_id is null and id <> ${id}`
      if (known && w.email) return { error: 'You have a profile with this address already.' }
      if (known) {
        id = Number(known.id)
        await tx`update intro_people k set name = w.name, kind = w.kind, meets = w.meets, builds = w.builds, needs = w.needs, other = w.other, site = w.site
          from intro_people w where k.id = ${id} and w.id = ${w.id}`
      }
      // The others for this address would put older answers back.
      await tx`delete from intro_people where lower(pending_email) = lower(${email}) and x_user_id is null and email is null and id <> ${id}`
    }
    await tx`update intro_people set email = ${email}, pending_email = null, updated_at = ${now} where id = ${id}`
    await tx`update intro_addresses set stopped_at = null where address = ${keyOf(email)}`
    return { ok: true as const, personId: w.x_user_id ? null : id }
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

/**
 * "Stop these emails", for good, to one address: the one the link was sent to, whoever is signed in here and even if the row is
 * gone; or, from their own settings, their confirmed one. Nobody is matched with it either, as an email is the only way to ask.
 */
export async function stopEmails(who: Asker, now: Date = clockNow()): Promise<{ ok: true } | { error: string }> {
  let address = who.link?.kind === 'off' ? who.link.address : null
  if (!address) {
    const id = await personIdOf(who)
    if (!id) return { error: SIGN_IN }
    const [r] = await sql`select email from intro_people where id = ${id}`
    // Only an address waits, and it may be somebody else's: nothing is sent to it anyway.
    if (!r?.email) return { ok: true }
    address = keyOf(r.email)
  }
  await sql`insert into intro_addresses (address, stopped_at) values (${address}, ${now}) on conflict (address) do update set stopped_at = excluded.stopped_at`
  return { ok: true }
}

export type MySettings = { needs: Field[]; otherNeeds: string | null; shown: boolean; email: string | null; pendingEmail: string | null; emailsOff: boolean }
/** Their own settings, for them alone. emailsOff is about their confirmed address only: one they just typed says nothing. */
export async function mySettings(who: Asker): Promise<MySettings | null> {
  const id = await personIdOf(who)
  if (!id) return null
  const [r] = await sql`select needs, other, shown, email, pending_email from intro_people where id = ${id}`
  return { needs: r.needs, otherNeeds: r.other.needs ?? null, shown: r.shown, email: r.email, pendingEmail: r.pending_email, emailsOff: r.email ? (await stoppedOf([r.email])).size > 0 : false }
}

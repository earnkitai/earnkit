import { sql } from '../db'
import { now as clockNow } from '../clock'
import { plainEmail } from '../email-address'
import { SIGN_IN } from '../home'
import { isField, isMeet, MAX_NAME, MAX_OTHER, MAX_PICKS, MAX_SITE, type Field, type Meet, type Other } from '../intro-terms'
import { makeLimiter } from '../rate-limit'
import { DAY_MS, inTx, oneAtATime, queueConfirm, type Asker, type Tx } from './base'
import { addressKey, CONFIRM_DAYS, type Link, type LinkKind } from './links'

/**
 * The people of the intros (v8.1): what they build, who they would love to meet, what they need. One X account is one person,
 * and one confirmed address is one person (a unique index holds both).
 *
 * Nobody can sign somebody else up. Signing in with X says nothing about an email address, so for everyone a new or changed
 * address is pending until the link we mail to it is opened and its button pressed. Matching and every other email use the
 * confirmed one only, which stays in use while a change waits. "Stop these emails" belongs to the address, not to a row: only
 * a link its owner asked for afterwards (confirmAgain) undoes it. No answer tells whether we know an address, or whether it
 * stopped our emails, but for the page behind the link we mailed to it.
 */

const HOUR_MS = 3600_000
/** Forms an hour from one visitor. */
export const INTROS_PER_HOUR = 5
/** Links to one address in 24 hours, whoever asks. Counted in the database: the limit above is forgotten at each deploy. */
export const CONFIRMS_A_DAY = 3

type Limiter = ReturnType<typeof makeLimiter>
/** One store per process, even across route bundles. */
const g = globalThis as { __kitIntros?: Limiter }
const ipLeft: Limiter = (k) => (g.__kitIntros ??= makeLimiter(INTROS_PER_HOUR, HOUR_MS, 10_000, { evict: true }))(k)
export function forgetIntroLimitsForTests(): void {
  g.__kitIntros = undefined
}
const TOO_MANY = 'We have a few from you already, thank you. You can send more in an hour.'
/** True whoever asked for the three. */
export const LINKS_USED = 'We send at most three links a day to one address. Try again tomorrow.'

/** As the form sends it. kind: what they are themselves, null when not answered. name: only without an X account. */
export type PersonInput = { kind: Meet | null; meets: Meet[]; builds: Field; needs: Field[]; other?: Other; site: string; email: string; name?: string }
export type Refused = { error: string; field?: keyof PersonInput }

const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '')
const hasWord = (s: string) => /[\p{L}\p{N}]/u.test(s)
/** A name goes into subject lines to people who don't know them: no invisible or direction-changing characters. */
const cleanName = (v: unknown) => clean(typeof v === 'string' ? v.normalize('NFKC').replace(/\p{Cf}/gu, '') : '')
/** Anything a mail program could turn into a link. "J.R. Smith" is a name. */
const hasAddress = (s: string) => /[@/\\]|www\.|[\p{L}\p{N}-]\.\p{L}{2,}/iu.test(s)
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
  const email = plainEmail(raw)
  if (!email) return { error: "We couldn't read that email address.", field: 'email' }
  return { kind: input.kind, meets, builds: input.builds, needs, other, site, email }
}

// ---- who is asking ----

/** Whether this link was sent to the address this row has now. */
export const opens = (link: Link, row: { id: number; email: string | null }): boolean => link.personId === row.id && !!row.email && link.address === addressKey(row.email)

/**
 * The row of whoever is asking. A person link they opened comes first, also when this browser is signed in to an X account of
 * somebody else; then their X account's; then an intro link's. Null for nobody.
 */
export async function personIdOf(who: Asker, kinds: LinkKind[] = ['person', 'intro']): Promise<number | null> {
  const l = who.link && kinds.includes(who.link.kind) ? who.link : null
  const [linked] = l ? await sql`select id, email from intro_people where id = ${l.personId}` : []
  const byLink = l && linked && opens(l, { id: Number(linked.id), email: linked.email }) ? l.personId : null
  if (byLink && l!.kind === 'person') return byLink
  const [x] = who.xUserId ? await sql`select id from intro_people where x_user_id = ${who.xUserId}` : []
  return x ? Number(x.id) : byLink
}

// ---- addresses ----

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

/** Which of these addresses stopped our emails, in lowercase. */
export async function stoppedOf(emails: string[], db: Tx | typeof sql = sql): Promise<Set<string>> {
  if (!emails.length) return new Set()
  const rows = await db`select address from intro_addresses where address in ${db(emails.map(addressKey))} and stopped_at is not null`
  const keys = new Set(rows.map((r) => r.address))
  return new Set(emails.map((e) => e.toLowerCase()).filter((e) => keys.has(addressKey(e))))
}
export const hasStopped = async (email: string, db: Tx | typeof sql = sql) => (await stoppedOf([email], db)).size > 0

/** Takes one of the address's links of today. False when they are used up. One statement, so two at once can't share one. */
async function takeLink(tx: Tx, email: string, now: Date): Promise<boolean> {
  const dayAgo = new Date(now.getTime() - DAY_MS)
  const rows = await tx`insert into intro_addresses as a (address, confirms) values (${addressKey(email)}, array[${now}::timestamptz])
    on conflict (address) do update set confirms = array(select t from unnest(a.confirms) t where t > ${dayAgo}) || ${now}::timestamptz
    where (select count(*) from unnest(a.confirms) t where t > ${dayAgo}) < ${CONFIRMS_A_DAY} returning address`
  return rows.length > 0
}

// ---- saving ----

/** confirm: the address still has to be confirmed. The same for one that stopped our emails, which gets nothing. */
export type Saved = { ok: true; confirm: boolean }

/**
 * Saves the whole form, new or again. The answers of an X account, or of someone back through their own link (person), count at
 * once, and only a new address waits. Anyone else's form waits as a whole. ip: clientIp of the visitor.
 */
export async function savePerson(input: PersonInput, who: Asker & { ip: string }, now: Date = clockNow()): Promise<Saved | Refused> {
  const p = checked(input)
  if (p.error !== undefined) return p
  const me = await personIdOf(who, ['person'])
  const [mine] = me ? await sql`select x_user_id from intro_people where id = ${me}` : []
  const xUserId: string | null = mine ? mine.x_user_id : (who.xUserId ?? null)

  let is: { name: string; photo_url: string | null; handle: string | null }
  if (xUserId) {
    const [x] = await sql`select handle, name, avatar_url from creators where x_user_id = ${xUserId}`
    if (!x) return { error: SIGN_IN }
    const name = cleanName(x.name).slice(0, MAX_NAME)
    is = { name: hasWord(name) && !hasAddress(name) ? name : x.handle, photo_url: x.avatar_url, handle: x.handle }
  } else {
    is = { name: cleanName(input.name), photo_url: null, handle: null }
    if (!hasWord(is.name)) return { error: 'Add your name.', field: 'name' }
    if (is.name.length > MAX_NAME) return { error: `There's room for ${MAX_NAME} characters here.`, field: 'name' }
    if (hasAddress(is.name)) return { error: 'Just your name here. Your website has its own box.', field: 'name' }
  }
  if (!ipLeft(who.ip)) return { error: TOO_MANY }

  const row = { ...is, kind: p.kind, meets: p.meets, builds: p.builds, needs: p.needs, other: sql.json(p.other), site: p.site, updated_at: now }
  return inTx(async (tx): Promise<Saved | Refused> => {
    const [r] = me ? await tx`select email from intro_people where id = ${me} for update` : []
    const confirmed = same(r?.email, p.email)
    // Before anything is saved, and counted for an address that stopped too: the fourth try answers the same for every address.
    if (!confirmed && !(await takeLink(tx, p.email, now))) return { error: LINKS_USED, field: 'email' }
    const stopped = !confirmed && (await hasStopped(p.email, tx))

    let id: number
    if (me) {
      if (!r) return { error: SIGN_IN }
      // Back to their own address: a change that waited is off. (Their own one waiting again is confirmAgain's, and stays.)
      const pending = confirmed ? tx`case when lower(pending_email) = lower(email) then pending_email end` : tx`${p.email}`
      await tx`update intro_people set ${tx(row)}, pending_email = ${pending} where id = ${me}`
      id = me
    } else if (xUserId) {
      const first = { ...row, pending_email: p.email }
      // Their first form sent twice at once is one row.
      const [made] = await tx`insert into intro_people ${tx({ ...first, x_user_id: xUserId, created_at: now })} on conflict (x_user_id) do update set ${tx(first)} returning id`
      id = Number(made.id)
    } else {
      await tx`delete from intro_people where x_user_id is null and email is null and created_at < ${new Date(now.getTime() - CONFIRM_DAYS * DAY_MS)}`
      // Nothing will confirm it, so it is not kept.
      if (stopped) return { ok: true, confirm: true }
      const [made] = await tx`insert into intro_people ${tx({ ...row, pending_email: p.email, created_at: now })} returning id`
      id = Number(made.id)
    }
    if (!confirmed && !stopped) await queueConfirm(tx, id, addressKey(p.email), now)
    return { ok: true, confirm: !confirmed }
  })
}

/**
 * "Send the link again": to the address that waits, unless that one stopped our emails. And the only way back after "Stop these
 * emails": to their own confirmed one.
 */
export async function confirmAgain(who: Asker & { ip: string }, now: Date = clockNow()): Promise<Saved | { error: string }> {
  if (!ipLeft(who.ip)) return { error: TOO_MANY }
  const id = await personIdOf(who)
  if (!id) return { error: SIGN_IN }
  return inTx(async (tx): Promise<Saved | { error: string }> => {
    const [r] = await tx`select email, pending_email from intro_people where id = ${id} for update`
    const stopped = await stoppedOf([r.email, r.pending_email].filter(Boolean), tx)
    const off = (e: string | null) => !!e && stopped.has(e.toLowerCase())
    const waits: string | null = same(r.pending_email, r.email) ? null : r.pending_email
    // Their own address needs a link only when it stopped, or was asked to come back already.
    const own: string | null = off(r.email) || same(r.pending_email, r.email) ? r.email : null
    const to = waits && !off(waits) ? waits : own
    if (!to && !waits) return { ok: true, confirm: false }
    // Counted for a stopped one too, so that it answers like any other.
    if (!(await takeLink(tx, to ?? waits!, now))) return { error: LINKS_USED }
    if (to) {
      await tx`update intro_people set pending_email = ${to} where id = ${id}`
      await queueConfirm(tx, id, addressKey(to), now)
    }
    return { ok: true, confirm: true }
  })
}

// ---- confirming ----

const OLD_LINK = 'This link has been used or is too old. Fill in the form again, and we will send a new one.'
/** Said only behind the link, to someone who has just proved the mailbox is theirs. */
export const ALREADY_HERE = "You're already on EarnKit with this address."

/**
 * The row a confirm link is about. done: its address is confirmed already, also when that form has since become part of the row
 * that held the address; the email that was sent for it then points to that row (confirmPerson), so a second press finds it.
 */
async function behind(db: Tx | typeof sql, link: Link | null): Promise<{ row: Record<string, any>; done: boolean } | null> {
  if (link?.kind !== 'confirm') return null
  const is = (email: string | null) => !!email && addressKey(email) === link.address
  const [w] = await db`select id, x_user_id, name, photo_url, handle, site, email, pending_email from intro_people where id = ${link.personId}`
  if (w) return is(w.pending_email) ? { row: w, done: false } : is(w.email) ? { row: w, done: true } : null
  const [k] = await db`select p.id, p.x_user_id, p.name, p.site, p.email from intro_emails e join intro_people p on p.id = e.person_id
    where e.kind = 'confirm' and e.address = ${link.address} and starts_with(e.dedupe_key, ${`confirm:${link.personId}:`}) limit 1`
  return k && is(k.email) ? { row: k, done: true } : null
}

/** What the page behind the link shows above its button: what was typed, perhaps not by them. Null for a link that is no good. */
export async function toConfirm(link: Link | null): Promise<{ name: string; site: string } | null> {
  const b = await behind(sql, link)
  return b && { name: b.row.name, site: b.row.site }
}

/**
 * The button behind the confirm link (a POST: mail scanners open links). Twice is fine. personId: for a person link in their
 * cookie; null for an X account, which signs in with X.
 *
 * When another row holds the address, it is the same person, and that row stays, with the answers just confirmed:
 * - a form sent without an account is taken into a row without an X account;
 * - an X account that has no intros is linked to a row without one.
 * Anything else would mean moving intros: nothing changes, and they hear that they are here already.
 */
export async function confirmPerson(link: Link | null, now: Date = clockNow()): Promise<{ ok: true; personId: number | null; name: string; site: string } | { error: string }> {
  return inTx(async (tx) => {
    await oneAtATime(tx, 'people')
    if (link) await tx`select 1 from intro_people where id = ${link.personId} for update`
    const b = await behind(tx, link)
    if (!b || !link) return { error: OLD_LINK }
    const w = b.row
    const said = (id: number) => ({ ok: true as const, personId: w.x_user_id ? null : id, name: w.name as string, site: w.site as string })
    if (b.done) return said(Number(w.id))

    const email: string = w.pending_email
    let id = Number(w.id)
    const [known] = await tx`select id, x_user_id, name, photo_url, site from intro_people where lower(email) = lower(${email}) and id <> ${id}`
    if (known) {
      const [busy] = await tx`select 1 from intros where founder_id = ${id} or person_id = ${id} limit 1`
      // A row without X that has an address of its own is somebody already, like an X account with intros.
      if (known.x_user_id || busy || (!w.x_user_id && w.email)) return { error: ALREADY_HERE }
      const [f] = await tx`select kind, meets, builds, needs, other from intro_people where id = ${id}`
      await tx`update intro_emails set person_id = ${known.id} where person_id = ${id} and address = ${link.address}`
      await tx`delete from intro_people where id = ${id}`
      id = Number(known.id)
      // What is shown on EarnKit was turned on as it was: a new name, photo or website is theirs to show again.
      const changed = known.name !== w.name || known.photo_url !== w.photo_url || known.site !== w.site
      await tx`update intro_people set ${tx({ ...f, other: tx.json(f.other), x_user_id: w.x_user_id, name: w.name, photo_url: w.photo_url, handle: w.handle, site: w.site })},
        shown = shown and ${!changed} where id = ${id}`
    }
    await tx`update intro_people set email = ${email}, updated_at = ${now},
      pending_email = case when lower(pending_email) <> lower(${email}) then pending_email end where id = ${id}`
    // The other forms for this address would put older answers back.
    await tx`delete from intro_people where lower(pending_email) = lower(${email}) and x_user_id is null and email is null`
    // After a stop only its owner can have asked for a link (confirmAgain). One that was sent before it undoes nothing.
    await tx`update intro_addresses a set stopped_at = null where address = ${link.address}
      and exists (select 1 from intro_emails e where e.kind = 'confirm' and e.address = a.address and e.created_at >= a.stopped_at)`
    return said(id)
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
  let address: string | null = who.link?.kind === 'off' ? who.link.address : null
  if (!address) {
    const id = await personIdOf(who)
    if (!id) return { error: SIGN_IN }
    const [r] = await sql`select email from intro_people where id = ${id}`
    // Only an address waits, and it may be somebody else's: nothing is sent to it anyway.
    if (!r?.email) return { ok: true }
    address = addressKey(r.email)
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
  return { needs: r.needs, otherNeeds: r.other.needs ?? null, shown: r.shown, email: r.email, pendingEmail: r.pending_email, emailsOff: r.email ? await hasStopped(r.email) : false }
}

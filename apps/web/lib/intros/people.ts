import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { authSecret } from '../auth/session'
import { sql } from '../db'
import { now as clockNow } from '../clock'
import { plainEmail } from '../email-address'
import { SIGN_IN } from '../home'
import { isField, isMeet, MAX_NAME, MAX_OTHER, MAX_PICKS, MAX_SITE, type Field, type Meet, type Other } from '../intro-terms'
import { introsPerHour, makeLimiter } from '../rate-limit'
import { isOwner, NOT_YOU } from '../booking/admin'
import { DAY_MS, inTx, oneAtATime, queueConfirm, type Asker, type Tx } from './base'
import { addressKey, isWhole, signLink, type Link, type LinkKind } from './links'
import type { Face } from './view'

/**
 * The people of the intros (v8.1): what they build, who they would love to meet, what they need. One X account is one person,
 * and one confirmed address is one person (a unique index holds both).
 *
 * Nobody can sign somebody else up. Signing in with X says nothing about an email address, so for everyone a new or changed
 * address is pending until the code we mail to it is typed by whoever sent the form. A link would not do: its owner could press
 * one that somebody else asked for, and so hand them the address. Matching and every other email use the confirmed address
 * only, which stays in use while a change waits. "Stop these emails" belongs to the address, not to a row: only a code its owner
 * asked for afterwards (confirmAgain) undoes it. An emailed link proves little, as people forward them and send their own around:
 * it changes what they need, the switch and the emails, and never the form or the address. No answer tells whether we know an address, or whether it stopped our emails,
 * but to someone who has just typed the code we mailed to it.
 */

const HOUR_MS = 3600_000
/** Forms an hour from one visitor. */
export const INTROS_PER_HOUR = introsPerHour({})
/** Codes to one address in 24 hours, whoever asks. Counted in the database: the limit above is forgotten at each deploy. */
export const CONFIRMS_A_DAY = 3
export const CODE_MINUTES = 30
export const CODE_TRIES = 5
/** A form nobody confirmed is deleted after this many days. */
const FORM_DAYS = 1

type Limiter = ReturnType<typeof makeLimiter>
/** One store per process, even across route bundles. */
const g = globalThis as { __kitIntros?: Limiter }
const ipLeft: Limiter = (k) => (g.__kitIntros ??= makeLimiter(introsPerHour(), HOUR_MS, 10_000, { evict: true }))(k)
export function forgetIntroLimitsForTests(): void {
  g.__kitIntros = undefined
}
const TOO_MANY = 'We have a few from you already, thank you. You can send more in an hour.'
/** True whoever asked for the three. */
export const CODES_USED = 'We send at most three codes a day to one address. Try again tomorrow.'

/** As the form sends it. kind: what they are themselves, null when not answered. name: only without an X account. */
export type PersonInput = { kind: Meet | null; meets: Meet[]; builds: Field; needs: Field[]; other?: Other; site: string; email: string; name?: string }
export type Refused = { error: string; field?: keyof PersonInput }

const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '')
export const hasWord = (s: string) => /[\p{L}\p{N}]/u.test(s)
/** A letter or sign of a script that may need a joiner to be spelled right, as Persian and Sinhala do. */
const JOINS = '(?![\\p{Script=Latin}\\p{Script=Cyrillic}\\p{Script=Greek}])[\\p{L}\\p{M}]'
const INVISIBLE = new RegExp(`(?!(?<=${JOINS})[\\u200C\\u200D](?=${JOINS}))[\\p{Cf}\\p{DI}]`, 'gu')
/** A name goes into subject lines to people who don't know them: no invisible or direction-changing characters. */
export const cleanName = (v: unknown) => clean(typeof v === 'string' ? v.normalize('NFKC').replace(INVISIBLE, '') : '')
const hasAddress = (s: string) => /[@/\\]|www\./i.test(s)
/** What a mail program could turn into a link: "acme.com", but also "S.Ravi". "J.R. Smith" is fine. */
export const hasTightDot = (s: string) => /[\p{L}\p{N}-]\.\p{L}{2,}/u.test(s)
const EARNKIT = new RegExp(`(?<![\\p{L}\\p{N}])${[...'earnkit'].join('[^\\p{L}\\p{N}]*')}(?!\\p{L})|earnkit`, 'iu')
/** Our own name, however it is spaced, accented or styled. Two names that only meet in it, as in "Ahearn Kitson" or "Earn Kittipong", are fine. */
export const hasBrand = (s: string) => EARNKIT.test(s.normalize('NFKD').replace(/[\p{M}\p{Cf}\p{DI}]/gu, ''))
export const hasMoney = (s: string) => /\p{Sc}/u.test(s)
/** Letters that look the same: "Аna" with a Cyrillic A. */
export const mixed = (s: string) => /\p{Script=Latin}/u.test(s) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(s)
type Shown = Omit<Face, 'logo'>
/** All that the person asked can see of a founder, in our emails and on the page. The logo goes with the website. words: their own, for what they build. makes: the line they confirmed, never a draft. */
export type Look = Shown & { kind: Meet; builds: Field; words: string | null; makes: string | null }
/**
 * A look as one string. The owner's page makes it from the founder it shows (OwnerView's, or the same fields), and sends it along
 * with their yes (ask, pairByHand). It is stored as it is: until the owner approves a change, the person sees what it says.
 */
export const lookOf = (p: Shown & { kind: Meet; builds: Field; other: Other; makes: string | null }): string =>
  JSON.stringify({ name: p.name, photoUrl: p.photoUrl, handle: p.handle, site: p.site, kind: p.kind, builds: p.builds, words: p.other.builds ?? null, makes: p.makes } satisfies Look)
type Row = Record<string, any>
/** The same from a row of intro_people. */
export const lookOfRow = (r: Row): string => lookOf({ ...r, photoUrl: r.photo_url } as Parameters<typeof lookOf>[0])
export const isApproved = (r: Row): boolean => !r.look_again && r.approved === lookOfRow(r)
/** What the person may see of this founder. Null when the owner never approved them. */
export const approvedLook = (r: Row): Look | null => JSON.parse(r.approved ?? 'null')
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
  for (const k of ['meets', 'kind', 'builds', 'needs'] as const) {
    if (!on[k]) continue
    const words = clean(input?.[k])
    if (!hasWord(words)) return { error: k === 'meets' ? 'Who is it?' : 'What is it?', field: k }
    if (words.length > MAX_OTHER) return { error: `There's room for ${MAX_OTHER} characters here.`, field: k }
    other[k] = words
  }
  return other
}

function badName(name: string): Refused | null {
  if (!hasWord(name)) return { error: 'Add your name.', field: 'name' }
  if (name.length > MAX_NAME) return { error: `There's room for ${MAX_NAME} characters here.`, field: 'name' }
  if (hasAddress(name)) return { error: 'Just your name here. Your website has its own box.', field: 'name' }
  if (hasTightDot(name)) return { error: 'Put a space after the dot.', field: 'name' }
  if (mixed(name)) return { error: 'Please write your name in one alphabet.', field: 'name' }
  // It goes to strangers in our email.
  if (/\p{N}/u.test(name) || hasMoney(name) || hasBrand(name)) return { error: 'Just your own name here, in letters.', field: 'name' }
  return null
}

type Answers = { kind: Meet; meets: Meet[]; builds: Field; needs: Field[]; other: Other; site: string; email: string }

/** What the form says, checked and tidied; or what is wrong with it, and in which box: the first one from the top. name: what is wrong with that, for who types one. */
function checked(input: PersonInput, name: Refused | null): Refused | (Answers & { error?: undefined }) {
  const meets = picks(input?.meets, isMeet)
  if (!meets?.length) return { error: 'Who would you love to meet?', field: 'meets' }
  if (!isMeet(input?.kind)) return { error: 'Which one are you?', field: 'kind' }
  if (!isField(input?.builds)) return { error: 'What do you build?', field: 'builds' }
  const needs = picks(input?.needs, isField)
  if (!needs) return { error: `Up to ${MAX_PICKS} is enough.`, field: 'needs' }
  const other = ownWords(input.other, { kind: input.kind === 'other', meets: meets.includes('other'), builds: input.builds === 'other', needs: needs.includes('other') })
  if ('error' in other) return other
  if (name) return name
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

type Known = { id: number; name: string; xUserId: string | null }
const known = (r: Record<string, any> | undefined): Known | null => (r ? { id: Number(r.id), name: r.name, xUserId: r.x_user_id } : null)
/** Whose link this is, while it works. */
export async function personOfLink(link: Link): Promise<Known | null> {
  const [r] = await sql`select id, name, x_user_id, email from intro_people where id = ${link.personId}`
  return r && opens(link, { id: Number(r.id), email: r.email }) ? known(r) : null
}
export async function personOfX(xUserId: string): Promise<Known | null> {
  const [r] = await sql`select id, name, x_user_id from intro_people where x_user_id = ${xUserId}`
  return known(r)
}

/**
 * Whose intros and settings are shown to whoever is asking. A person link they opened comes first, also when this browser is
 * signed in to an X account of somebody else (so does the one for a typed code); then their X account's; then an intro link's. Null for nobody. The settings change
 * the row they show (setNeeds and the others below use this too). The form does not: see savePerson.
 */
export async function personIdOf(who: Asker, kinds: LinkKind[] = ['person', 'typed', 'intro']): Promise<number | null> {
  const l = who.link && kinds.includes(who.link.kind) ? who.link : null
  const [linked] = l ? await sql`select id, email from intro_people where id = ${l.personId}` : []
  const byLink = l && linked && opens(l, { id: Number(linked.id), email: linked.email }) ? l.personId : null
  if (byLink && isWhole(l!)) return byLink
  const [x] = who.xUserId ? await sql`select id from intro_people where x_user_id = ${who.xUserId}` : []
  return x ? Number(x.id) : byLink
}

/**
 * The row whoever is asking may speak for: that of their X session, or of the code they typed here. For what strangers read about them.
 * Null for an emailed link, which may have been forwarded, and for an X account while a link shows somebody else.
 */
export async function ownRowOf(who: Asker): Promise<number | null> {
  const id = await personIdOf(who)
  if (!id || (who.link?.kind === 'typed' && who.link.personId === id)) return id
  const [x] = who.xUserId ? await sql`select 1 from intro_people where id = ${id} and x_user_id = ${who.xUserId}` : []
  return x ? id : null
}
/** To someone who came by an emailed link. */
export const SHOW_ITS_YOU = "Show us it's you first, so nobody else can change this."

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

/** Takes one of the address's codes of today. False when they are used up. One statement, so two at once can't share one. */
async function takeCode(tx: Tx, email: string, now: Date): Promise<boolean> {
  const dayAgo = new Date(now.getTime() - DAY_MS)
  const rows = await tx`insert into intro_addresses as a (address, confirms) values (${addressKey(email)}, array[${now}::timestamptz])
    on conflict (address) do update set confirms = array(select t from unnest(a.confirms) t where t > ${dayAgo}) || ${now}::timestamptz
    where (select count(*) from unnest(a.confirms) t where t > ${dayAgo}) < ${CONFIRMS_A_DAY} returning address`
  return rows.length > 0
}

// ---- codes ----

/** The six digits for this row, address and nonce. Made again whenever they are needed, so they are stored nowhere. */
export function codeFor(personId: number, email: string, nonce: string): string {
  const mac = createHmac('sha256', authSecret()).update(`kit-intro-code:${personId}:${addressKey(email)}:${nonce}`).digest()
  return String(mac.readUIntBE(0, 6) % 1_000_000).padStart(6, '0')
}

/** This address waits on this row now, with a new code that ends the one before. send: false for one that gets no email, and so has no code. */
async function wait(tx: Tx, id: number, email: string, send: boolean, now: Date): Promise<void> {
  const nonce = send ? randomBytes(16).toString('base64url') : null
  await tx`update intro_people set pending_email = ${email}, code_nonce = ${nonce}, code_at = ${now}, code_tries = 0 where id = ${id}`
  if (nonce) await queueConfirm(tx, id, addressKey(email), nonce, now)
}

/** For sending one confirm email (Task 3): where to and which code. Null when it is no longer worth sending: replaced, used, too old, or stopped since. */
export async function confirmToSend(dedupeKey: string, now: Date = clockNow()): Promise<{ to: string; code: string } | null> {
  const [r] = await sql`select p.id, p.pending_email, p.code_nonce, p.code_at from intro_emails e join intro_people p on p.id = e.person_id and p.code_nonce = e.nonce
    where e.dedupe_key = ${dedupeKey} and not exists (select 1 from intro_addresses a where a.address = e.address and a.stopped_at > e.created_at)`
  return r && fresh(r.code_at, now) ? { to: r.pending_email, code: codeFor(Number(r.id), r.pending_email, r.code_nonce) } : null
}
const fresh = (at: Date, now: Date) => now.getTime() < at.getTime() + CODE_MINUTES * 60_000

/** The row whose code this browser may type: that of its X session, or the one whose form it sent without an account. */
async function waitingRow(who: Asker, db: Tx | typeof sql = sql): Promise<number | null> {
  const [x] = who.xUserId ? await db`select id from intro_people where x_user_id = ${who.xUserId} and pending_email is not null` : []
  if (x) return Number(x.id)
  if (who.link?.kind !== 'waiting') return null
  const [w] = await db`select id, pending_email from intro_people where id = ${who.link.personId} and x_user_id is null`
  return w && opens(who.link, { id: Number(w.id), email: w.pending_email }) ? Number(w.id) : null
}

// ---- saving ----

/** Forms without an account that nobody confirmed in time. The privacy page promises it, so the sweep does it too. Returns how many. */
export const dropForms = async (now: Date = clockNow(), db: Tx | typeof sql = sql): Promise<number> =>
  (await db`delete from intro_people where x_user_id is null and email is null and created_at < ${new Date(now.getTime() - FORM_DAYS * DAY_MS)} returning 1`).length

/** The logo, and the line about what they make, belong to the website: with another one we look again (lib/intros/logo.ts, makes.ts). */
const ofSite = (site: string) => sql`${['logo', 'logo_type', 'makes', 'makes_draft', 'makes_at'].map((c, n) => sql`${n ? sql`, ` : sql``}${sql(c)} = case when site = ${site} then ${sql(c)} end`)}`

/**
 * confirm: a code is asked for next. The same for an address that stopped our emails, which gets none. waiting: for an HttpOnly
 * cookie in this browser, without which the code does nothing; null for an X account, whose session does that. Never for the page.
 */
export type Saved = { ok: true; confirm: boolean; waiting: string | null }

/**
 * Saves the whole form, new or again, whatever link was opened here: a link may come from anyone. A signed-in X account saves its
 * own row; those answers count at once, and only a new address waits. Without one the form waits as a whole, in a row of its own,
 * also for someone we know: the code takes it into their row (confirmPerson). ip: clientIp of the visitor.
 */
export async function savePerson(input: PersonInput, who: Asker & { ip: string }, now: Date = clockNow()): Promise<Saved | Refused> {
  const xUserId = who.xUserId || null
  const typed = xUserId ? '' : cleanName(input?.name)
  const p = checked(input, xUserId ? null : badName(typed))
  if (p.error !== undefined) return p
  const [own] = xUserId ? await sql`select id from intro_people where x_user_id = ${xUserId}` : []
  const me = own ? Number(own.id) : null

  let is: { name: string; photo_url: string | null; handle: string | null }
  if (xUserId) {
    const [x] = await sql`select handle, name, avatar_url from creators where x_user_id = ${xUserId}`
    if (!x) return { error: SIGN_IN }
    const name = cleanName(x.name).slice(0, MAX_NAME)
    is = { name: hasWord(name) && !hasAddress(name) && !hasTightDot(name) && !hasBrand(name) && !hasMoney(name) && !mixed(name) ? name : x.handle, photo_url: x.avatar_url, handle: x.handle }
  } else {
    is = { name: typed, photo_url: null, handle: null }
  }
  if (!ipLeft(who.ip)) return { error: TOO_MANY }

  const row = { ...is, kind: p.kind, meets: p.meets, builds: p.builds, needs: p.needs, other: sql.json(p.other), site: p.site, updated_at: now }
  return inTx(async (tx): Promise<Saved | Refused> => {
    const [r] = me ? await tx`select email from intro_people where id = ${me} for update` : []
    if (me && !r) return { error: SIGN_IN }
    const confirmed = same(r?.email, p.email)
    // Before anything is saved, and counted for an address that stopped too: the fourth try answers the same for every address.
    if (!confirmed && !(await takeCode(tx, p.email, now))) return { error: CODES_USED, field: 'email' }

    let id: number
    if (me) {
      await tx`update intro_people set ${tx(row)}, ${ofSite(p.site)} where id = ${me}`
      id = me
    } else {
      if (!xUserId) await dropForms(now, tx)
      const first = { ...row, pending_email: p.email }
      // An X account's first form sent twice at once is one row.
      const [made] = await tx`insert into intro_people ${tx({ ...first, x_user_id: xUserId, created_at: now })} on conflict (x_user_id) do update set ${tx(first)} returning id`
      id = Number(made.id)
    }
    if (confirmed) {
      // Back to their own address: a change that waited is off. (Their own one waiting again is confirmAgain's, and stays.)
      await tx`update intro_people set pending_email = null, code_nonce = null where id = ${id} and lower(pending_email) <> lower(email)`
      return { ok: true, confirm: false, waiting: null }
    }
    await wait(tx, id, p.email, !(await hasStopped(p.email, tx)), now)
    return { ok: true, confirm: true, waiting: xUserId ? null : signLink({ kind: 'waiting', personId: id, email: p.email }, now) }
  })
}

/**
 * "Send a new code": to the address that waits, unless that one stopped our emails. And the only way back after "Stop these
 * emails": to their own confirmed one. prove: to that one in any case, for someone who came by a link and wants to show it is them (ownRowOf).
 */
export async function confirmAgain(who: Asker & { ip: string; prove?: boolean }, now: Date = clockNow()): Promise<Saved | { error: string }> {
  if (!ipLeft(who.ip)) return { error: TOO_MANY }
  const id = (await waitingRow(who)) ?? (await personIdOf(who))
  if (!id) return { error: SIGN_IN }
  return inTx(async (tx): Promise<Saved | { error: string }> => {
    const [r] = await tx`select x_user_id, email, pending_email from intro_people where id = ${id} for update`
    // Confirmed into another row meanwhile, or deleted with the forms nobody confirmed.
    // Nor the row of an X account from a browser without its session: that one could not type the code.
    if (!r || (r.x_user_id && r.x_user_id !== who.xUserId)) return { error: SIGN_IN }
    const stopped = await stoppedOf([r.email, r.pending_email].filter(Boolean), tx)
    const off = (e: string | null) => !!e && stopped.has(e.toLowerCase())
    const waits: string | null = same(r.pending_email, r.email) ? null : r.pending_email
    // Their own address needs a code only when it stopped, was asked to come back already, or to prove it is theirs.
    const own: string | null = who.prove || off(r.email) || same(r.pending_email, r.email) ? r.email : null
    const to = waits && !off(waits) ? waits : own
    const address = to ?? waits
    if (!address) return { ok: true, confirm: false, waiting: null }
    // Counted for a stopped one too, so that it answers like any other.
    if (!(await takeCode(tx, address, now))) return { error: CODES_USED }
    await wait(tx, id, address, to !== null, now)
    return { ok: true, confirm: true, waiting: r.x_user_id ? null : signLink({ kind: 'waiting', personId: id, email: address }, now) }
  })
}

// ---- confirming ----

/** One answer for a wrong, old, replaced, used or used up code, and for a browser that did not ask for one. */
export const WRONG_CODE = "That code doesn't work. Check it, or ask for a new one."
/** Said only after the right code, to someone who has just proved the mailbox is theirs. */
export const ALREADY_HERE = "You're already on EarnKit with this address."

/**
 * The code, typed where the form was sent: whoever asked also reads the mailbox. It works once. signIn: a typed link for their
 * cookie; null for an X account, which has its session.
 *
 * When another row holds the address, it is the same person, and that row stays, with the answers just confirmed:
 * - a form sent without an account is taken into a row without an X account;
 * - an X account that has no intros is linked to a row without one.
 * Anything else would mean moving intros: nothing changes, and they hear that they are here already.
 */
export async function confirmPerson(who: Asker, code: string, now: Date = clockNow()): Promise<{ ok: true; signIn: string | null } | { error: string }> {
  const typed = typeof code === 'string' ? code.replace(/\s/g, '') : ''
  if (!/^\d{6}$/.test(typed)) return { error: WRONG_CODE }
  return inTx(async (tx) => {
    await oneAtATime(tx, 'people')
    const asked = await waitingRow(who, tx)
    const [w] = asked ? await tx`select * from intro_people where id = ${asked} for update` : []
    if (!asked || !w?.code_nonce || w.code_tries >= CODE_TRIES || !fresh(w.code_at, now)) return { error: WRONG_CODE }
    if (!timingSafeEqual(Buffer.from(typed), Buffer.from(codeFor(asked, w.pending_email, w.code_nonce)))) {
      await tx`update intro_people set code_tries = code_tries + 1 where id = ${asked}`
      return { error: WRONG_CODE }
    }
    await tx`update intro_people set code_nonce = null where id = ${asked}`

    const email: string = w.pending_email
    let id = asked
    const [known] = await tx`select id, x_user_id, name, photo_url, site from intro_people where lower(email) = lower(${email}) and id <> ${id}`
    if (known) {
      const [busy] = await tx`select 1 from intros where founder_id = ${id} or person_id = ${id} limit 1`
      if (known.x_user_id || busy) return { error: ALREADY_HERE }
      // What was counted for this row stays with the person (takeTry in ai.ts).
      await tx`update intro_ai set person_id = ${known.id} where person_id = ${id}`
      await tx`delete from intro_people where id = ${id}`
      id = Number(known.id)
      // What is shown on EarnKit was turned on as it was: a new name, photo or website is theirs to show again.
      const changed = known.name !== w.name || known.photo_url !== w.photo_url || known.site !== w.site
      await tx`update intro_people set ${tx({
        x_user_id: w.x_user_id, name: w.name, photo_url: w.photo_url, handle: w.handle, kind: w.kind, meets: w.meets, builds: w.builds, needs: w.needs, other: tx.json(w.other), site: w.site,
      })}, shown = shown and ${!changed}, turned_away_at = coalesce(turned_away_at, ${w.turned_away_at}), ${ofSite(w.site)} where id = ${id}`
      // An X account's own row may have the line already, for the website it brings along.
      if (w.makes) await tx`update intro_people set makes = ${w.makes} where id = ${id}`
    }
    await tx`update intro_people set email = ${email}, pending_email = null, code_nonce = null, updated_at = ${now} where id = ${id}`
    // The other forms for this address would put older answers back.
    await tx`delete from intro_people where lower(pending_email) = lower(${email}) and x_user_id is null and email is null`
    // After a stop only its owner gets a code (confirmAgain). One that was sent before it undoes nothing.
    await tx`update intro_addresses set stopped_at = null where address = ${addressKey(email)} and stopped_at <= ${w.code_at}`
    return { ok: true as const, signIn: w.x_user_id ? null : signLink({ kind: 'typed', personId: id, email }, now) }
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

/** The owner turns our emails on again for someone who stopped them and asked us to. They can do it themselves too, with a code (confirmAgain). */
export async function startEmails(who: Asker, personId: number): Promise<{ ok: true } | { error: string }> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  const [r] = Number.isSafeInteger(personId) ? await sql`select email from intro_people where id = ${personId} and email is not null` : []
  const on = r ? await sql`update intro_addresses set stopped_at = null where address = ${addressKey(r.email)} and stopped_at is not null returning 1` : []
  return on.length ? { ok: true } : { error: 'Their emails are on already.' }
}

/** Their form as they last sent it, to change it or to send it again. That of the X session; without one, that of a person link. waits: an address of this X account waits for its code. */
export async function myAnswers(who: Asker): Promise<(PersonInput & { waits: boolean }) | null> {
  const [mine] = who.xUserId ? await sql`select id from intro_people where x_user_id = ${who.xUserId}` : []
  const id = mine ? Number(mine.id) : await personIdOf({ link: who.link }, ['person', 'typed'])
  if (!id) return null
  const [r] = await sql`select name, kind, meets, builds, needs, other, site, email, pending_email from intro_people where id = ${id}`
  // An address that waits belongs to the session that typed it.
  return { name: r.name, kind: r.kind, meets: r.meets, builds: r.builds, needs: r.needs, other: r.other, site: r.site, email: (mine && r.pending_email) || r.email, waits: !!mine && !!r.pending_email }
}

export type MySettings = { name: string; /** What they confirmed. */ makes: string | null; /** What we wrote for them to look at. Only with own. */ makesDraft: string | null; /** They may change makes (ownRowOf). */ own: boolean; /** They signed up with X, so that is how they show it is them. */ viaX: boolean; /** Without one nobody can be shown. */ photo: boolean; builds: Field; needs: Field[]; otherNeeds: string | null; shown: boolean; email: string | null; pendingEmail: string | null; emailsOff: boolean }
/** Their own settings, for them alone. name: whose they are, as an opened link may be somebody else's. pendingEmail: only for the X session that typed it. emailsOff is about their confirmed address only: one they just typed says nothing. */
export async function mySettings(who: Asker): Promise<MySettings | null> {
  const id = await personIdOf(who)
  if (!id) return null
  const own = (await ownRowOf(who)) === id
  const [r] = await sql`select x_user_id, name, photo_url, makes, makes_draft, builds, needs, other, shown, email, pending_email from intro_people where id = ${id}`
  return { name: r.name, makes: r.makes, makesDraft: own ? r.makes_draft : null, own, viaX: !!r.x_user_id, photo: !!r.photo_url, builds: r.builds, needs: r.needs, otherNeeds: r.other.needs ?? null, shown: r.shown, email: r.email, pendingEmail: r.x_user_id && r.x_user_id === who.xUserId ? r.pending_email : null, emailsOff: r.email ? await hasStopped(r.email) : false }
}

import { now as clockNow } from '../clock'
import { sql } from '../db'
import { plainEmail } from '../email-address'
import { hostOf, MEET_LABEL, NEED_WORDS, ONE_OF, type Meet } from '../intro-terms'
import {
  askEmail, confirmEmail, didYouMeetEmail, didYouTooEmail, meetEmail, refundEmail, remindEmail, renderIntroEmail, returnedEmail, unreachableEmail, yesEmail, type EmailPerson, type IntroEmail,
} from '../notify/intro-email'
import { MailError, resendKey, resendSender, type EmailSender, type OutgoingEmail } from '../notify/send'
import { isOwner, NOT_YOU } from '../booking/admin'
import { siteUrl } from '../site'
import { introsOn, isStuck, MONEY_MAIL, type Asker } from './base'
import { fakeMailOn, fakeSend } from './fake-mail'
import { askLater, cantAsk, COLUMNS, maySayMet, MOVED_ON, notIntroduced, overdue, toIntro, type IntroRow } from './intro'
import { offUrl, openUrl, signLink } from './links'
import { ownerEmail } from './owner-mail'
import { doRefund } from './pay'
import { CODE_MINUTES, approvedLook, confirmToSend, isApproved, stoppedOf } from './people'

/**
 * The outbox (v8.1): sends what is due in kit.intro_emails, each row once.
 *
 * - A run takes one row at a time and keeps it to itself for LEASE_MS, so two runs never send the same one.
 * - What it says, and whether it is still true, is read from the rows at that moment. If not, it is closed unsent.
 * - Resend gets a key made from the row. Cut off after sending and before storing that, the next try sends the same key, and
 *   Resend, which remembers it for 24 hours, does not send again. The links are signed with the time of the row, so the words stay the same;
 *   if a name changed in between, Resend refuses the key with other words, which tells us the first one went out.
 * - Beyond those 24 hours nobody can tell, so we never try again (SURE_MS): that email is given up, and the owner hears of it. One that
 *   Resend refused did not go out, so that one may be tried for longer.
 */

const FROM = 'intros@earnkit.com'
/** KIT_MAIL_NAME, "Jenil at EarnKit": only what a header reads as a name. Anything else, or none, is EarnKit. */
export function introFrom(env: Record<string, string | undefined> = process.env): string {
  const name = env.KIT_MAIL_NAME?.trim() ?? ''
  return `${/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .'-]{0,59}$/u.test(name) ? name : 'EarnKit'} <${FROM}>`
}
/** KIT_REPLY_TO: where a plain answer to us goes. The introduction has its own, both people. */
export const replyTo = (env: Record<string, string | undefined> = process.env): { replyTo?: string[] } => {
  const to = plainEmail(env.KIT_REPLY_TO ?? '')
  return to ? { replyTo: [to] } : {}
}
const MINUTE = 60_000
/** Longer than any one send can take: it has 10 seconds, and a refund on the way (unmeet) three of those. */
const LEASE_MS = 5 * MINUTE
/** Resend remembers a key for 24 hours. An hour less, for a slow run. */
const SURE_MS = 23 * 60 * MINUTE
/** For sendNow, which waits a little longer than these. A code gets no more: whoever waits for it asks for a new one. */
const CODE_WAITS = [2_000, 10_000]
/** Until the next try. When they are used up, we give up. */
const WAITS = [...CODE_WAITS, ...[5, 30, 60, 120, 240, 480, 720].map((m) => m * MINUTE)]
/** A code that works for less than this is not sent any more. */
const CODE_LEFT = 10
/** After this many tries in a row that all failed, the service is down: the rest waits for the next run. */
const FAILS = 3

type Row = Record<string, any>
/** close: its moment has passed. up: give up. gone: the row was dealt with already. */
type Next = { mail: Pick<OutgoingEmail, 'to' | 'subject' | 'html' | 'text' | 'headers' | 'replyTo'> } | { close: string } | { up: string } | { gone: true }

/** These go out while intros are off, too. */
const ANY_TIME = [...MONEY_MAIL, 'owner']

export type MailCounts = { /** There is no mail key. */ off: boolean; sent: number; closed: number; /** Failed, and tried again later. */ failed: number; gaveUp: number }

function logged(step: string, e: unknown) {
  console.error(`intros: ${step} failed ${e instanceof MailError ? `${e.status} ${e.code ?? ''}`.trim() : e instanceof Error ? e.name : 'unknown'}`)
}

/** The fake one outside production (KIT_FAKE_MAIL=1), Resend, or null. */
function getSender(): EmailSender | null {
  if (fakeMailOn()) return fakeSend
  const key = resendKey()
  return key ? resendSender(key) : null
}

// ---- what each one says ----

const dollars = (cents: number) => `$${cents % 100 ? (cents / 100).toFixed(2) : cents / 100}`
const capital = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1)
/** "Developer, acme.com" */
const roleOf = (kind: Meet, site: string) => [kind === 'other' ? '' : ONE_OF[kind].startsWith('someone') ? MEET_LABEL[kind].replace(/s$/, '') : capital(ONE_OF[kind]), hostOf(site)].filter(Boolean).join(', ')
const faceOf = (p: Row): EmailPerson => ({ name: p.name, role: roleOf(p.kind, p.site), photo: /^https:\/\//.test(p.photo_url ?? '') ? p.photo_url : null })
/** A founder, to the person: never something the owner has not seen. */
const approvedFace = (f: Row) => { const l = approvedLook(f)!; return faceOf({ ...l, photo_url: l.photoUrl }) }

/** One email to one address, with a link that stops them in the footer and for the mail program itself (RFC 8058). */
function toOne(email: string, personId: number, at: Date, m: IntroEmail): Next {
  const off = offUrl(signLink({ kind: 'off', personId, email }, at))
  return { mail: { to: email, ...renderIntroEmail(m, { origin: siteUrl(), offUrl: off }), headers: { 'List-Unsubscribe': `<${off}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } }
}

/** Reads the row's intro as it is now, and says what to send, or why not. */
async function prepare(e: Row, now: Date): Promise<Next> {
  if (e.kind === 'owner') {
    const mail = await ownerEmail(e.dedupe_key, now)
    return mail ? { mail: { ...mail, headers: {} } } : { close: 'over' }
  }
  const at: Date = e.created_at
  if (e.kind === 'confirm') {
    const late = Math.floor((now.getTime() - at.getTime()) / MINUTE)
    const c = CODE_MINUTES - late > CODE_LEFT ? await confirmToSend(e.dedupe_key, now) : null
    // What it says is true when it goes out late, too.
    const minutes = late ? Math.floor((CODE_MINUTES - late - 1) / 5) * 5 : CODE_MINUTES
    return c ? toOne(c.to, Number(e.person_id), at, confirmEmail({ code: c.code, minutes })) : { close: 'over' }
  }

  const [r] = await sql`select ${sql.unsafe(COLUMNS)}, to_jsonb(f) - 'logo' as founder, to_jsonb(p) - 'logo' as person
    from intros i join intro_people f on f.id = i.founder_id join intro_people p on p.id = i.person_id where i.id = ${e.intro_id}`
  const i: IntroRow = toIntro(r)
  const [founder, person] = [r.founder, r.person] as [Row, Row]
  const stopped = await stoppedOf([i.founderEmail, i.personEmail])
  const off = (email: string) => stopped.has(email.toLowerCase())
  const [needs, price] = [i.need && NEED_WORDS[i.need], dollars(i.priceCents)]
  const link = (id: number, email: string) => signLink({ kind: 'intro', personId: id, email, code: i.code }, at)
  const toFounder = (m: IntroEmail) => toOne(i.founderEmail, i.founderId, at, m)
  const theirs = () => link(i.founderId, i.founderEmail)

  switch (e.kind) {
    case 'ask':
      if (i.state !== 'asked' || overdue(i, now)) return { close: 'over' }
      // Nor when the founder stopped: they would never hear of a yes.
      if (off(i.founderEmail) || off(i.personEmail)) return { close: 'stopped' }
      if (!isApproved(founder)) {
        // The person may have it as it was approved. Another one would say something else.
        if (e.maybe_at) return { up: 'the founder changed their profile, but it may have gone out' }
        if ('error' in (await askLater(i.code))) throw new Error('busy')
        return { gone: true }
      }
      return toOne(i.personEmail, i.personId, at, askEmail({ founder: approvedFace(founder), makes: approvedLook(founder)!.makes, needs, href: openUrl(link(i.personId, i.personEmail)) }))
    case 'yes':
      if (i.state !== 'yes' || overdue(i, now)) return { close: 'over' }
      // Nor when the person stopped: they can't be sold any more (mayPay).
      if (off(i.founderEmail) || off(i.personEmail)) return { close: 'stopped' }
      return toFounder(yesEmail({ who: ONE_OF[i.kind!], needs, href: openUrl(theirs()) }))
    case 'meet':
      if (i.state !== 'introduced') return { close: 'over' }
      if (off(i.founderEmail) || off(i.personEmail)) return unmeet(i, e, now)
      // Both read it, so it holds no link that opens anything of either. An answer reaches both, also a plain one.
      return {
        mail: {
          to: [i.founderEmail, i.personEmail], replyTo: [i.founderEmail, i.personEmail], headers: {},
          ...renderIntroEmail(meetEmail({ founder: approvedFace(founder), person: faceOf(person), needs, book: i.bookingLink ?? undefined }), { origin: siteUrl(), offUrl: null }),
        },
      }
    case 'remind_1': case 'remind_5':
      if (i.state !== 'paid') return { close: 'over' }
      // This one is about their own money, so it goes out whatever they stopped.
      if (off(i.personEmail)) return toFounder(unreachableEmail({ person: person.name, price, href: openUrl(theirs()) }))
      if (off(i.founderEmail)) return { close: 'stopped' }
      return toFounder(remindEmail({ person: person.name, first: e.kind === 'remind_1', price, href: openUrl(theirs()) }))
    case 'did_you_meet':
      if (i.state !== 'introduced') return { close: 'over' }
      if (off(i.founderEmail)) return { close: 'stopped' }
      return toFounder(didYouMeetEmail({ person: person.name, price, met: openUrl(theirs(), 'met'), not: openUrl(theirs(), 'not_met') }))
    case 'did_you_too':
      if (!maySayMet(i, now)) return { close: 'over' }
      if (off(i.personEmail)) {
        // An earlier try may have reached them: then they were asked, and have their 3 days.
        if (!e.maybe_at) await cantAsk(i.code)
        return { close: 'stopped' }
      }
      return toOne(i.personEmail, i.personId, at, didYouTooEmail({ founder: approvedLook(founder)!.name, met: openUrl(link(i.personId, i.personEmail), 'met'), not: openUrl(link(i.personId, i.personEmail), 'not_met') }))
    case 'refund':
      // On its way or there; not when it is stuck, or was. If it arrives after all, this is due again (dueAgain in base.ts).
      if (!i.refundId || (i.state !== 'refunding' && i.state !== 'refunded') || isStuck(i.ownerWhy) || i.byHandWhy) return { close: 'over' }
      return toFounder(refundEmail({ person: i.refundWhy === 'late' ? null : person.name, price, href: `${siteUrl()}/intro` }))
    case 'returned': {
      const [b] = await sql`select owner_why from intro_returns where payment_id = ${e.dedupe_key.slice('returned:'.length)} and refund_id is not null and by_hand_at is null`
      if (!b || isStuck(b.owner_why)) return { close: 'over' }
      return toFounder(returnedEmail(i.state === 'yes' || i.state === 'paid' ? { href: openUrl(theirs()) } : {}))
    }
  }
  return { close: 'unknown kind' }
}

/** The introduction can't be sent, as one of the two stopped our emails: see notIntroduced. */
async function unmeet(i: IntroRow, e: Row, now: Date): Promise<Next> {
  const moved = await notIntroduced(i.code, now, e.maybe_at !== null)
  if ('state' in moved) {
    // What is owed is stored: if this fails, the sweep sends it back.
    if (moved.state === 'refunding') await doRefund(i.code, now).catch((x) => logged('refund', x))
    return moved.state === 'paid' ? { gone: true } : { close: 'stopped' }
  }
  // The founder stopped, but an earlier try may have reached them both. Nobody can tell, so the owner looks.
  if (moved.error === MOVED_ON && e.maybe_at !== null) return { up: 'stopped, but it may have gone out' }
  throw new Error('busy')
}

// ---- sending ----

/** Takes the next row that is due, codes first, and keeps it from every other run for a while. maybe_at: when an earlier try may have gone out. */
async function take(now: Date): Promise<Row | null> {
  const [e] = await sql`with due as (
      select dedupe_key from intro_emails
      where sent_at is null and closed_at is null and gave_up_at is null and coalesce(next_at, created_at) <= ${now} ${introsOn() ? sql`` : sql`and kind in ${sql(ANY_TIME)}`}
      order by kind = 'confirm' desc, coalesce(next_at, created_at), dedupe_key limit 1 for update skip locked)
    update intro_emails e set tries = e.tries + 1, next_at = ${new Date(now.getTime() + LEASE_MS)}
    from due where e.dedupe_key = due.dedupe_key returning e.*`
  return e ?? null
}
const open = () => sql`sent_at is null and closed_at is null and gave_up_at is null`

async function giveUp(e: Row, why: string, now: Date): Promise<{ is: 'gaveUp' }> {
  await sql.begin(async (tx) => {
    await tx`update intro_emails set gave_up_at = ${now}, error = ${why} where dedupe_key = ${e.dedupe_key} and ${open()}`
    // What the owner did not get to read, the next one says again.
    if (e.kind === 'owner') await tx`delete from intro_told where email = ${e.dedupe_key}`
  })
  return { is: 'gaveUp' }
}

/** One row that take() gave us. quiet: the mail service itself seems to be the problem. */
async function sendOne(send: EmailSender, e: Row, now: Date): Promise<{ is: 'sent' | 'closed' | 'failed' | 'gaveUp'; quiet?: boolean }> {
  const waits = e.kind === 'confirm' ? CODE_WAITS : WAITS
  // Before anything can fail again: a row that always does would hold up the others for ever.
  if (e.tries > waits.length + 1) return giveUp(e, e.error ?? 'cut off each time', now)
  const next = await prepare(e, now)
  if ('gone' in next) return { is: 'closed' }
  if ('up' in next) return giveUp(e, next.up, now)
  if ('close' in next) {
    // A code that never got out is not one that was no longer needed.
    if (e.kind === 'confirm' && e.error) return giveUp(e, e.error, now)
    await sql`update intro_emails set closed_at = ${now}, error = ${next.close} where dedupe_key = ${e.dedupe_key} and ${open()}`
    return { is: 'closed' }
  }
  if (e.maybe_at && now.getTime() - e.maybe_at.getTime() >= SURE_MS) return giveUp(e, 'it may have gone out', now)
  // Checked again right before sending: a header reads some of them as two.
  if (![next.mail.to].flat().every((to) => plainEmail(to) === to)) return giveUp(e, 'bad address', now)
  // From here on nobody knows whether it went out, until we store an answer. Not ours any more: another run has it.
  const ours = await sql`update intro_emails set maybe_at = coalesce(maybe_at, ${now}) where dedupe_key = ${e.dedupe_key} and tries = ${e.tries} and ${open()} returning 1`
  if (!ours.length) return { is: 'closed' }
  try {
    await send({ from: introFrom(), ...replyTo(), ...next.mail, idempotencyKey: `intro-${e.dedupe_key}` })
  } catch (x) {
    const { status, code } = x instanceof MailError ? x : new MailError(0)
    if (code !== 'invalid_idempotent_request') {
      logged('email', x)
      const why = `failed: ${status}${code ? ` ${code}` : ''}`
      const refused = status >= 400 && status < 500 && status !== 408 && status !== 409
      // These words or this address: asking the same again changes nothing. A 400 is our key or our request, which may be mended.
      if (status === 422) return giveUp(e, why, now)
      if (e.tries > waits.length) return { ...(await giveUp(e, why, now)), quiet: true }
      await sql`update intro_emails set error = ${why}, next_at = ${new Date(now.getTime() + waits[e.tries - 1])}, maybe_at = ${refused ? e.maybe_at : sql`maybe_at`} where dedupe_key = ${e.dedupe_key} and ${open()}`
      return { is: 'failed', quiet: true }
    }
  }
  await sql`update intro_emails set sent_at = ${now}, error = null where dedupe_key = ${e.dedupe_key} and ${open()}`
  return { is: 'sent' }
}

/** Sends what is due, for at most ms. Any number of these may run at once. now: also how a test moves the time while it runs. */
export async function sendDue(o: { ms?: number; now?: () => Date } = {}): Promise<MailCounts> {
  const c: MailCounts = { off: false, sent: 0, closed: 0, failed: 0, gaveUp: 0 }
  const send = getSender()
  if (!send) return { ...c, off: true }
  const [end, now] = [performance.now() + (o.ms ?? 45_000), o.now ?? clockNow]
  for (let quiet = 0; quiet < FAILS && performance.now() < end; ) {
    const e = await take(now())
    if (!e) break
    try {
      const r = await sendOne(send, e, now())
      c[r.is]++
      quiet = r.quiet ? quiet + 1 : 0
    } catch (x) {
      // Our own trouble: the row is free again when its time with us is over.
      logged('mail', x)
      c.failed++
      quiet++
    }
  }
  return c
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
/**
 * For whoever has just made a move, or saved a form: call it once that is done, without letting the person wait for it
 * (after() from next/server). Sends what is due now, and tries a few seconds later again what failed, as a code can't wait for the
 * hourly sweep. Never throws: a move stands whatever happens to its email.
 */
export async function sendNow(o: { now?: () => Date; pauses?: number[] } = {}): Promise<void> {
  try {
    for (const ms of [0, ...(o.pauses ?? [3_000, 12_000])]) {
      if (ms) await wait(ms)
      if (!(await sendDue({ ms: 15_000, now: o.now })).failed) return
    }
  } catch (e) {
    logged('mail', e)
  }
}

/** The owner has one that was given up tried again, from the start. Not a code, which is long over by then. If an earlier try did go out more than a day ago, it goes twice: that is theirs to judge. */
export async function sendAgain(dedupeKey: string, who: Asker, now: Date = clockNow()): Promise<{ ok: true } | { error: string }> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  const done = await sql`update intro_emails set gave_up_at = null, tries = 0, maybe_at = null, next_at = ${now}, error = null where dedupe_key = ${dedupeKey} and gave_up_at is not null and kind not in ('owner', 'confirm') returning 1`
  return done.length ? { ok: true } : { error: 'There is nothing to send again.' }
}

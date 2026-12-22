import { sql } from '../db'
import { now as clockNow } from '../clock'
import { liveCreatorByHandle } from '../creator'
import { normaliseHandle } from '../handle'
import { BAD_EMAIL, checkEmail, setEmailFor, setPayoutFor } from '../home'
import { resolvePayout } from '../payout'
import type { Address } from 'viem'
import { currentChainId } from '../chain/config'
import { canRequest } from '../request-rules'
import { act, getBooking, insertRequest } from './store'
import { apply, COUNTER_DUE_LEAD_MS, dueDateError, MAX_OPEN_REQUESTS, MAX_PRICE_CENTS, MIN_PRICE_CENTS, type Booking, type Event, type EventInput, type Format } from './machine'
import { newCode } from './code'
import { notify } from '../notify'

/**
 * The founder's request (v7.2): a free ask. No money moves, no PaymentInfo is built, the escrow is not called.
 * createRequest checks everything again on the server (the sheet only helps), from the creator's own row: the
 * offer is the founder's number and a bad one is refused, never replaced by a price from the client.
 */

export const MAX_BRIEF = 1000
const MAX_LINK = 500
const BAD_LINK = 'Use an https link.'
const BAD_TAG = 'Use an X handle, like @draftbase.'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const FORMAT_WORD: Record<Format, string> = { post: 'posts', video: 'videos', podcast: 'podcasts' }

export type RequestInput = {
  handle: string
  format: string
  brief: string
  offerCents: number
  /** YYYY-MM-DD, or a full ISO time. */
  preferredAt: string
  mustLink?: string
  mustTag?: string
  email?: string
}

/**
 * Requests one person may send a minute: 10. KIT_BOOK_PER_MINUTE overrides it outside production only (e2e
 * sends as one person often); in production it is ignored.
 */
export function bookPerMinute(env: Record<string, string | undefined> = process.env): number {
  if (env.NODE_ENV === 'production') return 10
  const n = Number(env.KIT_BOOK_PER_MINUTE)
  return Number.isInteger(n) && n > 0 ? n : 10
}

/** A link the founder typed: https, no credentials, at most 500 characters. Null when blank. */
export function cleanLink(raw: unknown): string | null | { error: string } {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s) return null
  if (s.length > MAX_LINK) return { error: BAD_LINK }
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return { error: BAD_LINK }
    return u.toString()
  } catch {
    return { error: BAD_LINK }
  }
}

/** An X handle the post must tag: the @ is dropped, 1 to 15 of [A-Za-z0-9_]. Null when blank. */
export function cleanTag(raw: unknown): string | null | { error: string } {
  const s = typeof raw === 'string' ? raw.trim().replace(/^@/, '') : ''
  if (!s) return null
  return /^[A-Za-z0-9_]{1,15}$/.test(s) ? s : { error: BAD_TAG }
}

/** A picked day (YYYY-MM-DD) is the end of that day in UTC, 23:59:59.999Z ("Post by Dec 29" ends Dec 29). A full ISO time is taken as is. */
export function parseDate(raw: unknown): Date {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(raw)) return new Date(NaN)
  if (raw.length !== 10) return new Date(raw)
  const d = new Date(`${raw}T23:59:59.999Z`)
  // 2026-02-31 would roll into March: refuse a day that doesn't exist.
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw ? new Date(NaN) : d
}

export async function createRequest(founderXId: string, input: RequestInput, now: Date = clockNow()): Promise<{ code: string } | { error: string }> {
  const i = (input ?? {}) as Partial<RequestInput>
  const h = normaliseHandle(typeof i.handle === 'string' ? i.handle : '')
  const page = h ? await liveCreatorByHandle(h) : null
  const who = `@${page?.handle ?? h ?? 'they'}`
  const format = i.format
  if (format !== 'post' && format !== 'video' && format !== 'podcast') return { error: `${who} doesn't take that.` }
  if (page && !page.formats.includes(format)) return { error: `${who} doesn't take ${FORMAT_WORD[format]}.` }

  const text = typeof i.brief === 'string' ? i.brief.trim() : ''
  if (!text) return { error: 'Add a brief.' }
  if (text.length > MAX_BRIEF) return { error: 'Keep the brief under 1,000 characters.' }
  const offer = i.offerCents
  if (typeof offer !== 'number' || !Number.isSafeInteger(offer) || offer < MIN_PRICE_CENTS) return { error: 'Offer at least $1.' }
  if (offer > MAX_PRICE_CENTS) return { error: 'Offer at most $100,000.' }
  const when = parseDate(i.preferredAt)
  const late = dueDateError(when, now)
  if (late) return { error: late }
  const link = cleanLink(i.mustLink)
  if (link && typeof link === 'object') return link
  const tag = cleanTag(i.mustTag)
  if (tag && typeof tag === 'object') return tag
  const mail = typeof i.email === 'string' ? i.email.trim() : ''
  if (mail && (mail.length > 254 || !EMAIL.test(mail))) return { error: BAD_EMAIL }

  const [founder] = await sql`select id, x_followers, x_verified from creators where x_user_id = ${founderXId}`
  if (!founder) return { error: 'Sign in again.' }
  const [c] = h ? await sql`select id from creators where handle_lc = ${h} and live = true` : []
  if (c && Number(c.id) === Number(founder.id)) return { error: "You can't request yourself." }
  if (!c || !page) return { error: `${who} isn't taking requests.` }

  const ok = canRequest(
    { followers: founder.x_followers == null ? null : Number(founder.x_followers), verified: founder.x_verified == null ? null : founder.x_verified === true },
    page.rule,
    page.handle,
  )
  if ('error' in ok) return ok

  // One transaction per founder: the count and the insert can't interleave with another send.
  const made = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('kit.open_requests'), ${Number(founder.id)}::int)`
    const [{ n }] = await tx`
      select count(*)::int as n from bookings
      where chain_id = ${currentChainId()} and founder_id = ${founder.id} and creator_id = ${c.id} and state in ('requested', 'countered', 'accepted')`
    if (n >= MAX_OPEN_REQUESTS) return { error: `You have ${MAX_OPEN_REQUESTS} open requests to ${who}. Wait for an answer.` }
    return insertRequest(
      {
        code: newCode(),
        creatorId: Number(c.id),
        founderId: Number(founder.id),
        format,
        brief: text,
        priceCents: offer,
        preferredAt: when,
        link,
        mustTag: tag,
        now,
      },
      tx as unknown as Parameters<typeof insertRequest>[1],
    )
  })
  if ('error' in made) return made
  const b = made
  await notify('requested', b)
  if (mail) {
    const r = await setEmailFor(founderXId, mail)
    if ('error' in r) console.error('request: email not saved')
  }
  return { code: b.code }
}

// ---- the creator's answers and the founder's (v7.2 Task 4) ----

const NOT_YOURS = "You can't do that on this booking."
const NO_WALLET = 'Add where we send your money.'
const DECLINE_WORDS = { not_a_fit: 'Not a fit', too_much: 'Ask is too much' } as const

type Who = 'creator' | 'founder'

/** The booking, but only for the person who holds that side of it (null for anyone else, and for an unknown code). */
async function mine(code: string, xId: string, side: Who): Promise<Booking | null> {
  if (typeof code !== 'string' || typeof xId !== 'string') return null
  const b = await getBooking(code)
  if (!b) return null
  const [p] = await sql`select x_user_id from creators where id = ${side === 'creator' ? b.creatorId : b.founderId}`
  return p && p.x_user_id === xId ? b : null
}

type Wallet = { address: Address; name: string | null; via: 'base' | 'wallet'; fresh: boolean }

/**
 * Where the creator's money goes: the wallet they just gave (a basename or ENS name is resolved here, outside any
 * row lock), else the one saved. The receiver is fixed from this at the yes or the counter and never changes.
 */
async function walletFor(xId: string, payout: unknown, via: unknown): Promise<Wallet | { error: string }> {
  const given = typeof payout === 'string' ? payout.trim() : ''
  if (given) {
    const r = await resolvePayout(given)
    if ('error' in r) return r
    return { address: r.address, name: r.name, via: via === 'base' ? 'base' : 'wallet', fresh: true }
  }
  const [c] = await sql`select payout_address, payout_name, payout_via from creators where x_user_id = ${xId}`
  if (!c?.payout_address) return { error: NO_WALLET }
  return { address: c.payout_address as Address, name: (c.payout_name as string | null) ?? null, via: c.payout_via === 'base' ? 'base' : 'wallet', fresh: false }
}

/**
 * A creator's yes or counter: check the wallet, dry-run the transition (nothing is saved on a refusal), save the
 * wallet, then act. The dry run is the machine's own apply, so the rules live in one place.
 */
async function answer(
  code: string,
  xId: string,
  event: 'accept' | 'counter',
  input: { payout?: string; via?: string; email?: string },
  now: Date,
  eventInput: (b: Booking) => EventInput | { error: string },
): Promise<Booking | { error: string }> {
  const b = await mine(code, xId, 'creator')
  if (!b) return { error: NOT_YOURS }
  const mail = typeof input.email === 'string' ? input.email.trim() : ''
  const badMail = checkEmail(mail)
  if (badMail) return { error: badMail }
  const w = await walletFor(xId, input.payout, input.via)
  if ('error' in w) return w
  const ev = eventInput(b)
  if ('error' in ev) return ev
  const dry = apply(b, event as Event, now, { ...ev, receiver: w.address })
  if ('error' in dry) return dry
  if (w.fresh) {
    const saved = await setPayoutFor(xId, w.address, w.name, w.via)
    if ('error' in saved) return saved
  }
  if (mail) {
    const r = await setEmailFor(xId, mail)
    if ('error' in r) console.error('request: creator email not saved')
  }
  return act(code, { xUserId: xId }, event, { ...ev, receiver: w.address }, now)
}

/** The creator's yes: the post date and where the money goes. The founder then has 48h to pay. */
export async function acceptRequest(
  code: string,
  creatorXId: string,
  input: { dueAt: string; payout?: string; via?: string; email?: string },
  now: Date = clockNow(),
): Promise<Booking | { error: string }> {
  const i = (input ?? {}) as Partial<typeof input>
  return answer(code, creatorXId, 'accept', i, now, () => ({ dueAt: parseDate(i.dueAt) }))
}

/**
 * The creator's one counter: a price, a date, or both. The wallet is fixed now, so a counter the founder takes
 * becomes a yes with no further creator step.
 */
export async function counterRequest(
  code: string,
  creatorXId: string,
  input: { priceCents?: number | null; dueAt?: string | null; note?: string; payout?: string; via?: string; email?: string },
  now: Date = clockNow(),
): Promise<Booking | { error: string }> {
  const i = (input ?? {}) as Partial<typeof input>
  return answer(code, creatorXId, 'counter', i, now, (b) => {
    const hasDate = i.dueAt !== undefined && i.dueAt !== null && i.dueAt !== ''
    const hasPrice = i.priceCents !== undefined && i.priceCents !== null
    // No new date keeps the founder's preferred one, which must still be 120h out.
    if (!hasDate && b.preferredAt && dueDateError(b.preferredAt, now, COUNTER_DUE_LEAD_MS)) return { error: 'Pick a date too.' }
    return {
      ...(hasPrice ? { priceCents: i.priceCents as number } : {}),
      ...(hasDate ? { dueAt: parseDate(i.dueAt) } : {}),
      note: typeof i.note === 'string' ? i.note : undefined,
    }
  })
}

/** "Not a fit", "Ask is too much" or the creator's own words (1 to 500). The founder is told the reason. */
export async function declineRequest(
  code: string,
  creatorXId: string,
  input: { reason: 'not_a_fit' | 'too_much' | 'note'; note?: string },
  now: Date = clockNow(),
): Promise<Booking | { error: string }> {
  if (!(await mine(code, creatorXId, 'creator'))) return { error: NOT_YOURS }
  const k = input?.reason
  const reason = k === 'not_a_fit' || k === 'too_much' ? DECLINE_WORDS[k] : k === 'note' && typeof input.note === 'string' ? input.note : ''
  return act(code, { xUserId: creatorXId }, 'decline', { reason }, now)
}

/** The founder takes the counter: the price and date apply, and they have 48h to pay. */
export async function takeCounter(code: string, founderXId: string, now: Date = clockNow()): Promise<Booking | { error: string }> {
  if (!(await mine(code, founderXId, 'founder'))) return { error: NOT_YOURS }
  return act(code, { xUserId: founderXId }, 'take_counter', {}, now)
}

export async function refuseCounter(code: string, founderXId: string, now: Date = clockNow()): Promise<Booking | { error: string }> {
  if (!(await mine(code, founderXId, 'founder'))) return { error: NOT_YOURS }
  return act(code, { xUserId: founderXId }, 'refuse_counter', {}, now)
}

/** From requested, countered or accepted (before any money). From funded the machine refuses. */
export async function withdrawRequest(code: string, founderXId: string, now: Date = clockNow()): Promise<Booking | { error: string }> {
  if (!(await mine(code, founderXId, 'founder'))) return { error: NOT_YOURS }
  return act(code, { xUserId: founderXId }, 'withdraw', {}, now)
}

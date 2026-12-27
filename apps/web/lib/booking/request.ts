import { sql } from '../db'
import { now as clockNow } from '../clock'
import type { TransactionSql } from 'postgres'
import { liveCreatorByHandle, type CreatorPage } from '../creator'
import { bookFormat } from '../creator-page'
import { NOUN, orList, TARGET, UNCLAIMED_FORMATS } from '../formats'
import { ensurePlaceholder, offerTarget } from '../offer-target'
import { normaliseHandle } from '../handle'
import { BAD_EMAIL, checkEmail, setEmailFor, setPayoutFor } from '../home'
import { resolvePayout } from '../payout'
import type { Address } from 'viem'
import { currentChainId } from '../chain/config'
import { canRequest } from '../request-rules'
import { act, getBooking, insertRequest } from './store'
import { fundFromLock } from './lock'
import { apply, COUNTER_DUE_LEAD_MS, dueDateError, MAX_OPEN_REQUESTS, MAX_OPEN_UNCLAIMED, MAX_PRICE_CENTS, MIN_PRICE_CENTS, type Booking, type Event, type EventInput, type Format } from './machine'
import { newCode } from './code'
import { parsePostUrl } from './post-check'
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
const FORMAT_WORD: Record<Format, string> = { post: 'posts', video: 'videos', podcast: 'podcasts', quote: 'quote posts', reply: 'replies', call: 'calls' }

export type RequestInput = {
  handle: string
  format: string
  brief: string
  offerCents: number
  /** YYYY-MM-DD, or a full ISO time. */
  preferredAt: string
  mustLink?: string
  mustTag?: string
  /** A reply or a quote: the founder's post on X it is for. */
  targetUrl?: string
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

/** The post a reply or a quote is for (required, kept as its x.com link). Any other format takes none. */
function cleanTarget(format: Format, raw: unknown): { postId: string; url: string } | null | { error: string } {
  const s = typeof raw === 'string' ? raw.trim() : ''
  const t = TARGET[format]
  if (t) return parsePostUrl(s) ?? { error: t.missing }
  return s ? { error: 'Only a quote post is for another post.' } : null
}

/** A picked day (YYYY-MM-DD) is the end of that day in UTC, 23:59:59.999Z ("Post by Dec 29" ends Dec 29). A full ISO time is taken as is. */
export function parseDate(raw: unknown): Date {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(raw)) return new Date(NaN)
  if (raw.length !== 10) return new Date(raw)
  const d = new Date(`${raw}T23:59:59.999Z`)
  // 2026-02-31 would roll into March: refuse a day that doesn't exist.
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw ? new Date(NaN) : d
}

const UNCLAIMED_CAP = `You have ${MAX_OPEN_UNCLAIMED} open offers to people not on EarnKit yet. Wait for an answer.`
const offersAreFor = (handle: string) => `Offers to @${handle} are for ${orList(UNCLAIMED_FORMATS.map((f) => `a ${NOUN[f]}`))}.`

/** Who the request goes to: a live creator's page, or an X account not on EarnKit (v7.3). */
type Recipient = { kind: 'live'; page: CreatorPage } | { kind: 'unclaimed'; handle: string; xUserId: string }

/**
 * Whether this founder already has as many open requests to this person as one may (null: room for one more). Takes the
 * founder's lock, so two sent at once can't both pass: call it in the transaction that inserts the request.
 */
export async function openRequestsFull(tx: TransactionSql, founderId: number, creatorId: number, who: string): Promise<{ error: string } | null> {
  await tx`select pg_advisory_xact_lock(hashtext('kit.open_requests'), ${founderId}::int)`
  const [{ n }] = await tx`
    select count(*)::int as n from bookings
    where chain_id = ${currentChainId()} and founder_id = ${founderId} and creator_id = ${creatorId} and state in ('requested', 'countered', 'accepted')`
  return n >= MAX_OPEN_REQUESTS ? { error: tooManyOpen(who) } : null
}
const tooManyOpen = (who: string) => `You have ${MAX_OPEN_REQUESTS} open requests to ${who}. Wait for an answer.`

/**
 * A request to a live creator (their rules, formats and price page), or, since v7.3, an offer to any public X
 * account not on EarnKit: a placeholder creators row (live false), 7 days to reply, at most 5 such open offers
 * per founder, no creator rule, no "I don't do", no podcasts, and no notice to a placeholder creator. deps.allowCold
 * is the caller's per-IP allowance for an X read (lookup).
 */
export async function createRequest(
  founderXId: string,
  input: RequestInput,
  now: Date = clockNow(),
  deps: { allowCold?: () => boolean } = {},
): Promise<{ code: string } | { error: string }> {
  const i = (input ?? {}) as Partial<RequestInput>
  const h = normaliseHandle(typeof i.handle === 'string' ? i.handle : '')
  const page = h ? await liveCreatorByHandle(h) : null
  const who = `@${page?.handle ?? h ?? 'they'}`
  const format = bookFormat(i.format)
  if (!format) return { error: `${who} doesn't take that.` }
  if (page && !page.formats.includes(format)) return { error: `${who} doesn't take ${FORMAT_WORD[format]}.` }

  const target = cleanTarget(format, i.targetUrl)
  if (target && 'error' in target) return target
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

  let to: Recipient
  if (page) to = { kind: 'live', page }
  else {
    // Not live: anyone public on X. The cheap refusals come first, so a refused offer never pays for an X read:
    // the format, then the founder's open offers (unlocked here; the transaction below re-checks under its lock).
    if (h && !UNCLAIMED_FORMATS.includes(format)) return { error: offersAreFor(h) }
    const [{ open }] = await sql`
      select count(*)::int as open from bookings
      where chain_id = ${currentChainId()} and founder_id = ${founder.id} and unclaimed and state in ('requested', 'countered', 'accepted')`
    if (open >= MAX_OPEN_UNCLAIMED) return { error: UNCLAIMED_CAP }
    // The handle check reads X (or its cache) before anything is written.
    const t = await offerTarget(typeof i.handle === 'string' ? i.handle : '', { allowCold: deps.allowCold })
    if (t.kind === 'refused') return { error: t.message }
    if (t.kind === 'live') {
      // Went live between the two reads: the live rules apply, so start again from their page (no X call).
      const livePage = await liveCreatorByHandle(t.handle)
      if (!livePage) return { error: `@${t.handle} isn't taking requests.` }
      return createRequest(founderXId, { ...(i as RequestInput), handle: livePage.handle }, now, deps)
    }
    if (!UNCLAIMED_FORMATS.includes(format)) return { error: offersAreFor(t.handle) }
    if (t.xUserId === founderXId) return { error: "You can't request yourself." }
    to = { kind: 'unclaimed', handle: t.handle, xUserId: t.xUserId }
  }

  let liveId: number | null = null
  if (to.kind === 'live') {
    const [c] = await sql`select id from creators where handle_lc = ${h} and live = true`
    if (c && Number(c.id) === Number(founder.id)) return { error: "You can't request yourself." }
    if (!c) return { error: `${who} isn't taking requests.` }
    liveId = Number(c.id)
    const ok = canRequest(
      { followers: founder.x_followers == null ? null : Number(founder.x_followers), verified: founder.x_verified == null ? null : founder.x_verified === true },
      to.page.rule,
      to.page.handle,
    )
    if ('error' in ok) return ok
  }
  const toWho = to.kind === 'live' ? who : `@${to.handle}`
  const chain = currentChainId()

  // One transaction per founder: the counts and the insert can't interleave with another send.
  const made = await sql.begin(async (tx) => {
    let creatorId = liveId
    if (to.kind === 'live') {
      const full = await openRequestsFull(tx as unknown as TransactionSql, Number(founder.id), liveId as number, toWho)
      if (full) return full
    } else {
      await tx`select pg_advisory_xact_lock(hashtext('kit.open_requests'), ${Number(founder.id)}::int)`
      const [{ n }] = await tx`
        select count(*)::int as n from bookings b join creators c on c.id = b.creator_id
        where b.chain_id = ${chain} and b.founder_id = ${founder.id} and c.x_user_id = ${to.xUserId} and b.state in ('requested', 'countered', 'accepted')`
      if (n >= MAX_OPEN_REQUESTS) return { error: tooManyOpen(toWho) }
      const [{ open }] = await tx`
        select count(*)::int as open from bookings
        where chain_id = ${chain} and founder_id = ${founder.id} and unclaimed and state in ('requested', 'countered', 'accepted')`
      if (open >= MAX_OPEN_UNCLAIMED) return { error: UNCLAIMED_CAP }
      const p = await ensurePlaceholder(tx as unknown as TransactionSql, to.xUserId)
      if ('error' in p) return p
      creatorId = p.id
    }
    return insertRequest(
      {
        code: newCode(),
        creatorId: creatorId as number,
        founderId: Number(founder.id),
        format,
        brief: text,
        priceCents: offer,
        preferredAt: when,
        link,
        mustTag: tag,
        target,
        unclaimed: to.kind === 'unclaimed',
        now,
      },
      tx as unknown as Parameters<typeof insertRequest>[1],
    )
  })
  if ('error' in made) return made
  const b = made
  // A placeholder creator has no bell or email (notify skips it): the founder's own post is the delivery.
  await notify('requested', b)
  if (mail) {
    const r = await setEmailFor(founderXId, mail)
    if ('error' in r) console.error('request: email not saved')
  }
  return { code: b.code }
}

/** What "Request again" puts back in the sheet. */
export type Prefill = { brief: string; link: string | null; tag: string | null; targetUrl: string | null }

/** The founder's own released booking with this creator and format, to request again. Null for anything else. */
export async function requestAgain(code: string, founderXId: string, creatorHandle: string, format: Format): Promise<Prefill | null> {
  if (!/^[a-z2-7]{10}$/.test(code)) return null
  const [b] = await sql`
    select b.brief, b.link, b.must_tag, b.target_url from bookings b
    join creators f on f.id = b.founder_id join creators c on c.id = b.creator_id
    where b.code = ${code} and b.chain_id = ${currentChainId()} and b.state = 'released' and b.format = ${format}
      and f.x_user_id = ${founderXId} and c.handle_lc = ${creatorHandle.toLowerCase()} limit 1`
  return b ? { brief: b.brief, link: b.link ?? null, tag: b.must_tag ?? null, targetUrl: b.target_url ?? null } : null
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
 * wallet, then act. The dry run is the machine's own apply, so the rules live in one place. actOpts.save: what else to
 * save with the wallet (a call's booking link), only once the dry run passed.
 */
export async function answer(
  code: string,
  xId: string,
  event: 'accept' | 'counter',
  input: { payout?: string; via?: string; email?: string },
  now: Date,
  eventInput: (b: Booking) => EventInput | { error: string },
  actOpts: { notify?: boolean; save?: () => Promise<{ ok: true } | { error: string }> } = {},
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
    // Any row: a creator who isn't live answering an offer saves the wallet without going live.
    const saved = await setPayoutFor(xId, w.address, w.name, w.via, { anyRow: true })
    if ('error' in saved) return saved
  }
  if (actOpts.save) {
    const saved = await actOpts.save()
    if ('error' in saved) return saved
  }
  if (mail) {
    const r = await setEmailFor(xId, mail)
    if ('error' in r) console.error('request: creator email not saved')
  }
  return act(code, { xUserId: xId }, event, { ...ev, receiver: w.address }, now, actOpts)
}

/** A call is answered through lib/calls/request.ts, which also asks for the booking link its yes needs. */
const notACall = (b: Booking) => (b.format === 'call' ? { error: 'This is a call. You can answer it on its booking page.' } : null)

/**
 * The creator's yes: the post date and where the money goes. The founder then has 48h to pay, unless they
 * locked it at request time (v7.3 Task 6): then the yes funds the booking from the signed lock right away
 * (fundFromLock) and the founder hears `locked_on_yes`; on any fallback they get the usual `accepted` (pay
 * after yes, 48h).
 */
export async function acceptRequest(
  code: string,
  creatorXId: string,
  input: { dueAt: string; payout?: string; via?: string; email?: string },
  now: Date = clockNow(),
): Promise<Booking | { error: string }> {
  const i = (input ?? {}) as Partial<typeof input>
  const before = typeof code === 'string' ? await getBooking(code) : null
  const locked = !!before?.lock?.signature && !before.unclaimed
  const r = await answer(code, creatorXId, 'accept', i, now, (b) => notACall(b) ?? { dueAt: parseDate(i.dueAt) }, locked ? { notify: false } : {})
  if ('error' in r || !locked) return r
  const out = await fundFromLock(code, now)
  const b = (await getBooking(code)) ?? r
  // The creator's `locked` notice comes from authorizeAndFund; the founder hears once, here. An authorize still in
  // flight says nothing now: its landing sends `locked_on_yes` (store.ts fundLanded), or the lapse closes it.
  if ('funded' in out) await notify('locked_on_yes', b)
  else if (out.fallback !== 'in_flight') await notify('accepted', b)
  return b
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
    const call = notACall(b)
    if (call) return call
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

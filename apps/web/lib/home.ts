import { plainEmail } from './email-address'
import { sql } from './db'
import { currentChainId } from './chain/config'
import { settle } from './booking/store'
import { myCallProfile, type MyCallProfile } from './calls/profile'
import { BAD_ADDRESS, normalisePayout, payoutVia, type PayoutVia } from './creator'
import { lookupSelf } from './lookup'
import { orderedFormats } from './creator'
import { ruleFromRow, MAX_MIN_FOLLOWERS, MAX_WONT_DO, type RequestRule } from './request-rules'
import { NOUN, type Format, type SaleFormat } from './formats'
import { clampPrices, pricesFromRow, type PriceInput, type PriceSet } from './prices'
import { TOPICS } from './worth/topics'
import type { XProvider } from './x/provider'

export const UPDATED_TODAY = 'Updated today already'
export const BAD_EMAIL = "That isn't an email address."
export const MAX_TOPICS = 3
export const SIGN_IN = 'Sign in again.'
/** Live for calls only: the first post format goes on through goLiveChecked (/claim), which checks the X account. */
export const POSTS_FIRST = 'Add posts from your page first.'

type Result = { ok: true } | { error: string }

export type CreatorHome = {
  handle: string
  name: string
  avatarUrl: string | null
  live: boolean
  prices: PriceSet
  topics: string[]
  email: string | null
  /** Booking emails on (Task 9). Off after "Turn off booking emails"; saving an email turns them back on. */
  emailBookings: boolean
  payout: { address: string; name: string | null } | null
  rule: RequestRule
  wontDo: string | null
  formats: SaleFormat[]
  fetchedAt: Date | null
  /** Their call profile with the booking link (owner only); null before they set one up. */
  call: MyCallProfile | null
}

/** Everything the creator home shows, keyed on x_user_id. A price never set is absent. */
export async function creatorHome(xUserId: string): Promise<CreatorHome | null> {
  const [c] = await sql`
    select c.handle, c.name, c.avatar_url, c.live, c.price_post, c.price_video, c.price_podcast, c.price_quote, c.price_reply,
      c.topics, c.email, c.email_bookings, c.payout_address, c.payout_name, c.request_rule, c.request_min_followers, c.wont_do, c.formats_on, x.fetched_at
    from creators c left join x_profiles x on x.x_user_id = c.x_user_id
    where c.x_user_id = ${xUserId}`
  if (!c) return null
  return {
    handle: c.handle as string,
    name: (c.name as string | null) || (c.handle as string),
    avatarUrl: (c.avatar_url as string | null) ?? null,
    live: c.live === true,
    prices: pricesFromRow(c),
    topics: (c.topics as string[] | null) ?? [],
    email: (c.email as string | null) ?? null,
    emailBookings: c.email_bookings !== false,
    payout: c.payout_address ? { address: c.payout_address as string, name: (c.payout_name as string | null) ?? null } : null,
    rule: ruleFromRow(c.request_rule, c.request_min_followers),
    wontDo: (c.wont_do as string | null) ?? null,
    formats: orderedFormats(c.formats_on),
    fetchedAt: (c.fetched_at as Date | null) ?? null,
    call: await myCallProfile(xUserId),
  }
}

/** Each clamped to its format's floor (lib/prices.ts) up to $100,000, whole dollars; a missing one keeps the stored one. Live creators
 * with a post format on only: see POSTS_FIRST. */
export async function savePricesFor(xUserId: string, prices: PriceInput): Promise<Result> {
  const p = clampPrices(prices)
  const rows = await sql`
    update creators set
      price_post = coalesce(${p.post ?? null}::int, price_post), price_video = coalesce(${p.video ?? null}::int, price_video),
      price_podcast = coalesce(${p.podcast ?? null}::int, price_podcast), price_quote = coalesce(${p.quote ?? null}::int, price_quote),
      price_reply = coalesce(${p.reply ?? null}::int, price_reply),
      updated_at = now()
    where x_user_id = ${xUserId} and live = true and cardinality(formats_on) > 0 returning id`
  return rows.length ? { ok: true } : { error: await whyNoPosts(xUserId) }
}

/** Why the post settings changed nothing: live with no post format on, or not live at all. */
async function whyNoPosts(xUserId: string): Promise<string> {
  const [c] = await sql`select 1 from creators where x_user_id = ${xUserId} and live = true`
  return c ? POSTS_FIRST : SIGN_IN
}

/** Known topics only, no repeats, at most 3. An empty list is allowed. */
export async function setTopicsFor(xUserId: string, topics: string[]): Promise<Result> {
  if (!Array.isArray(topics)) return { error: 'Pick up to 3 topics.' }
  const list = [...new Set(topics)]
  if (list.length > MAX_TOPICS) return { error: 'Pick up to 3 topics.' }
  if (!list.every((t) => (TOPICS as readonly string[]).includes(t))) return { error: 'Pick from the list.' }
  const rows = await sql`
    update creators set topics = ${list}, updated_at = now() where x_user_id = ${xUserId} and live = true returning id`
  return rows.length ? { ok: true } : { error: SIGN_IN }
}

/** Who may request. A follower floor is a whole number from 1 to 10,000,000. */
export async function setRequestRuleFor(xUserId: string, rule: RequestRule): Promise<Result> {
  let kind: string = 'anyone'
  let min: number | null = null
  if (rule?.kind === 'verified') kind = 'verified'
  else if (rule?.kind === 'min_followers') {
    if (!Number.isInteger(rule.min) || rule.min < 1 || rule.min > MAX_MIN_FOLLOWERS) return { error: 'Pick a number from 1 to 10,000,000.' }
    kind = 'min_followers'
    min = rule.min
  } else if (rule?.kind !== 'anyone') return { error: 'Pick who can request.' }
  const rows = await sql`
    update creators set request_rule = ${kind}, request_min_followers = ${min}, updated_at = now()
    where x_user_id = ${xUserId} returning id`
  return rows.length ? { ok: true } : { error: SIGN_IN }
}

/** What they won't do: trimmed, at most 280, blank clears. */
export async function setWontDoFor(xUserId: string, text: string): Promise<Result> {
  const t = typeof text === 'string' ? text.trim() : ''
  if (t.length > MAX_WONT_DO) return { error: `Keep it to ${MAX_WONT_DO} characters.` }
  const rows = await sql`update creators set wont_do = ${t || null}, updated_at = now() where x_user_id = ${xUserId} returning id`
  return rows.length ? { ok: true } : { error: SIGN_IN }
}

/**
 * Which formats are offered. At least one; unknown values, repeats and formats not on sale are dropped. Turning one on
 * needs its price first: EarnKit never fills one in. Someone with none on is refused: see POSTS_FIRST.
 */
export async function setFormatsFor(xUserId: string, formats: Format[]): Promise<Result> {
  const list = orderedFormats(Array.isArray(formats) ? formats : [])
  if (list.length === 0) return { error: 'Keep at least one format on.' }
  const [c] = await sql`select formats_on, price_post, price_video, price_podcast, price_quote from creators where x_user_id = ${xUserId} and live = true`
  if (!c) return { error: SIGN_IN }
  const was = orderedFormats(c.formats_on)
  if (was.length === 0) return { error: POSTS_FIRST }
  const unpriced = list.find((f) => !was.includes(f) && c[`price_${f}`] == null)
  if (unpriced) return { error: `Set your price for a ${NOUN[unpriced]} first.` }
  const rows = await sql`update creators set formats_on = ${list}, updated_at = now()
    where x_user_id = ${xUserId} and live = true and cardinality(formats_on) > 0 returning id`
  return rows.length ? { ok: true } : { error: await whyNoPosts(xUserId) }
}

/** The format check alone: null when blank or a valid address, else the one message (Task 9: the email ask). */
export function checkEmail(input: string): string | null {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return null
  return plainEmail(raw) ? null : BAD_EMAIL
}

/** A checked email as it is stored (plainEmail). Null when blank. */
export const normaliseEmail = (input: string): string | null => plainEmail(input)

/**
 * Optional: blank clears it (stored as normaliseEmail has it). The first address
 * (none saved before) turns booking emails on; editing an address keeps the on/off state as it is.
 * turnOn: saved on a form that promises to write (and says so), so booking emails go on with it.
 */
export async function setEmailFor(xUserId: string, input: string, opts: { turnOn?: boolean } = {}): Promise<Result> {
  const raw = typeof input === 'string' ? input.trim() : ''
  const bad = checkEmail(raw)
  if (bad) return { error: bad }
  const email = normaliseEmail(raw)
  const rows = await sql`
    update creators set email = ${email},
      email_bookings = case when ${email !== null} and (email is null or ${opts.turnOn === true}) then true else email_bookings end, updated_at = now()
    where x_user_id = ${xUserId} returning id`
  return rows.length ? { ok: true } : { error: SIGN_IN }
}

/** Booking emails on or off (creator home). The bell keeps every item either way. */
export async function setEmailBookingsFor(xUserId: string, on: boolean): Promise<Result> {
  const rows = await sql`update creators set email_bookings = ${on === true}, updated_at = now() where x_user_id = ${xUserId} returning id`
  return rows.length ? { ok: true } : { error: SIGN_IN }
}

/**
 * Applies to new bookings. The address is checked again here; the name is display only. anyRow: any creators
 * row, live or not (a creator who isn't live answering an offer, v7.3); live is never touched either way.
 */
export async function setPayoutFor(
  xUserId: string,
  address: string,
  name: string | null,
  via: PayoutVia = 'wallet',
  opts: { anyRow?: boolean } = {},
): Promise<Result> {
  const addr = normalisePayout(typeof address === 'string' ? address : '')
  if (!addr) return { error: BAD_ADDRESS }
  const rows = await sql`
    update creators set payout_address = ${addr}, payout_name = ${name || null}, payout_via = ${payoutVia(via)}, updated_at = now()
    where x_user_id = ${xUserId} and (live = true or ${opts.anyRow === true}) returning id`
  return rows.length ? { ok: true } : { error: SIGN_IN }
}

/**
 * Fresh numbers from X, at most once a day. The slot is claimed atomically before X is called: no
 * attempt (success or failure) in the last 24h, and numbers not fetched in the last 24h (as at claim).
 * Goes through lookupSelf (member budget), which also brings name, handle and photo up to date.
 */
export async function refreshFor(xUserId: string, opts: { provider?: XProvider } = {}): Promise<Result> {
  const [before] = await sql`select fetched_at from x_profiles where x_user_id = ${xUserId}`
  const was = (before?.fetched_at as Date | undefined)?.getTime() ?? 0
  const claimed = await sql`
    update creators c set refresh_attempted_at = now()
    where c.x_user_id = ${xUserId} and c.live = true
      and (c.refresh_attempted_at is null or c.refresh_attempted_at < now() - interval '1 day')
      and not exists (select 1 from x_profiles x where x.x_user_id = c.x_user_id and x.fetched_at > now() - interval '1 day')
    returning c.id`
  if (claimed.length === 0) return { error: UPDATED_TODAY }
  await lookupSelf(xUserId, { refresh: true, provider: opts.provider })
  const [after] = await sql`select fetched_at from x_profiles where x_user_id = ${xUserId}`
  const now = (after?.fetched_at as Date | undefined)?.getTime() ?? 0
  return now > was ? { ok: true } : { error: "Couldn't reach X. Try again later." }
}

// ---- money and Needs you (v7.1 Task 6) ----

/** Everything paid to this creator: the price of each released booking, in cents. */
export async function creatorEarnings(xUserId: string): Promise<number> {
  const [r] = await sql`
    select coalesce(sum(b.price_cents), 0)::bigint as cents
    from bookings b join creators c on c.id = b.creator_id
    where b.chain_id = ${currentChainId()} and c.x_user_id = ${xUserId} and b.state = 'released'`
  return Number(r.cents)
}

export type NeedsYouItem = {
  code: string
  /** reply: a request to answer by reply_by. post: paid (funded), post by due_at. */
  what: 'reply' | 'post'
  by: Date
  format: Format
  priceCents: number
  /** The founder's name (or handle). */
  founder: string
}

/**
 * The posts that wait on this creator, soonest first (calls: callsNeedingYou in booking/list.ts): requests (reply by) and paid ones (post by). Each is settled first
 * (the read path; settle never waits), so a lapsed one is not listed. An accepted booking waits on the founder to
 * pay, so it is never listed; a paid one whose link is already submitted and waiting for its check needs nothing.
 */
export async function creatorNeedsYou(xUserId: string, now: Date = new Date()): Promise<NeedsYouItem[]> {
  const list = () => sql`
    select b.code, b.state, b.reply_by, b.due_at, b.format, b.price_cents, coalesce(nullif(f.name, ''), f.handle) as founder
    from bookings b join creators c on c.id = b.creator_id join creators f on f.id = b.founder_id
    where b.chain_id = ${currentChainId()} and c.x_user_id = ${xUserId} and b.format <> 'call' and (b.state = 'requested' or (b.state = 'funded' and b.post_submitted_url is null))
    order by b.id limit 50`
  const first = await list()
  for (const r of first) await settle(String(r.code), now).catch(() => null)
  const rows = first.length ? await list() : first
  return rows
    .map((r) => ({
      code: String(r.code),
      what: r.state === 'requested' ? ('reply' as const) : ('post' as const),
      by: (r.state === 'requested' ? r.reply_by : r.due_at) as Date,
      format: r.format as NeedsYouItem['format'],
      priceCents: Number(r.price_cents),
      founder: String(r.founder),
    }))
    .sort((a, b) => a.by.getTime() - b.by.getTime())
}

/** Whether our emails reach this person, for the pages that would otherwise promise one. off: an address, with booking emails turned off. */
export type EmailState = 'on' | 'off' | 'none'
export async function emailState(xUserId: string): Promise<EmailState> {
  const [c] = await sql`select email, email_bookings from creators where x_user_id = ${xUserId}`
  return !c?.email ? 'none' : c.email_bookings === false ? 'off' : 'on'
}

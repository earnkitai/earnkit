import { getAddress, isAddress, zeroAddress } from 'viem'
import { sql } from './db'
import { publicCall, type PublicCall } from './calls/profile'
import { clampPrices, NEED_POST_PRICE, pricesFromRow, type PriceInput, type PriceSet } from './prices'
import { ruleFromRow, type RequestRule } from './request-rules'
import { FORMATS_ON_SALE, type SaleFormat } from './formats'
import type { XUserProfile } from './x/provider'

export const BAD_ADDRESS = "That isn't a Base address."

export type CreatorState = {
  handle: string
  name: string | null
  avatarUrl: string | null
  live: boolean
  /** Their calls (v8.0): on, set up but turned off, or null when never set up. Never the booking link. */
  calls: 'on' | 'off' | null
  /** A post format is on. False for someone live for calls only. */
  posts: boolean
  email: string | null
}

/** The signed-in person's own state: email is theirs, so never for a public page. */
export async function creatorByXUserId(xUserId: string): Promise<CreatorState | null> {
  const [c] = await sql`
    select handle, name, avatar_url, live, call_on, call_price, formats_on, email from creators where x_user_id = ${xUserId}`
  if (!c) return null
  return {
    // As X writes it; handle_lc is only for matching.
    handle: c.handle as string,
    name: (c.name as string | null) ?? null,
    avatarUrl: (c.avatar_url as string | null) ?? null,
    live: c.live === true,
    calls: c.call_price == null ? null : c.call_on === true ? 'on' : 'off',
    posts: orderedFormats(c.formats_on).length > 0,
    email: (c.email as string | null) ?? null,
  }
}

/** A payout address we can send USDC on Base to: valid, checksum-correct if mixed case, never the zero address. */
export function normalisePayout(input: string): `0x${string}` | null {
  const a = input.trim()
  if (!isAddress(a)) return null
  const out = getAddress(a)
  return out === zeroAddress ? null : out
}

/** How a payout address was picked: through Base Account, or typed or pasted (their own wallet). */
export type PayoutVia = 'base' | 'wallet'
/** Anything from the client that is not 'base' counts as an own wallet. */
export const payoutVia = (v: unknown): PayoutVia => (v === 'base' ? 'base' : 'wallet')

/**
 * Sets the prices given (clamped; a missing one keeps the stored one), the payout address (and the name it was picked by) and live = true. The post price
 * is required. Going live turns on exactly the formats given a price, so one left blank is off and never shows a price
 * the creator didn't set; a creator with formats on keeps them as they are (someone live for calls only has none). Fills topics from the X profile
 * when the creator has none yet. Returns an error message instead of throwing.
 */
export async function goLiveFor(
  xUserId: string,
  prices: PriceInput,
  payoutAddress?: string,
  payoutName: string | null = null,
  via: PayoutVia | null = null,
): Promise<{ ok: true } | { error: string }> {
  // Signup is X plus prices. A payout given here is saved; one not given leaves the saved one (Accept asks for it).
  const given = typeof payoutAddress === 'string' && payoutAddress.trim() !== ''
  const addr = given ? normalisePayout(payoutAddress as string) : null
  if (given && !addr) return { error: BAD_ADDRESS }
  const p = clampPrices(prices)
  if (p.post === undefined) return { error: NEED_POST_PRICE }
  const on = FORMATS_ON_SALE.filter((f) => p[f] !== undefined)
  const rows = await sql`
    update creators c set
      price_post = coalesce(${p.post ?? null}::int, price_post), price_video = coalesce(${p.video ?? null}::int, price_video),
      price_podcast = coalesce(${p.podcast ?? null}::int, price_podcast), price_quote = coalesce(${p.quote ?? null}::int, price_quote),
      price_reply = coalesce(${p.reply ?? null}::int, price_reply),
      payout_address = coalesce(${addr}, c.payout_address),
      payout_name = case when ${addr}::text is null then c.payout_name else ${payoutName || null} end,
      payout_via = case when ${addr}::text is null then c.payout_via else ${payoutVia(via)} end,
      formats_on = case when c.live and cardinality(c.formats_on) > 0 then c.formats_on else ${on}::text[] end,
      live = true, updated_at = now(),
      topics = case when cardinality(c.topics) = 0
        then coalesce((select x.topics from x_profiles x where x.x_user_id = c.x_user_id), c.topics)
        else c.topics end
    where c.x_user_id = ${xUserId}
    returning c.id`
  if (rows.length === 0) return { error: 'Sign in again to go live.' }
  return { ok: true }
}

export type CreatorPage = {
  /** The stored handle, in the case the creator signed up with. */
  handle: string
  name: string
  avatarUrl: string | null
  bio: string | null
  /** Verified on X when they last signed in. */
  verified: boolean
  reach: number | null
  engagement: number | null
  followers: number | null
  /** 90th percentile of impressions; null on rows not refreshed since v7.1. */
  reachP90: number | null
  topics: string[]
  prices: PriceSet
  /** The formats the creator offers, in page order. One with no price is left out. */
  formats: SaleFormat[]
  /** What they won't do, in their words. */
  wontDo: string | null
  rule: RequestRule
  /** Their calls (v8.0); null when they take none. Never the booking link: this object reaches the browser. */
  call: PublicCall | null
  /** They set up calls and turned them off: "Not taking calls right now". False when they never set them up. */
  callsOff: boolean
}

/**
 * A live creator's public page, from the DB only (never X). Matches the handle in any case.
 */
export async function liveCreatorByHandle(handle: string): Promise<CreatorPage | null> {
  const h = handle.trim().replace(/^@/, '').toLowerCase()
  if (!h) return null
  const [c] = await sql`
    select c.handle, c.handle_lc, coalesce(c.name, x.name) as name,
      coalesce(c.avatar_url, x.avatar_url) as avatar_url, coalesce(c.bio, x.bio) as bio,
      x.typical_reach, x.engagement, x.followers, x.reach_p90, c.topics, c.price_post, c.price_video, c.price_podcast,
      c.price_quote, c.price_reply,
      c.formats_on, c.wont_do, c.request_rule, c.request_min_followers, c.x_verified,
      c.call_on, c.call_price, c.call_roles, c.call_for, c.call_not_for, coalesce(c.x_followers, x.followers) as call_followers
    from creators c left join x_profiles x on x.x_user_id = c.x_user_id
    where c.handle_lc = ${h} and c.live = true`
  if (!c) return null
  const reach = (c.typical_reach as number | null) ?? null
  const prices = pricesFromRow(c)
  return {
    handle: (c.handle as string) || (c.handle_lc as string),
    name: (c.name as string | null) || (c.handle as string),
    avatarUrl: (c.avatar_url as string | null) ?? null,
    bio: (c.bio as string | null) ?? null,
    verified: c.x_verified === true,
    reach,
    engagement: c.engagement == null ? null : Number(c.engagement),
    followers: c.followers == null ? null : Number(c.followers),
    reachP90: c.reach_p90 == null ? null : Number(c.reach_p90),
    topics: (c.topics as string[] | null) ?? [],
    prices,
    formats: orderedFormats(c.formats_on).filter((f) => prices[f] !== undefined),
    wontDo: (c.wont_do as string | null) ?? null,
    rule: ruleFromRow(c.request_rule, c.request_min_followers),
    call: publicCall(c),
    callsOff: c.call_on !== true && c.call_price != null,
  }
}

/** Stored formats in page order; unknown values, and formats not on sale, are dropped. */
export function orderedFormats(stored: unknown): SaleFormat[] {
  const have = Array.isArray(stored) ? stored : []
  return FORMATS_ON_SALE.filter((f) => have.includes(f))
}

/**
 * After a fresh X read: if this account is a creator, their name, handle (as X writes it) and photo
 * follow X. Nothing happens for anyone else. If the handle moved here from another creator, that one
 * is parked (as at sign-in) so the unique index never blocks the rightful owner.
 */
export async function syncCreatorFromX(u: XUserProfile): Promise<void> {
  const lc = u.handle.toLowerCase()
  if (!lc) return
  await sql.begin(async (tx) => {
    const [me] = await tx`select 1 from creators where x_user_id = ${u.id}`
    if (!me) return
    await tx`update creators set handle_lc = '~' || x_user_id where handle_lc = ${lc} and x_user_id <> ${u.id}`
    await tx`
      update creators set handle = ${u.handle}, handle_lc = ${lc}, name = ${u.name},
        avatar_url = ${u.avatarUrl}, updated_at = now()
      where x_user_id = ${u.id}
        and (handle, handle_lc, name, avatar_url) is distinct from (${u.handle}, ${lc}, ${u.name}, ${u.avatarUrl})`
  })
}

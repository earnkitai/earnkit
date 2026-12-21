import { getAddress, isAddress, zeroAddress } from 'viem'
import { sql } from './db'
import { clampPrices, type PriceSet } from './prices'

export const BAD_ADDRESS = "That isn't a Base address."

export type CreatorState = {
  handle: string
  name: string | null
  avatarUrl: string | null
  live: boolean
  pricePost: number | null
}

export async function creatorByXUserId(xUserId: string): Promise<CreatorState | null> {
  const [c] = await sql`
    select handle_lc, name, avatar_url, live, price_post from creators where x_user_id = ${xUserId}`
  if (!c) return null
  return {
    handle: c.handle_lc as string,
    name: (c.name as string | null) ?? null,
    avatarUrl: (c.avatar_url as string | null) ?? null,
    live: c.live === true,
    pricePost: (c.price_post as number | null) ?? null,
  }
}

/** A payout address we can send USDC on Base to: valid, checksum-correct if mixed case, never the zero address. */
export function normalisePayout(input: string): `0x${string}` | null {
  const a = input.trim()
  if (!isAddress(a)) return null
  const out = getAddress(a)
  return out === zeroAddress ? null : out
}

/**
 * Sets prices (clamped), the payout address and live = true. Fills topics from the X profile
 * when the creator has none yet. Returns an error message instead of throwing.
 */
export async function goLiveFor(
  xUserId: string,
  prices: PriceSet,
  payoutAddress: string,
): Promise<{ ok: true } | { error: string }> {
  const addr = normalisePayout(typeof payoutAddress === 'string' ? payoutAddress : '')
  if (!addr) return { error: BAD_ADDRESS }
  const p = clampPrices(prices)
  const rows = await sql`
    update creators c set
      price_post = ${p.post}, price_video = ${p.video}, price_podcast = ${p.podcast},
      payout_address = ${addr}, live = true, updated_at = now(),
      topics = case when cardinality(c.topics) = 0
        then coalesce((select x.topics from x_profiles x where x.x_user_id = c.x_user_id), c.topics)
        else c.topics end
    where c.x_user_id = ${xUserId}
    returning c.id`
  if (rows.length === 0) return { error: 'Sign in again to go live.' }
  return { ok: true }
}

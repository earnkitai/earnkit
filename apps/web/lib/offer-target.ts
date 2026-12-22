import type { TransactionSql } from 'postgres'
import { sql } from './db'
import { normaliseHandle } from './handle'
import { lookup } from './lookup'
import type { XProvider } from './x/provider'

/**
 * Who a founder's offer goes to (v7.3): a live creator, or any public X account not on EarnKit (unclaimed). The
 * handle is checked with the worth lookup and its cache, in the public lane of the X spend cap; a live creator
 * needs no X call. Sending to an unclaimed account makes a placeholder creators row (ensurePlaceholder), live
 * false, keyed on the X id, so when that person signs in with X it is their row.
 */

type RefusalReason = 'protected' | 'not_found' | 'invalid' | 'busy' | 'paused'

export type OfferTarget =
  | { kind: 'live'; handle: string }
  | { kind: 'unclaimed'; handle: string; name: string; avatarUrl: string | null; xUserId: string }
  | { kind: 'refused'; reason: RefusalReason; message: string }

export const REFUSAL: Record<RefusalReason, (h: string) => string> = {
  protected: (h) => `@${h}'s account is private. Offers go to public accounts.`,
  not_found: (h) => `There's no X account called @${h}.`,
  invalid: () => "That isn't an X handle.",
  busy: () => "X isn't answering right now. Try again in a minute.",
  paused: () => 'Checking X is paused for now. Try again later.',
}

const refused = (reason: RefusalReason, h: string): OfferTarget => ({ kind: 'refused', reason, message: REFUSAL[reason](h) })

type Profile = { x_user_id: string; handle: string | null; handle_lc: string; name: string | null; avatar_url: string | null; bio: string | null; protected: boolean | null }

async function liveHandle(where: { handleLc: string } | { xUserId: string }): Promise<string | null> {
  const [c] =
    'handleLc' in where
      ? await sql`select handle, handle_lc from creators where handle_lc = ${where.handleLc} and live = true`
      : await sql`select handle, handle_lc from creators where x_user_id = ${where.xUserId} and live = true`
  return c ? ((c.handle as string) || (c.handle_lc as string)) : null
}

export async function offerTarget(handle: string, opts: { allowCold?: () => boolean; provider?: XProvider } = {}): Promise<OfferTarget> {
  const h = normaliseHandle(handle)
  if (!h) return refused('invalid', typeof handle === 'string' ? handle : '')
  const live = await liveHandle({ handleLc: h })
  if (live) return { kind: 'live', handle: live }

  const r = await lookup(h, { scope: 'public', allowCold: opts.allowCold, provider: opts.provider })
  if (r.kind === 'protected' || r.kind === 'not_found' || r.kind === 'invalid' || r.kind === 'busy' || r.kind === 'paused') return refused(r.kind, h)

  // other, too_few_posts (public, not live), or member/claimable: the DB says who holds the account now.
  const [p] = await sql<Profile[]>`
    select x_user_id, handle, handle_lc, name, avatar_url, bio, protected from x_profiles
    where handle_lc = ${h} order by fetched_at desc limit 1`
  if (!p) return refused('busy', h)
  if (p.protected) return refused('protected', h)
  const holder = await liveHandle({ xUserId: p.x_user_id })
  if (holder) return { kind: 'live', handle: holder }
  const shown = p.handle || p.handle_lc
  return { kind: 'unclaimed', handle: shown, name: p.name || shown, avatarUrl: p.avatar_url, xUserId: p.x_user_id }
}

/**
 * The placeholder creators row for an unclaimed X account, from its x_profiles row, inside the caller's
 * transaction. A different non-live row holding the same handle is parked (handle_lc = '~' || x_user_id, as
 * sign-in does); a live one never is (refused as busy). An existing row for this X id keeps everything; live
 * stays false on a new one.
 */
export async function ensurePlaceholder(tx: TransactionSql, xUserId: string): Promise<{ id: number; handle: string } | { error: string }> {
  const [p] = await tx<Profile[]>`
    select x_user_id, handle, handle_lc, name, avatar_url, bio, protected from x_profiles where x_user_id = ${xUserId}`
  if (!p) return { error: REFUSAL.busy('') }
  const shown = p.handle || p.handle_lc
  if (p.protected) return { error: REFUSAL.protected(shown) }

  const [mine] = await tx`select id, handle from creators where x_user_id = ${xUserId}`
  if (mine) return { id: Number(mine.id), handle: mine.handle as string }

  const lc = p.handle_lc
  const [holder] = await tx`select live from creators where handle_lc = ${lc} and x_user_id <> ${xUserId} for update`
  if (holder?.live === true) return { error: REFUSAL.busy(shown) }
  if (holder) await tx`update creators set handle_lc = '~' || x_user_id where handle_lc = ${lc} and x_user_id <> ${xUserId} and live = false`

  const [row] = await tx`
    insert into creators (x_user_id, handle, handle_lc, name, avatar_url, bio)
    values (${xUserId}, ${shown}, ${lc}, ${p.name}, ${p.avatar_url}, ${p.bio})
    on conflict (x_user_id) do update set updated_at = creators.updated_at
    returning id, handle`
  return { id: Number(row.id), handle: row.handle as string }
}

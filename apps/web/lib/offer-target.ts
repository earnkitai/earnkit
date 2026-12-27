import type { TransactionSql } from 'postgres'
import { sql } from './db'
import { normaliseHandle } from './handle'
import { lookup } from './lookup'
import { allowColdLookup, makeLimiter } from './rate-limit'
import type { XProvider } from './x/provider'

/**
 * Who a founder's offer goes to (v7.3): a live creator, or any public X account not on EarnKit (unclaimed). The
 * handle is checked with the X lookup and its cache, in the public lane of the X spend cap; a live creator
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

  if (r.kind === 'member' || r.kind === 'claimable') {
    // The cache ties the handle to someone on EarnKit, maybe stale: the creators row holding the handle wins.
    const [c] = await sql`select x_user_id, handle, handle_lc, name, avatar_url, live from creators where handle_lc = ${h}`
    if (c) {
      if (c.live === true) return { kind: 'live', handle: (c.handle as string) || h }
      const shown = (c.handle as string) || h
      return { kind: 'unclaimed', handle: shown, name: (c.name as string | null) || shown, avatarUrl: (c.avatar_url as string | null) ?? null, xUserId: c.x_user_id as string }
    }
  }

  // other, too_few_posts (public, not live), or a member/claimable no row holds by handle: the newest X read says who.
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
 * transaction (placeholder true, live false), serialized per handle. An existing row for this X id keeps everything. A different row
 * holding the same handle is parked (handle_lc = '~' || x_user_id, as sign-in does) only when it is itself a
 * placeholder; a row that ever signed in (live or not) never loses its handle to an offer (refused as busy).
 */
export async function ensurePlaceholder(tx: TransactionSql, xUserId: string): Promise<{ id: number; handle: string } | { error: string }> {
  const [p] = await tx<Profile[]>`
    select x_user_id, handle, handle_lc, name, avatar_url, bio, protected from x_profiles where x_user_id = ${xUserId}`
  if (p?.protected) return { error: REFUSAL.protected(p.handle || p.handle_lc) }
  // One first offer per handle at a time (founders lock only their own counts): a second founder waits here, then
  // finds the row the first one made instead of tripping the handle_lc unique index.
  if (p) await tx`select pg_advisory_xact_lock(hashtext('kit.placeholder'), hashtext(${p.handle_lc}))`
  const [mine] = await tx`select id, handle from creators where x_user_id = ${xUserId}`
  if (mine) return { id: Number(mine.id), handle: mine.handle as string }
  if (!p) return { error: REFUSAL.busy('') }
  const shown = p.handle || p.handle_lc

  const lc = p.handle_lc
  const [holder] = await tx`select placeholder from creators where handle_lc = ${lc} and x_user_id <> ${xUserId} for update`
  if (holder && holder.placeholder !== true) return { error: REFUSAL.busy(shown) }
  if (holder) await tx`update creators set handle_lc = '~' || x_user_id where handle_lc = ${lc} and x_user_id <> ${xUserId} and placeholder`

  const [row] = await tx`
    insert into creators (x_user_id, handle, handle_lc, name, avatar_url, bio, placeholder)
    values (${xUserId}, ${shown}, ${lc}, ${p.name}, ${p.avatar_url}, ${p.bio}, true)
    on conflict (x_user_id) do update set updated_at = creators.updated_at
    returning id, handle`
  return { id: Number(row.id), handle: row.handle as string }
}

// Same policy as the /@handle pages: 20 a minute per IP, and a cold X read spends one of the IP's daily lookups.
const findLimit = makeLimiter(20, 60_000)

/**
 * The /creators box (findOfferAction): where an offer to this handle is made, or the plain-words refusal. A live
 * creator and a public X account not on EarnKit both go to /@handle; the X read it may cost is cached, so the
 * page view after it charges nothing.
 */
export async function findOffer(handle: string, ip: string, opts: { provider?: XProvider } = {}): Promise<{ href: string } | { error: string }> {
  if (!findLimit(ip)) return { error: 'Too many tries. Wait a minute.' }
  const t = await offerTarget(handle, { allowCold: () => allowColdLookup(ip), provider: opts.provider })
  return t.kind === 'refused' ? { error: t.message } : { href: `/@${t.handle}` }
}

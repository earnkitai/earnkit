import { sql } from './db'
import { syncCreatorFromX } from './creator'
import { normaliseHandle } from './handle'
import type { PriceSet } from './prices'
import { WORTH } from './worth/config'
import { engagement, inferTopics, p90, priceRange, prices, selectRecent, typicalReach } from './worth/worth'
import { X_COSTS } from './x/costs'
import { getProvider, type XProvider } from './x/provider'
import { chargeX, hasHeadroom, type SpendScope } from './x/spend'

type Prices = PriceSet
type Who = { handle: string; name: string; avatarUrl: string | null }

export type LookupResult =
  | ({ kind: 'member'; reach: number; engagement: number | null; prices: Prices } & Who)
  | ({ kind: 'claimable'; reach: number; engagement: number | null; prices: Prices } & Who)
  | ({ kind: 'other'; reach: number; range: { low: number; high: number } } & Who)
  | { kind: 'too_few_posts' | 'protected' | 'not_found' | 'invalid' | 'busy' | 'paused' }

type Profile = {
  x_user_id: string
  handle: string | null
  handle_lc: string
  name: string | null
  avatar_url: string | null
  protected: boolean | null
  typical_reach: number | null
  engagement: string | null
  fetched_at: Date
}

const DAY_MS = 86_400_000
const MISS_MS = DAY_MS

function logFailure(err: unknown) {
  console.error('x: lookup failed', err instanceof Error ? err.message : 'unknown')
}

async function cachedByHandle(handle: string): Promise<Profile | undefined> {
  const [row] = await sql<Profile[]>`
    select x_user_id, handle, handle_lc, name, avatar_url, protected, typical_reach, engagement, fetched_at
    from x_profiles where handle_lc = ${handle} order by fetched_at desc limit 1`
  return row
}

/** Name, handle and photo as X shows them. handle_lc is only for matching. */
function whoOf(p: Profile, handle: string | null = null): Who {
  const shown = handle || p.handle || p.handle_lc
  return { handle: shown, name: p.name || shown, avatarUrl: p.avatar_url }
}

async function fromProfile(p: Profile): Promise<LookupResult> {
  const who = whoOf(p)
  if (p.protected) return { kind: 'protected' }
  if (p.typical_reach == null) return { kind: 'too_few_posts' }
  const reach = p.typical_reach
  const eng = p.engagement == null ? null : Number(p.engagement)
  const [c] = await sql`
    select price_post, price_video, price_podcast, price_quote, price_reply from creators
    where x_user_id = ${p.x_user_id} and live = true`
  if (c) {
    const d = prices(reach)
    return {
      kind: 'member',
      ...who,
      reach,
      engagement: eng,
      prices: {
        post: c.price_post ?? d.post,
        video: c.price_video ?? d.video,
        podcast: c.price_podcast ?? d.podcast,
        quote: c.price_quote ?? d.quote,
        reply: c.price_reply ?? d.reply,
      },
    }
  }
  return { kind: 'other', ...who, reach, range: priceRange(prices(reach).post) }
}

/** Stale cache for a live member still renders; anything else is busy (or paused, when X is switched off). */
async function staleOrBusy(stale: Profile | undefined, kind: 'busy' | 'paused' = 'busy'): Promise<LookupResult> {
  if (stale) {
    const r = await fromProfile(stale)
    if (r.kind === 'member') return r
  }
  return { kind }
}

async function fetchAndStore(
  handle: string,
  provider: XProvider,
  scope: SpendScope,
  allowCold?: () => boolean,
): Promise<{ profile: Profile } | { result: LookupResult }> {
  // No X credentials: say so before charging anything.
  if (provider.ready && !provider.ready()) return { result: { kind: 'paused' } }
  const full = X_COSTS.userRead + X_COSTS.postRead * X_COSTS.postsPerRead
  if (!(await hasHeadroom(full, scope))) return { result: { kind: 'busy' } }
  // The caller's own daily allowance (per IP), spent only when X is really called.
  if (allowCold && !allowCold()) return { result: { kind: 'busy' } }
  if (!(await chargeX(X_COSTS.userRead, scope))) return { result: { kind: 'busy' } }
  const user = await provider.userByHandle(handle)
  if (user === 'not_found' || user === 'suspended') {
    await sql`insert into x_misses (handle_lc, kind, at) values (${handle}, ${user}, now())
      on conflict (handle_lc) do update set kind = excluded.kind, at = excluded.at`
    return { result: { kind: 'not_found' } }
  }

  let reach: number | null = null
  let eng: number | null = null
  let spread: number | null = null
  let counted = 0
  let topics: string[] = []
  if (!user.protected) {
    if (!(await chargeX(X_COSTS.postRead * X_COSTS.postsPerRead, scope))) return { result: { kind: 'busy' } }
    const posts = await provider.recentPosts(user.id, X_COSTS.postsPerRead)
    const used = selectRecent(posts.map((p) => p.metrics), new Date())
    counted = used.length
    reach = typicalReach(used, new Date())
    eng = reach == null ? null : engagement(used)
    spread = reach == null ? null : p90(used.map((p) => p.impressions))
    topics = inferTopics(user.bio, posts.map((p) => p.text))
  }
  const handleLc = user.handle.toLowerCase()
  const [row] = await sql<Profile[]>`
    insert into x_profiles (x_user_id, handle, handle_lc, name, avatar_url, bio, followers, protected,
      typical_reach, engagement, reach_p90, posts_counted, topics, fetched_at)
    values (${user.id}, ${user.handle}, ${handleLc}, ${user.name}, ${user.avatarUrl}, ${user.bio}, ${user.followers},
      ${user.protected}, ${reach}, ${eng == null ? null : eng.toFixed(4)}, ${spread}, ${counted}, ${topics}, now())
    on conflict (x_user_id) do update set
      handle = excluded.handle, handle_lc = excluded.handle_lc, name = excluded.name, avatar_url = excluded.avatar_url,
      bio = excluded.bio, followers = excluded.followers, protected = excluded.protected,
      typical_reach = excluded.typical_reach, engagement = excluded.engagement, reach_p90 = excluded.reach_p90,
      posts_counted = excluded.posts_counted, topics = excluded.topics, fetched_at = excluded.fetched_at
    returning x_user_id, handle, handle_lc, name, avatar_url, protected, typical_reach, engagement, fetched_at`
  await sql`delete from x_misses where handle_lc = ${handleLc}`
  // A creator's name, handle and photo follow X; avatar URLs die when the photo changes.
  // Best effort: a failed write-back never fails the lookup.
  await syncCreatorFromX(user).catch(logFailure)
  return { profile: row }
}

export async function lookup(
  handleInput: string,
  opts: { refresh?: boolean; provider?: XProvider; scope?: SpendScope; allowCold?: () => boolean } = {},
): Promise<LookupResult> {
  const handle = normaliseHandle(handleInput)
  if (!handle) return { kind: 'invalid' }
  try {
    const cached = await cachedByHandle(handle)
    const fresh = cached && Date.now() - cached.fetched_at.getTime() < WORTH.cacheDays * DAY_MS
    if (cached && fresh && !opts.refresh) return await fromProfile(cached)

    if (!opts.refresh) {
      const [miss] = await sql`select 1 from x_misses where handle_lc = ${handle}
        and at > now() - ${MISS_MS / 1000} * interval '1 second'`
      if (miss) return { kind: 'not_found' }
    }

    let scope: SpendScope = opts.scope ?? 'public'
    if (cached && !opts.scope && (await fromProfile(cached)).kind === 'member') scope = 'member'
    const out = await fetchAndStore(handle, opts.provider ?? getProvider(), scope, opts.allowCold)
    if ('result' in out) {
      const k = out.result.kind
      return k === 'busy' || k === 'paused' ? await staleOrBusy(cached, k) : out.result
    }
    return await fromProfile(out.profile)
  } catch (err) {
    // Provider timeouts, 5xx, 429, network and DB hiccups never reach the caller.
    logFailure(err)
    try {
      return await staleOrBusy(await cachedByHandle(handle))
    } catch (err2) {
      logFailure(err2)
      return { kind: 'busy' }
    }
  }
}

async function cachedById(xUserId: string): Promise<Profile | undefined> {
  const [row] = await sql<Profile[]>`
    select x_user_id, handle, handle_lc, name, avatar_url, protected, typical_reach, engagement, fetched_at
    from x_profiles where x_user_id = ${xUserId}`
  return row
}

type SelfCreator = { handle: string; handle_lc: string; live: boolean; price_post: number | null; price_video: number | null; price_podcast: number | null; price_quote: number | null; price_reply: number | null }

function selfFromProfile(p: Profile, c: SelfCreator): LookupResult {
  if (p.protected) return { kind: 'protected' }
  if (p.typical_reach == null) return { kind: 'too_few_posts' }
  const who = whoOf(p, c.handle)
  const reach = p.typical_reach
  const eng = p.engagement == null ? null : Number(p.engagement)
  const d = prices(reach)
  if (c.live) {
    return {
      kind: 'member',
      ...who,
      reach,
      engagement: eng,
      prices: {
        post: c.price_post ?? d.post,
        video: c.price_video ?? d.video,
        podcast: c.price_podcast ?? d.podcast,
        quote: c.price_quote ?? d.quote,
        reply: c.price_reply ?? d.reply,
      },
    }
  }
  return { kind: 'claimable', ...who, reach, engagement: eng, prices: d }
}

/**
 * The signed-in creator's own worth. Keyed on x_user_id, charged with the member budget.
 * Not live: 'claimable' with prices from reach. Live: 'member' with stored prices.
 * A stale cache still answers when X is busy or down.
 */
export async function lookupSelf(
  xUserId: string,
  opts: { refresh?: boolean; provider?: XProvider } = {},
): Promise<LookupResult> {
  let cached: Profile | undefined
  let creator: SelfCreator | undefined
  try {
    ;[creator] = await sql<SelfCreator[]>`
      select handle, handle_lc, live, price_post, price_video, price_podcast, price_quote, price_reply from creators where x_user_id = ${xUserId}`
    if (!creator) return { kind: 'not_found' }
    cached = await cachedById(xUserId)
    const fresh = cached && Date.now() - cached.fetched_at.getTime() < WORTH.cacheDays * DAY_MS
    if (cached && fresh && !opts.refresh) return selfFromProfile(cached, creator)

    const out = await fetchAndStore(creator.handle_lc, opts.provider ?? getProvider(), 'member')
    if ('result' in out) {
      const k = out.result.kind
      if (k === 'busy' || k === 'paused') return cached ? selfFromProfile(cached, creator) : { kind: k }
      return out.result
    }
    // The handle now belongs to someone else on X: never show their numbers as ours.
    if (out.profile.x_user_id !== xUserId) return cached ? selfFromProfile(cached, creator) : { kind: 'not_found' }
    return selfFromProfile(out.profile, { ...creator, handle: out.profile.handle || creator.handle })
  } catch (err) {
    logFailure(err)
    return cached && creator ? selfFromProfile(cached, creator) : { kind: 'busy' }
  }
}
